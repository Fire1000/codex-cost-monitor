import * as fs from 'fs';
import * as path from 'path';
import { getCodexHome } from './utils';
import { getRuntimeInfo, RuntimeInfo } from './runtimeInfo';
import { ApiKeySnapshot, RuntimeHistoryStore } from './runtimeHistory';

export interface TurnUsage {
    input: number;
    output: number;
    cached: number;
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
}

export interface DaySummary {
    date: string;         // YYYY-MM-DD 北京时间
    turns: TurnRecord[];  // 内部按 startedAt 倒序（最新在前）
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
        this.tick();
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
            const days = groupByDay(allTurns);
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

            this.onUpdate({ currentTurn, days, runtime });
        } catch (error) {
            this.onError?.(error);
            // 静默，下一轮重试
        } finally {
            this.running = false;
        }
    }
}

async function parseFileTurns(filePath: string): Promise<TurnRecord[]> {
    let text: string;
    try { text = await fs.promises.readFile(filePath, 'utf-8'); }
    catch { return []; }

    const turns: TurnRecord[] = [];
    let current: TurnRecord | undefined;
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
                if (current) turns.push(current);
                current = {
                    id: nextTurnId(),
                    startedAt: safeTs,
                    endedAt: safeTs,
                    usage: emptyUsage(),
                    model: typeof model === 'string' ? model : 'unknown',
                    reasoningEffort: typeof reasoningEffort === 'string' ? reasoningEffort : '',
                    modelProvider: typeof modelProvider === 'string' ? modelProvider : '',
                    userInput: '',
                    completed: false,
                };
            }
        }

        // 文件开头没有 task_started 时隐含建一个 turn
        if (!current) {
            current = {
                id: nextTurnId(),
                startedAt: safeTs,
                endedAt: safeTs,
                usage: emptyUsage(),
                model: typeof model === 'string' ? model : 'unknown',
                reasoningEffort: typeof reasoningEffort === 'string' ? reasoningEffort : '',
                modelProvider: typeof modelProvider === 'string' ? modelProvider : '',
                userInput: '',
                completed: false,
            };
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
                current.usage.input  += num(last.input_tokens);
                current.usage.output += num(last.output_tokens);
                current.usage.cached += num(last.cached_input_tokens);
                current.endedAt = safeTs;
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

    if (current) turns.push(current);
    return turns;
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

function groupByDay(turns: TurnRecord[]): DaySummary[] {
    const map = new Map<string, TurnRecord[]>();
    for (const t of turns) {
        const date = beijingDate(t.startedAt);
        if (!map.has(date)) map.set(date, []);
        map.get(date)!.push(t);
    }
    const days: DaySummary[] = [];
    for (const [date, list] of map) {
        list.sort((a, b) => b.startedAt - a.startedAt); // 最新在前
        days.push({ date, turns: list });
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
