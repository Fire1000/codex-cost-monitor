/**
 * 国务院办公厅公布的全体公民放假日（含调休连休日）。
 *
 * DeepSeek 按自然周末区分峰谷，因此调休上班的周六、周日仍为空闲时段；
 * 这里只记录放假日期，不记录需要上班的调休周末。
 *
 * 数据来源：
 * - 2025：https://www.gov.cn/zhengce/content/202411/content_6986382.htm
 * - 2026：https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
 * - 2027：https://www.gov.cn/gongbao/2026/issue_13106/202611/content_7086651.html
 */
const CHINA_PUBLIC_HOLIDAY_RANGES: ReadonlyArray<readonly [string, string]> = [
    // 2025：元旦
    ['2025-01-01', '2025-01-01'],
    // 2025：春节
    ['2025-01-28', '2025-02-04'],
    // 2025：清明节
    ['2025-04-04', '2025-04-06'],
    // 2025：劳动节
    ['2025-05-01', '2025-05-05'],
    // 2025：端午节
    ['2025-05-31', '2025-06-02'],
    // 2025：国庆节、中秋节
    ['2025-10-01', '2025-10-08'],

    // 2026：元旦
    ['2026-01-01', '2026-01-03'],
    // 2026：春节
    ['2026-02-15', '2026-02-23'],
    // 2026：清明节
    ['2026-04-04', '2026-04-06'],
    // 2026：劳动节
    ['2026-05-01', '2026-05-05'],
    // 2026：端午节
    ['2026-06-19', '2026-06-21'],
    // 2026：中秋节
    ['2026-09-25', '2026-09-27'],
    // 2026：国庆节
    ['2026-10-01', '2026-10-07'],

    // 2027：元旦
    ['2027-01-01', '2027-01-03'],
    // 2027：春节
    ['2027-02-05', '2027-02-13'],
    // 2027：清明节
    ['2027-04-03', '2027-04-05'],
    // 2027：劳动节
    ['2027-05-01', '2027-05-05'],
    // 2027：端午节
    ['2027-06-09', '2027-06-09'],
    // 2027：中秋节
    ['2027-09-15', '2027-09-15'],
    // 2027：国庆节
    ['2027-10-01', '2027-10-07'],
];

const CHINA_PUBLIC_HOLIDAYS = new Set<string>(
    CHINA_PUBLIC_HOLIDAY_RANGES.flatMap(([start, end]) => expandDateRange(start, end))
);

export const CHINA_PUBLIC_HOLIDAY_YEARS: readonly number[] = Array.from(
    new Set(Array.from(CHINA_PUBLIC_HOLIDAYS, date => Number(date.slice(0, 4))))
).sort((a, b) => a - b);

export function isChinaPublicHoliday(date: string): boolean {
    return CHINA_PUBLIC_HOLIDAYS.has(date);
}

function expandDateRange(start: string, end: string): string[] {
    const day = 24 * 60 * 60 * 1000;
    const startAt = parseIsoDate(start);
    const endAt = parseIsoDate(end);
    const dates: string[] = [];

    for (let at = startAt; at <= endAt; at += day) {
        dates.push(new Date(at).toISOString().slice(0, 10));
    }
    return dates;
}

function parseIsoDate(date: string): number {
    const [year, month, day] = date.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
}
