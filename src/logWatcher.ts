import * as fs from 'fs';
import * as path from 'path';
import { getCodexHome, isPeakAt } from './utils';
import { getRuntimeInfo, RuntimeInfo } from './runtimeInfo';
import { ApiKeySnapshot, RuntimeHistoryStore } from './runtimeHistory';

export interface TurnUsage {
    input: number;
    output: number;
    cached: number;
}

export interface TurnSegment {
    id: string;
    index: number;
    startedAt: number;   // 该计费段内第一条用量的时间；首段可与任务开始时间一致
    endedAt: number;     // 该计费段内最后一条 token_count 时间
    usage: TurnUsage;
}

export interface TurnRecord {
    id: string;
    startedAt: number;   // task_started / user_message 时间
    endedAt: number;     // 最后一条 token_count 时间
    usage: TurnUsage;
    model: string;
    reasoningEffort: string;
    modelProvider: string;
    userInput: string;
    completed: boolean;
    apiKeySnapshot?: ApiKeySnapshot;
    segments: TurnSegment[];
}

/** 历史表中展示的一条计费记录，对应原任务中的一个连续时段片段。 */
export interface BillingRecord {
    id: string;
    turnId: string;
    segmentIndex: number;
    segmentCount: number;
    startedAt: number;
    endedAt: number;
    usage: TurnUsage;
    model: string;
    reasoningEffort: string;
    modelProvider: string;
    userInput: string;
    completed: boolean;
    apiKeySnapshot?: ApiKeySnapshot;
}

export interface DaySummary {
    date: string;            // YYYY-MM-DD 北京时间
    records: BillingRecord[]; // 内部按 startedAt 倒序（最新在前）
}

export interface CostData {
    currentTurn: TurnRecord | undefined;   // 全局最新一轮
    days: DaySummary[];                    // 按日期倒序
    runtime: RuntimeInfo;
}

function num(v: any): number {
    return typeof v === 'number' && isFinite(v) ? v : 0;
}

function emptyUsage(): TurnUsage {
    return { input: 0, output: 0, cached: 0 };
}

export class LogWatcher {
    private timer?: NodeJS.Timeout;
    private fileCache = new Map<string, { mtime: number; size: number; turns: TurnRecord[] }>();
    private running = false;
    private refreshRequested = false;
    private initialScanComplete = false;
    private readonly knownTurnIds = new Set<string>();
    private readonly runtimeHistory?: RuntimeHistoryStore;

    constructor(
        private readonly onUpdate: (d: CostData) => void,
        runtimeHistoryDirectory?: string,
        private readonly onError?: (error: unknown) => void
    ) {
        if (runtimeHistoryDirectory) {
            this.runtimeHistory = new RuntimeHistoryStore(runtimeHistoryDirectory);
        }
    }

    start() {
        this.tick();
        this.timer = setInterval(() => this.tick(), 1000);
    }

    dispose() {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
    }

    refreshNow() {
        this.fileCache.clear();
        if (this.running) {
            this.refreshRequested = true;
            return;
        }
        void this.tick();
    }

    private async tick() {
        if (this.running) return;
        this.running = true;
        try {
            const root = getCodexHome();
            const files = await listRolloutFiles(root);

            const allTurns: TurnRecord[] = [];
            for (const f of files) {
                let cached = this.fileCache.get(f.path);
                if (!cached || cached.mtime !== f.mtime || cached.size !== f.size) {
                    const parsed = await parseFileTurns(f.path);
                    cached = { mtime: f.mtime, size: f.size, turns: parsed };
                    this.fileCache.set(f.path, cached);
                }
                allTurns.push(...cached.turns);
            }

            // 清理已删除文件的缓存
            const valid = new Set(files.map(f => f.path));
            for (const key of [...this.fileCache.keys()]) {
                if (!valid.has(key)) this.fileCache.delete(key);
            }

            allTurns.sort((a, b) => a.startedAt - b.startedAt);
            const currentTurn = allTurns.length > 0 ? allTurns[allTurns.length - 1] : undefined;
            const runtime = await getRuntimeInfo();

            if (this.runtimeHistory) {
                await this.runtimeHistory.load();
                const isFirstScan = !this.initialScanComplete;
                for (const turn of allTurns) {
                    const isNewTurn = !this.knownTurnIds.has(turn.id);
                    if (isNewTurn) {
                        this.knownTurnIds.add(turn.id);
                    }
                    const needsSnapshot = !this.runtimeHistory.get(turn.id);
                    const shouldRecord = needsSnapshot && (
                        (isNewTurn && !isFirstScan) ||
                        turn === currentTurn
                    );
                    if (shouldRecord) {
                        await this.runtimeHistory.record(turn.id, turn.startedAt, runtime);
                    }
                }
                await this.runtimeHistory.recoverMissingSnapshots(allTurns);
                for (const turn of allTurns) {
                    turn.apiKeySnapshot = this.runtimeHistory.get(turn.id);
                }
            }
            this.initialScanComplete = true;

            const billingRecords = allTurns.flatMap(turn => toBillingRecords(turn));
            const days = groupByDay(billingRecords);
            this.onUpdate({ currentTurn, days, runtime });
        } catch (error) {
            this.onError?.(error);
            // 静默，下一轮重试
        } finally {
            this.running = false;
            if (this.refreshRequested) {
                this.refreshRequested = false;
                this.fileCache.clear();
                void this.tick();
            }
        }
    }
}

