import * as vscode from 'vscode';
import { TurnUsage } from './logWatcher';
import { isPeakAt } from './utils';

export interface PriceTier {
    cachedInput: number;    // 元 / 百万 tokens
    uncachedInput: number;
    output: number;
}
interface PriceTable { peak: PriceTier; offPeak: PriceTier; }

/** 内置默认价（与官网一致） */
const DEFAULT_PRICES: Record<string, PriceTable> = {
    'deepseek-flash': {
        peak:    { cachedInput: 0.04, uncachedInput: 2.0, output: 8.0 },
        offPeak: { cachedInput: 0.02, uncachedInput: 1.0, output: 4.0 },
    },
    'deepseek-v4-pro': {
        peak:    { cachedInput: 0.30, uncachedInput: 9.0, output: 27.0 },
        offPeak: { cachedInput: 0.15, uncachedInput: 4.5, output: 13.5 },
    },
};

export interface Estimate {
    periodLabel: '高峰时段' | '空闲时段';
    isPeak: boolean;
    price: PriceTier;
    cachedInputTokens: number;
    uncachedInputTokens: number;
    outputTokens: number;
    cachedInputCost: number;
    uncachedInputCost: number;
    outputCost: number;
    totalCost: number;
}

export interface UsageSegment {
    startedAt: number;
    usage: TurnUsage;
}

export interface TurnCostEstimate {
    segments: Estimate[];
    periodLabel: string;
    cachedInputTokens: number;
    uncachedInputTokens: number;
    outputTokens: number;
    totalCost: number;
}

/** 模型名 → 价格表 key */
function resolvePriceKey(model: string): string {
    const m = (model || '').toLowerCase();
    if (DEFAULT_PRICES[m]) return m;
    if (m.includes('pro') || m.includes('reasoner')) return 'deepseek-v4-pro';
    return 'deepseek-flash';
}

/** 默认表 + 用户覆盖 */
function getPriceTable(modelKey: string): PriceTable {
    const base = DEFAULT_PRICES[modelKey];
    const override = vscode.workspace
        .getConfiguration('codexCost')
        .get<Record<string, any>>('pricingOverrides')?.[modelKey];

    if (!override) return base;

    return {
        peak:    { ...base.peak,    ...(override.peak    || {}) },
        offPeak: { ...base.offPeak, ...(override.offPeak || {}) },
    };
}

export function estimateUsage(usage: TurnUsage, model: string, ts?: number): Estimate {
    const key = resolvePriceKey(model);
    const at = ts && isFinite(ts) ? ts : Date.now();
    const isPeak = isPeakAt(at);
    const table = getPriceTable(key);
    const price = isPeak ? table.peak : table.offPeak;

    // 缓存命中不能超过总输入
    const cachedInputTokens = Math.min(usage.cached, usage.input);
    const uncachedInputTokens = Math.max(0, usage.input - cachedInputTokens);
    const outputTokens = usage.output;

    const cachedInputCost   = (cachedInputTokens   / 1e6) * price.cachedInput;
    const uncachedInputCost = (uncachedInputTokens / 1e6) * price.uncachedInput;
    const outputCost        = (outputTokens        / 1e6) * price.output;

    return {
        periodLabel: isPeak ? '高峰时段' : '空闲时段',
        isPeak,
        price,
        cachedInputTokens,
        uncachedInputTokens,
        outputTokens,
        cachedInputCost,
        uncachedInputCost,
        outputCost,
        totalCost: cachedInputCost + uncachedInputCost + outputCost,
    };
}

/**
 * 对一个任务下的所有计费段分别取价并汇总。
 * 没有任何用量时保留一个零金额段，便于本轮面板继续显示任务基础信息。
 */
export function estimateSegments(
    usageSegments: readonly UsageSegment[],
    model: string,
    fallbackStartedAt?: number
): TurnCostEstimate {
    const inputs: readonly UsageSegment[] = usageSegments.length > 0
        ? usageSegments
        : [{
            startedAt: fallbackStartedAt && isFinite(fallbackStartedAt)
                ? fallbackStartedAt
                : Date.now(),
            usage: { input: 0, output: 0, cached: 0 },
        }];
    const segments = inputs.map(segment =>
        estimateUsage(segment.usage, model, segment.startedAt)
    );

    return {
        segments,
        periodLabel: segments.map(segment => segment.periodLabel).join(' → '),
        cachedInputTokens: segments.reduce((sum, segment) => sum + segment.cachedInputTokens, 0),
        uncachedInputTokens: segments.reduce((sum, segment) => sum + segment.uncachedInputTokens, 0),
        outputTokens: segments.reduce((sum, segment) => sum + segment.outputTokens, 0),
        totalCost: segments.reduce((sum, segment) => sum + segment.totalCost, 0),
    };
}
