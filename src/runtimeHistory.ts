import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { RuntimeInfo } from './runtimeInfo';
import type { TurnRecord } from './logWatcher';

export interface ApiKeySnapshot {
    turnId: string;
    startedAt: number;
    capturedAt: number;
    apiKeyMasked: string;
    apiKeyFingerprint: string;
    apiKeySource: string;
}

/**
 * 只记录 Codex 日志里没有的 API Key 身份信息。文件默认保存在扩展的
 * globalStorage 目录中，也可配置到其他位置，不写入 API Key 原文。
 */
export class RuntimeHistoryStore {
    private activeFilePath = '';
    private loadPromise: Promise<void> | undefined;
    private loadedPath = '';
    private loadedMtime = -1;
    private loadedSize = -1;
    private readonly snapshots = new Map<string, ApiKeySnapshot>();

    constructor(private readonly defaultDirectory: string) {}

    async load(): Promise<void> {
        const filePath = this.resolveFilePath();
        let mtime = -1;
        let size = -1;
        try {
            const stat = await fs.promises.stat(filePath);
            mtime = stat.mtimeMs;
            size = stat.size;
        } catch {
            // The file may not exist until the first snapshot is written.
        }

        if (filePath !== this.activeFilePath ||
            (mtime >= 0 && (
                filePath !== this.loadedPath ||
                mtime !== this.loadedMtime ||
                size !== this.loadedSize
            ))) {
            this.activeFilePath = filePath;
            this.snapshots.clear();
            this.loadPromise = this.loadOnce(filePath);
            this.loadedPath = filePath;
            this.loadedMtime = mtime;
            this.loadedSize = size;
        }
        if (!this.loadPromise) this.loadPromise = this.loadOnce(filePath);
        await this.loadPromise;
    }

    get(turnId: string): ApiKeySnapshot | undefined {
        return this.snapshots.get(turnId);
    }

    async record(turnId: string, startedAt: number, runtime: RuntimeInfo): Promise<void> {
        await this.load();
        if (this.snapshots.has(turnId) ||
            !runtime.apiKeyMasked ||
            runtime.apiKeyMasked === '未检测到') {
            return;
        }

        const snapshot: ApiKeySnapshot = {
            turnId,
            startedAt,
            capturedAt: Date.now(),
            apiKeyMasked: runtime.apiKeyMasked,
            apiKeyFingerprint: runtime.apiKeyFingerprint || '',
            apiKeySource: runtime.apiKeySource || '',
        };
        await this.append(snapshot);
    }

    async recoverMissingSnapshots(turns: TurnRecord[]): Promise<void> {
        await this.load();
        if (this.snapshots.size === 0) return;

        const ordered = turns
            .filter(turn => turn.id && isFinite(turn.startedAt))
            .sort((a, b) => a.startedAt - b.startedAt);
        if (ordered.length === 0) return;

        const snapshotTimes = [...this.snapshots.values()]
            .map(snapshot => snapshot.startedAt || snapshot.capturedAt)
            .filter(timestamp => isFinite(timestamp) && timestamp > 0);
        if (snapshotTimes.length === 0) return;
        const earliestSnapshotAt = Math.min(...snapshotTimes);

        for (let i = 0; i < ordered.length; i++) {
            const turn = ordered[i];
            if (turn.startedAt < earliestSnapshotAt || this.snapshots.has(turn.id)) continue;

            const session = turn.id.split(':', 1)[0];
            const before = this.nearestSnapshot(ordered, i, session, -1);
            const after = this.nearestSnapshot(ordered, i, session, 1);

            const sameNeighborFingerprint = !!before && !!after &&
                !!before.apiKeyFingerprint &&
                before.apiKeyFingerprint === after.apiKeyFingerprint;
            if (!sameNeighborFingerprint) continue;

            const source = before || after;
            if (!source) continue;
            await this.append({
                turnId: turn.id,
                startedAt: turn.startedAt,
                capturedAt: Date.now(),
                apiKeyMasked: source.apiKeyMasked,
                apiKeyFingerprint: source.apiKeyFingerprint,
                apiKeySource: source.apiKeySource
                    ? `${source.apiKeySource}（相邻轮次恢复）`
                    : '相邻轮次恢复',
            });
        }
    }

    private nearestSnapshot(
        turns: TurnRecord[],
        startIndex: number,
        session: string,
        direction: -1 | 1
    ): ApiKeySnapshot | undefined {
        for (let i = startIndex + direction; i >= 0 && i < turns.length; i += direction) {
            const candidate = turns[i];
            if (candidate.id.split(':', 1)[0] !== session) continue;
            const snapshot = this.snapshots.get(candidate.id);
            if (snapshot) return snapshot;
        }
        return undefined;
    }

    private async append(snapshot: ApiKeySnapshot): Promise<void> {
        if (this.snapshots.has(snapshot.turnId)) return;
        try {
            await fs.promises.mkdir(path.dirname(this.activeFilePath), { recursive: true });
            await fs.promises.appendFile(
                this.activeFilePath,
                `${JSON.stringify(snapshot)}\n`,
                'utf-8'
            );
            this.snapshots.set(snapshot.turnId, snapshot);
            try {
                const stat = await fs.promises.stat(this.activeFilePath);
                this.loadedPath = this.activeFilePath;
                this.loadedMtime = stat.mtimeMs;
                this.loadedSize = stat.size;
            } catch {
                // Reload the file on the next tick if it cannot be inspected.
            }
        } catch {
            // 本地记录失败时保留“未记录”，不影响实时费用监控。
        }
    }

    private resolveFilePath(): string {
        return resolveApiKeyHistoryFilePath(this.defaultDirectory);
    }

    private async loadOnce(filePath: string): Promise<void> {
        let text = '';
        try {
            text = await fs.promises.readFile(filePath, 'utf-8');
        } catch {
            return;
        }

        for (const raw of text.split(/\r?\n/)) {
            const line = raw.trim();
            if (!line) continue;
            try {
                const value = JSON.parse(line);
                if (typeof value?.turnId !== 'string' ||
                    typeof value?.apiKeyMasked !== 'string') {
                    continue;
                }
                this.snapshots.set(value.turnId, {
                    turnId: value.turnId,
                    startedAt: Number(value.startedAt) || 0,
                    capturedAt: Number(value.capturedAt) || 0,
                    apiKeyMasked: value.apiKeyMasked,
                    apiKeyFingerprint: typeof value.apiKeyFingerprint === 'string'
                        ? value.apiKeyFingerprint
                        : '',
                    apiKeySource: typeof value.apiKeySource === 'string'
                        ? value.apiKeySource
                        : '',
                });
            } catch {
                // 跳过损坏行，保留其余历史。
            }
        }
    }
}

/**
 * 空值使用扩展 globalStorage 下的默认文件；相对路径也以该目录为基准。
 * 支持用 ~ 指向用户目录，便于在配置页直接填写常见位置。
 */
export function resolveApiKeyHistoryFilePath(
    defaultDirectory: string,
    configuredPath?: string
): string {
    const configured = configuredPath === undefined
        ? vscode.workspace
            .getConfiguration('codexCost')
            .get<string>('apiKeyHistoryFile', '')
        : configuredPath;
    const value = (configured || '').trim();
    if (!value) return path.join(defaultDirectory, 'runtime-history.jsonl');

    let expanded = value;
    if (expanded === '~') expanded = os.homedir();
    else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
        expanded = path.join(os.homedir(), expanded.slice(2));
    }
    return path.isAbsolute(expanded)
        ? path.normalize(expanded)
        : path.resolve(defaultDirectory, expanded);
}
