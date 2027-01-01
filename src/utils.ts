import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { isChinaPublicHoliday } from './chinaHolidays';

export function formatAmount(v: number): string {
    if (!isFinite(v)) return '0';
    const s = v.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
    return s || '0';
}

export function formatInt(n: number): string {
    return Math.round(n).toLocaleString('en-US');
}

export function getCodexHome(): string {
    return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

/** 北京时间 YYYY-MM-DD HH:mm:ss */
export function formatTime(ts: number): string {
    if (!isFinite(ts)) return '';
    const d = new Date(ts + 8 * 3600 * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    return `${y}-${m}-${dd} ${hh}:${mm}:${ss}`;
}

/** 北京时间今天 YYYY-MM-DD */
export function beijingToday(): string {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
}

export function isPeakAt(ts: number): boolean {
    const cfg = vscode.workspace.getConfiguration('codexCost');
    const peakCfg = cfg.get<any>('peakHours') || {};
    const windows: string[] = (peakCfg.windows && peakCfg.windows.length)
        ? peakCfg.windows
        : ['09:00-12:00', '14:00-18:00'];
    const weekdays: number[] = (peakCfg.weekdays && peakCfg.weekdays.length)
        ? peakCfg.weekdays
        : [1, 2, 3, 4, 5];
    const holidays: string[] = Array.isArray(peakCfg.holidays) ? peakCfg.holidays : [];

    const cn = new Date(ts + 8 * 3600 * 1000);
    const y = cn.getUTCFullYear();
    const m = String(cn.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cn.getUTCDate()).padStart(2, '0');
    const dateStr = `${y}-${m}-${d}`;

    // 国务院公布的放假日期自动按空闲计；holidays 用于补充未内置的日期。
    if (isChinaPublicHoliday(dateStr) || holidays.includes(dateStr)) return false;

    const day = cn.getUTCDay();
    const wd = day === 0 ? 7 : day;
    if (!weekdays.includes(wd)) return false;

    const minutes = cn.getUTCHours() * 60 + cn.getUTCMinutes();
    for (const w of windows) {
        const [start, end] = w.split('-').map(parseHM);
        if (start == null || end == null) continue;
        if (minutes >= start && minutes < end) return true;
    }
    return false;
}

function parseHM(s: string): number | undefined {
    const m = /^(\d{1,2}):(\d{2})$/.exec((s || '').trim());
    if (!m) return undefined;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}
