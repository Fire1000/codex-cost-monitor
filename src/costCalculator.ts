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
