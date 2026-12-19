import { BillingRecord, CostData, DaySummary, TurnRecord } from './logWatcher';
import { Estimate, estimateSegments, estimateUsage } from './costCalculator';
import { formatAmount, formatInt, formatTime, beijingToday } from './utils';
import { RuntimeInfo } from './runtimeInfo';

export interface TurnVM {
    turnKey: string;
    sourceTurnId: string;
    segmentIndex: number;
    segmentCount: number;
    startedAtText: string;
    model: string;
    modelProvider: string;
    reasoningEffort: string;
    apiKeyMasked: string;
    apiKeySource: string;
    periodLabel: string;
    userInput: string;
    cachedInputUnitText: string;
    uncachedInputUnitText: string;
    outputUnitText: string;
    cachedInputTokensText: string;
    uncachedInputTokensText: string;
    outputTokensText: string;
    cachedInputCostText: string;
    uncachedInputCostText: string;
    outputCostText: string;
    totalCostText: string;
}

export interface CurrentTurnVM {
    turnKey: string;
    startedAtText: string;
    model: string;
    modelProvider: string;
    reasoningEffort: string;
    apiKeyMasked: string;
    apiKeySource: string;
    periodLabel: string;
    userInput: string;
    totalCostText: string;
    segments: TurnVM[];
}

export interface DayVM {
    date: string;
    recordCount: number;
    totalCostText: string;
    totalCachedText: string;
    totalUncachedText: string;
    totalOutputText: string;
    records: TurnVM[];
}

export interface ViewModel {
    todayDate: string;
    currentTurn: CurrentTurnVM | undefined;
    today: DayVM | undefined;
    history: DayVM[];
}

interface RuntimeIdentity {
    model: string;
    modelProvider: string;
    reasoningEffort: string;
    apiKeyMasked: string;
    apiKeySource: string;
}

function resolveRuntimeIdentity(
    t: TurnRecord | BillingRecord,
    runtime?: RuntimeInfo
): RuntimeIdentity {
    const hasRuntimeKey = !t.completed &&
        !!runtime?.apiKeyMasked &&
        runtime.apiKeyMasked !== '未检测到';
    return {
        model: t.model && t.model !== 'unknown' ? t.model : (runtime?.model || 'unknown'),
        modelProvider: t.modelProvider || runtime?.modelProvider || '',
        reasoningEffort: t.reasoningEffort || runtime?.reasoningEffort || '',
        apiKeyMasked: hasRuntimeKey
            ? runtime!.apiKeyMasked
            : (t.apiKeySnapshot?.apiKeyMasked || ''),
        apiKeySource: hasRuntimeKey
            ? runtime!.apiKeySource
            : (t.apiKeySnapshot?.apiKeySource || ''),
    };
}

function estimateToVM(
    identity: RuntimeIdentity,
    startedAt: number,
    userInput: string,
    est: Estimate,
    record: {
        turnKey: string;
        sourceTurnId: string;
        segmentIndex: number;
        segmentCount: number;
    }
): TurnVM {
    return {
        ...record,
        startedAtText: formatTime(startedAt),
        ...identity,
        periodLabel: est.periodLabel,
        userInput,
        cachedInputUnitText: String(est.price.cachedInput),
        uncachedInputUnitText: String(est.price.uncachedInput),
        outputUnitText: String(est.price.output),
        cachedInputTokensText: formatInt(est.cachedInputTokens),
        uncachedInputTokensText: formatInt(est.uncachedInputTokens),
        outputTokensText: formatInt(est.outputTokens),
        cachedInputCostText: formatAmount(est.cachedInputCost),
        uncachedInputCostText: formatAmount(est.uncachedInputCost),
        outputCostText: formatAmount(est.outputCost),
        totalCostText: formatAmount(est.totalCost),
    };
}

/** 将一条历史计费段转换为表格行。 */
export function turnToVM(
    t: BillingRecord,
    runtime?: RuntimeInfo
): TurnVM {
    const est = estimateUsage(t.usage, t.model, t.startedAt);
    return estimateToVM(
        resolveRuntimeIdentity(t, runtime),
        t.startedAt,
        t.userInput || '',
        est,
        {
            turnKey: t.id,
            sourceTurnId: t.turnId,
            segmentIndex: t.segmentIndex + 1,
            segmentCount: t.segmentCount,
        }
    );
}

/** 将当前任务按计费段分别定价，并汇总为本轮总费用。 */
export function currentTurnToVM(
    t: TurnRecord,
    runtime?: RuntimeInfo
): CurrentTurnVM {
    const identity = resolveRuntimeIdentity(t, runtime);
    const summary = estimateSegments(t.segments, t.model, t.startedAt);
    const segments = summary.segments.map((est, i) => {
        const segment = t.segments[i];
        return estimateToVM(
            identity,
            segment?.startedAt ?? t.startedAt,
            t.userInput || '',
            est,
            {
                turnKey: segment?.id || t.id,
                sourceTurnId: t.id,
                segmentIndex: i + 1,
                segmentCount: summary.segments.length,
            }
        );
    });

    return {
        turnKey: t.id,
        startedAtText: formatTime(t.startedAt),
        ...identity,
        periodLabel: summary.periodLabel,
        userInput: t.userInput || '',
        totalCostText: formatAmount(summary.totalCost),
        segments,
    };
}

export function dayToVM(d: DaySummary): DayVM {
    let totalCost = 0;
    let totalCached = 0;
    let totalUncached = 0;
    let totalOutput = 0;
    const records = d.records.map(t => {
        const est = estimateUsage(t.usage, t.model, t.startedAt);
        totalCost += est.totalCost;
        totalCached += est.cachedInputTokens;
        totalUncached += est.uncachedInputTokens;
        totalOutput += est.outputTokens;
        return turnToVM(t);
    });
    return {
        date: d.date,
        recordCount: d.records.length,
        totalCostText: formatAmount(totalCost),
        totalCachedText: formatInt(totalCached),
        totalUncachedText: formatInt(totalUncached),
        totalOutputText: formatInt(totalOutput),
        records,
    };
}

export function buildViewModel(data: CostData): ViewModel {
    const today = beijingToday();
    const todaySummary = data.days.find(d => d.date === today);
    const history = data.days.filter(d => d.date !== today).map(d => dayToVM(d));
    return {
        todayDate: today,
        currentTurn: data.currentTurn
            ? currentTurnToVM(data.currentTurn, data.runtime)
            : undefined,
        today: todaySummary ? dayToVM(todaySummary) : undefined,
        history,
    };
}