async function parseFileTurns(filePath: string): Promise<TurnRecord[]> {
    let text: string;
    try { text = await fs.promises.readFile(filePath, 'utf-8'); }
    catch { return []; }

    const turns: TurnRecord[] = [];
    let current: TurnRecord | undefined;
    let usageSamples: UsageSample[] = [];
    const fileBase = path.basename(filePath, '.jsonl');
    let idx = 0;
    let fileModelProvider = '';

    for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        let obj: any;
        try { obj = JSON.parse(line); } catch { continue; }

        const ts = obj?.timestamp ? Date.parse(obj.timestamp) : Date.now();
        const safeTs = isFinite(ts) ? ts : Date.now();

        const model =
            obj?.payload?.model ??
            obj?.payload?.turn_context?.model ??
            obj?.model;
        const reasoningEffort =
            obj?.payload?.effort ??
            obj?.payload?.turn_context?.effort ??
            obj?.effort;
        const modelProvider =
            obj?.payload?.model_provider ??
            obj?.payload?.turn_context?.model_provider ??
            obj?.model_provider;
        const eventTurnId =
            obj?.payload?.turn_id ??
            obj?.turn_id;
        const nextTurnId = (): string => {
            if (typeof eventTurnId === 'string' && eventTurnId) {
                return `${fileBase}:${eventTurnId}`;
            }
            return `${fileBase}:${idx++}`;
        };

        // 新 turn 开始
        if (isTurnStart(obj)) {
            if (current && current.usage.input === 0 && current.usage.output === 0 && current.usage.cached === 0) {
                current.startedAt = safeTs; // 复用空 turn（task_started + user_message 先后到来）
                if (typeof eventTurnId === 'string' && eventTurnId && current.id !== `${fileBase}:${eventTurnId}`) {
                    current.id = `${fileBase}:${eventTurnId}`;
                }
            } else {
                if (current) {
                    finalizeTurnSegments(current, usageSamples);
                    turns.push(current);
                }
                current = createTurn(
                    nextTurnId(),
                    safeTs,
                    model,
                    reasoningEffort,
                    modelProvider
                );
                usageSamples = [];
            }
        }

        // 文件开头没有 task_started 时隐含建一个 turn
        if (!current) {
            current = createTurn(
                nextTurnId(),
                safeTs,
                model,
                reasoningEffort,
                modelProvider
            );
            usageSamples = [];
        }

        if (typeof model === 'string' && model) current.model = model;
        if (typeof reasoningEffort === 'string' && reasoningEffort) {
            current.reasoningEffort = reasoningEffort;
        }
        if (typeof modelProvider === 'string' && modelProvider) {
            fileModelProvider = modelProvider;
            current.modelProvider = modelProvider;
        }
        if (!current.modelProvider && fileModelProvider) {
            current.modelProvider = fileModelProvider;
        }

        if (obj?.type === 'event_msg' && obj?.payload?.type === 'user_message') {
            const userInput = extractUserInput(obj.payload);
            if (userInput) current.userInput = userInput;
        }

        // 累加每次模型请求的 last_token_usage
        if (obj?.payload?.type === 'token_count') {
            const last = obj.payload.info?.last_token_usage;
            if (last) {
                const usage = {
                    input: num(last.input_tokens),
                    output: num(last.output_tokens),
                    cached: num(last.cached_input_tokens),
                };
                current.usage.input  += usage.input;
                current.usage.output += usage.output;
                current.usage.cached += usage.cached;
                current.endedAt = safeTs;
                usageSamples.push({ at: safeTs, usage });
            }
        }

        // turn.completed 仅用作结束时间，不累加（避免与 token_count 重复）
        if (obj?.type === 'turn.completed') {
            current.endedAt = safeTs;
            current.completed = true;
        }
        if (obj?.type === 'event_msg' && obj?.payload?.type === 'task_complete') {
            current.endedAt = safeTs;
            current.completed = true;
        }
    }

    if (current) {
        finalizeTurnSegments(current, usageSamples);
        turns.push(current);
    }
    return turns;
}

interface UsageSample {
    at: number;
    usage: TurnUsage;
}

function createTurn(
    id: string,
    startedAt: number,
    model: unknown,
    reasoningEffort: unknown,
    modelProvider: unknown
): TurnRecord {
    return {
        id,
        startedAt,
        endedAt: startedAt,
        usage: emptyUsage(),
        model: typeof model === 'string' ? model : 'unknown',
        reasoningEffort: typeof reasoningEffort === 'string' ? reasoningEffort : '',
        modelProvider: typeof modelProvider === 'string' ? modelProvider : '',
        userInput: '',
        completed: false,
        segments: [],
    };
}

