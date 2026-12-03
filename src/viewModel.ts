import { CostData, TurnRecord, DaySummary } from './logWatcher';
import { estimateUsage } from './costCalculator';
import { formatAmount, formatInt, formatTime, beijingToday } from './utils';
import { RuntimeInfo } from './runtimeInfo';

export interface TurnVM {
    turnKey: string;
    startedAtText: string;
    model: string;
    modelProvider: string;
    reasoningEffort: string;
    apiKeyMasked: string;
    apiKeySource: string;
    periodLabel: string;
    userInput: string;
    // 详情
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

export interface DayVM {
    date: string;
    turnCount: number;
    totalCostText: string;
    totalCachedText: string;
    totalUncachedText: string;
    totalOutputText: string;
    turns: TurnVM[];
}

export interface ViewModel {
    todayDate: string;
    currentTurn: TurnVM | undefined;
    today: DayVM | undefined;
    history: DayVM[];
}

export function turnToVM(
    t: TurnRecord,
    runtime?: RuntimeInfo
): TurnVM {
    const est = estimateUsage(t.usage, t.model, t.startedAt);
    const hasRuntimeKey = !t.completed &&
        !!runtime?.apiKeyMasked &&
        runtime.apiKeyMasked !== '未检测到';
    return {
        turnKey: t.id,
        startedAtText: formatTime(t.startedAt),
        model: t.model && t.model !== 'unknown' ? t.model : (runtime?.model || 'unknown'),
        modelProvider: t.modelProvider || runtime?.modelProvider || '',
        reasoningEffort: t.reasoningEffort || runtime?.reasoningEffort || '',
        apiKeyMasked: hasRuntimeKey
            ? runtime!.apiKeyMasked
            : (t.apiKeySnapshot?.apiKeyMasked || ''),
        apiKeySource: hasRuntimeKey
            ? runtime!.apiKeySource
            : (t.apiKeySnapshot?.apiKeySource || ''),
        periodLabel: est.periodLabel,
        userInput: t.userInput || '',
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

export function dayToVM(d: DaySummary): DayVM {
    let totalCost = 0;
    let totalCached = 0;
    let totalUncached = 0;
    let totalOutput = 0;
    const turns = d.turns.map(t => {
        const est = estimateUsage(t.usage, t.model, t.startedAt);
        totalCost += est.totalCost;
        totalCached += est.cachedInputTokens;
        totalUncached += est.uncachedInputTokens;
        totalOutput += est.outputTokens;
        return turnToVM(t);
    });
    return {
        date: d.date,
        turnCount: d.turns.length,
        totalCostText: formatAmount(totalCost),
        totalCachedText: formatInt(totalCached),
        totalUncachedText: formatInt(totalUncached),
        totalOutputText: formatInt(totalOutput),
        turns,
    };
}

export function buildViewModel(data: CostData): ViewModel {
    const today = beijingToday();
    const todaySummary = data.days.find(d => d.date === today);
    const history = data.days.filter(d => d.date !== today).map(d => dayToVM(d));
    return {
        todayDate: today,
        currentTurn: data.currentTurn
            ? turnToVM(data.currentTurn, data.runtime)
            : undefined,
        today: todaySummary ? dayToVM(todaySummary) : undefined,
        history,
    };
}