/**
 * 将一次任务中的用量按记录时间所在的计费时段分段。
 * 相邻用量只有在时段相同的情况下才合并；空闲 → 高峰 → 空闲会产生三段。
 */
function finalizeTurnSegments(turn: TurnRecord, samples: UsageSample[]): void {
    const segments: TurnSegment[] = [];
    let activePeak: boolean | undefined;
    let previousSampleAt = turn.startedAt;
    let previousPeak = isPeakAt(turn.startedAt);

    for (const sample of samples) {
        const isPeak = isPeakAt(sample.at);
        let active = segments[segments.length - 1];
        if (!active || activePeak !== isPeak) {
            const startedAt = !active
                ? (previousPeak === isPeak
                    ? turn.startedAt
                    : findContiguousPeriodStart(previousSampleAt, sample.at, isPeak))
                : findContiguousPeriodStart(previousSampleAt, sample.at, isPeak);
            active = {
                id: '',
                index: segments.length,
                startedAt,
                endedAt: sample.at,
                usage: emptyUsage(),
            };
            segments.push(active);
            activePeak = isPeak;
        }

        active.usage.input += sample.usage.input;
        active.usage.output += sample.usage.output;
        active.usage.cached += sample.usage.cached;
        active.endedAt = sample.at;
        previousSampleAt = sample.at;
        previousPeak = isPeak;
    }

    if (segments.length === 0) {
        segments.push({
            id: turn.id,
            index: 0,
            startedAt: turn.startedAt,
            endedAt: turn.endedAt,
            usage: emptyUsage(),
        });
    } else {
        for (const segment of segments) {
            segment.id = segments.length === 1
                ? turn.id
                : `${turn.id}:segment-${segment.index + 1}`;
        }
    }
    turn.segments = segments;
}

/**
 * 找到 (previousAt, currentAt] 内最后一次切换到目标时段的边界。
 * isPeakAt 的最小分辨率为分钟；向前逐分钟查找可兼容同一天多个窗口和跨周末/节假日。
 */
function findContiguousPeriodStart(
    previousAt: number,
    currentAt: number,
    targetIsPeak: boolean
): number {
    const minute = 60_000;
    const lower = Math.floor(previousAt / minute) * minute;
    let start = Math.floor(currentAt / minute) * minute;
    const maxSteps = 14 * 24 * 60;

    for (let step = 0; step < maxSteps; step++) {
        const earlier = start - minute;
        if (earlier <= lower || isPeakAt(earlier) !== targetIsPeak) {
            return start;
        }
        start = earlier;
    }
    return currentAt;
}

function toBillingRecords(turn: TurnRecord): BillingRecord[] {
    return turn.segments.map(segment => ({
        id: segment.id,
        turnId: turn.id,
        segmentIndex: segment.index,
        segmentCount: turn.segments.length,
        startedAt: segment.startedAt,
        endedAt: segment.endedAt,
        usage: { ...segment.usage },
        model: turn.model,
        reasoningEffort: turn.reasoningEffort,
        modelProvider: turn.modelProvider,
        userInput: turn.userInput,
        completed: turn.completed,
        apiKeySnapshot: turn.apiKeySnapshot,
    }));
}

function extractUserInput(payload: any): string {
    const message = payload?.message;
    if (typeof message === 'string') return message.trim();
    if (message && typeof message.text === 'string') return message.text.trim();
    if (Array.isArray(message)) {
        return message
            .map(part => typeof part === 'string' ? part : part?.text)
            .filter((part): part is string => typeof part === 'string')
            .join('\n')
            .trim();
    }
    return '';
}

function isTurnStart(obj: any): boolean {
    if (obj?.type === 'event_msg' && obj?.payload?.type === 'task_started') return true;
    if (obj?.type === 'event_msg' && obj?.payload?.type === 'user_message') return true;
    return false;
}

function groupByDay(records: BillingRecord[]): DaySummary[] {
    const map = new Map<string, BillingRecord[]>();
    for (const t of records) {
        const date = beijingDate(t.startedAt);
        if (!map.has(date)) map.set(date, []);
        map.get(date)!.push(t);
    }
    const days: DaySummary[] = [];
    for (const [date, list] of map) {
        list.sort((a, b) => b.startedAt - a.startedAt); // 最新在前
        days.push({ date, records: list });
    }
    days.sort((a, b) => b.date.localeCompare(a.date));
    return days;
}

function beijingDate(ts: number): string {
    const d = new Date(ts + 8 * 3600 * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
}

async function listRolloutFiles(root: string): Promise<{ path: string; mtime: number; size: number }[]> {
    const results: { path: string; mtime: number; size: number }[] = [];
    async function walk(dir: string, depth: number) {
        if (depth > 6) return;
        let entries: fs.Dirent[];
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
        catch { return; }
        for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                await walk(full, depth + 1);
            } else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) {
                try {
                    const st = await fs.promises.stat(full);
                    results.push({ path: full, mtime: st.mtimeMs, size: st.size });
                } catch { /* 忽略 */ }
            }
        }
    }
    await walk(root, 0);
    return results;
}
