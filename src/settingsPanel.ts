import * as vscode from 'vscode';
import { resolveApiKeyHistoryFilePath } from './runtimeHistory';
import { CHINA_PUBLIC_HOLIDAY_YEARS } from './chinaHolidays';

const DEFAULTS = {
    prices: {
        'deepseek-flash': {
            peak:    { cachedInput: 0.04, uncachedInput: 2.0, output: 8.0 },
            offPeak: { cachedInput: 0.02, uncachedInput: 1.0, output: 4.0 },
        },
        'deepseek-v4-pro': {
            peak:    { cachedInput: 0.30, uncachedInput: 9.0, output: 27.0 },
            offPeak: { cachedInput: 0.15, uncachedInput: 4.5, output: 13.5 },
        },
    } as Record<string, { peak: any; offPeak: any }>,
    peakHours: {
        windows: ['09:00-12:00', '14:00-18:00'],
        weekdays: [1, 2, 3, 4, 5],
        holidays: [] as string[],
    },
};

const CFG_KEYS = ['pricingOverrides', 'peakHours', 'apiKeyHistoryFile'] as const;

export class SettingsPanel {
    static current: SettingsPanel | undefined;

    static createOrShow(globalStorageDirectory: string) {
        if (SettingsPanel.current) {
            SettingsPanel.current.panel.reveal();
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            'codexCostSettings',
            'Codex 费用配置',
            vscode.ViewColumn.One,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        SettingsPanel.current = new SettingsPanel(panel, globalStorageDirectory);
    }

    private disposables: vscode.Disposable[] = [];

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        private readonly globalStorageDirectory: string
    ) {
        this.update();
        panel.onDidDispose(() => this.dispose(), null, this.disposables);
        panel.webview.onDidReceiveMessage(msg => this.handleMessage(msg), null, this.disposables);
    }

    private dispose() {
        SettingsPanel.current = undefined;
        this.panel.dispose();
        while (this.disposables.length) {
            const d = this.disposables.pop();
            if (d) d.dispose();
        }
    }

    private update() {
        this.panel.webview.html = this.getHtml();
    }

    private async handleMessage(msg: any) {
        if (!msg) return;
        if (msg.type === 'save') {
            const err = validate(msg.payload);
            if (err) {
                this.panel.webview.postMessage({ type: 'error', message: err });
                return;
            }
            const cfg = vscode.workspace.getConfiguration('codexCost');
            const target = vscode.ConfigurationTarget.Global;
            try {
                await cfg.update('pricingOverrides', msg.payload.pricingOverrides, target);
                await cfg.update('peakHours', msg.payload.peakHours, target);
                await cfg.update('apiKeyHistoryFile', msg.payload.apiKeyHistoryFile, target);
                this.panel.webview.postMessage({
                    type: 'saved',
                    message: '已保存，费用将在 1 秒内按新配置重算。',
                    resolvedHistoryPath: resolveApiKeyHistoryFilePath(
                        this.globalStorageDirectory,
                        msg.payload.apiKeyHistoryFile
                    ),
                });
            } catch (e: any) {
                this.panel.webview.postMessage({ type: 'error', message: '保存失败：' + (e?.message || e) });
            }
        } else if (msg.type === 'reset') {
            const cfg = vscode.workspace.getConfiguration('codexCost');
            const target = vscode.ConfigurationTarget.Global;
            try {
                for (const k of CFG_KEYS) {
                    await cfg.update(k, undefined, target);
                }
                this.panel.webview.postMessage({ type: 'saved', message: '已恢复默认值。' });
                this.update();
            } catch (e: any) {
                this.panel.webview.postMessage({ type: 'error', message: '重置失败：' + (e?.message || e) });
            }
        }
    }

    private getHtml(): string {
        const cfg = vscode.workspace.getConfiguration('codexCost');
        const overrides = cfg.get<Record<string, any>>('pricingOverrides') || {};
        const peakHours = cfg.get<any>('peakHours') || DEFAULTS.peakHours;
        const apiKeyHistoryFile = cfg.get<string>('apiKeyHistoryFile', '') || '';
        const resolvedHistoryPath = resolveApiKeyHistoryFilePath(
            this.globalStorageDirectory,
            apiKeyHistoryFile
        );

        const nonce = randomNonce();

        // 价格表：每个模型 × 高峰/空闲 × 三字段
        const priceRows = Object.keys(DEFAULTS.prices).map(model => {
            const def = DEFAULTS.prices[model];
            const ov = overrides[model] || {};
            const cell = (period: 'peak' | 'offPeak', field: string) => {
                const dv = def[period][field];
                const v = ov?.[period]?.[field];
                return `<input type="number" step="0.001" min="0"
                    data-model="${model}" data-period="${period}" data-field="${field}"
                    placeholder="${dv}" value="${v == null ? '' : v}" />`;
            };
            return `
            <div class="price-block">
              <div class="price-title">${model}</div>
              <div class="price-grid">
                <div></div><div class="hdr">缓存命中</div><div class="hdr">缓存未命中</div><div class="hdr">输出</div>

                <div class="hdr">高峰</div>
                <div>${cell('peak', 'cachedInput')}</div>
                <div>${cell('peak', 'uncachedInput')}</div>
                <div>${cell('peak', 'output')}</div>

                <div class="hdr">空闲</div>
                <div>${cell('offPeak', 'cachedInput')}</div>
                <div>${cell('offPeak', 'uncachedInput')}</div>
                <div>${cell('offPeak', 'output')}</div>
              </div>
            </div>`;
        }).join('');

        // 时段窗口
        const windows: string[] = (peakHours.windows && peakHours.windows.length)
            ? peakHours.windows : DEFAULTS.peakHours.windows;
        const windowRows = windows.map((w: string) => {
            const [s, e] = String(w).split('-');
            return htmlWindowRow(s || '', e || '');
        }).join('');

        // 星期
        const weekdays: number[] = (peakHours.weekdays && peakHours.weekdays.length)
            ? peakHours.weekdays : DEFAULTS.peakHours.weekdays;
        const weekdayNames = ['一', '二', '三', '四', '五', '六', '日'];
        const weekdayCbs = weekdayNames.map((n, i) => {
            const v = i + 1;
            const checked = weekdays.includes(v) ? 'checked' : '';
            return `<label class="cb"><input type="checkbox" class="weekday-cb" value="${v}" ${checked}/> 周${n}</label>`;
        }).join('');

        // 节假日
        const holidays: string[] = peakHours.holidays || [];
        const holidaysText = holidays.join('\n');
        const firstHolidayYear = CHINA_PUBLIC_HOLIDAY_YEARS[0];
        const lastHolidayYear = CHINA_PUBLIC_HOLIDAY_YEARS[CHINA_PUBLIC_HOLIDAY_YEARS.length - 1];
        const builtInHolidayYears = firstHolidayYear === lastHolidayYear
            ? String(firstHolidayYear)
            : `${firstHolidayYear}–${lastHolidayYear}`;

        return /* html */ `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         background: var(--vscode-editor-background); padding: 20px 24px; }
  h2 { font-size: 14px; margin: 22px 0 8px; }
  h2:first-child { margin-top: 0; }
  .hint { font-size: 12px; color: var(--vscode-descriptionForeground); margin-bottom: 10px; }
  .price-block { border: 1px solid var(--vscode-panel-border, #333); border-radius: 6px;
                 padding: 10px 12px; margin-bottom: 12px; }
  .price-title { font-weight: 600; font-size: 13px; margin-bottom: 8px; }
  .price-grid { display: grid; grid-template-columns: 60px 1fr 1fr 1fr; gap: 6px 8px;
                align-items: center; font-size: 12px; }
  .price-grid .hdr { color: var(--vscode-descriptionForeground); font-size: 12px; }
  input[type=number], input[type=text], input[type=time], textarea {
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, #555); border-radius: 3px;
    padding: 3px 6px; width: 100%; box-sizing: border-box; font-size: 12px; }
  textarea { min-height: 80px; font-family: var(--vscode-editor-font-family, monospace); }
  .window-row { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; }
  .window-row input[type=time] { width: 110px; }
  .path-preview {
    margin-top: 6px;
    color: var(--vscode-descriptionForeground);
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground);
           border: none; padding: 5px 12px; border-radius: 3px; cursor: pointer; font-size: 12px; }
  button.secondary { background: var(--vscode-button-secondaryBackground);
                     color: var(--vscode-button-secondaryForeground); }
  button.small { padding: 2px 8px; font-size: 12px; }
  .row-actions { display: flex; gap: 8px; margin-top: 8px; }
  .cb { display: inline-flex; align-items: center; gap: 4px; margin-right: 12px; font-size: 12px; }
  #actions { margin-top: 24px; display: flex; gap: 10px; align-items: center; }
  #status { font-size: 12px; }
  #status.ok { color: var(--vscode-testing-iconPassed, #2ea043); }
  #status.err { color: var(--vscode-errorForeground, #f85149); }
</style>
</head>
<body>
  <h2>价格（元 / 百万 tokens）</h2>
  <div class="hint">留空表示沿用默认值（灰色占位符为默认值）。只填写需要覆盖的字段。</div>
  ${priceRows}

  <h2>高峰时段</h2>
  <div class="hint">时间窗口按北京时间（HH:mm-HH:mm），命中任一时段且当天在勾选的星期内，即按高峰价计。同一任务跨时段时，会从时段切换边界起自动拆分计费。</div>
  <div id="windows">${windowRows}</div>
  <div class="row-actions"><button class="secondary small" id="add-window">+ 添加时段</button></div>

  <div style="margin-top:12px">
    <div class="hint">高峰星期</div>
    ${weekdayCbs}
  </div>

  <div style="margin-top:12px">
    <div class="hint">已内置 ${builtInHolidayYears} 年中国法定节假日放假安排并自动全天按空闲价；这里只需补充额外日期（一行一个，YYYY-MM-DD）</div>
    <textarea id="holidays" placeholder="2028-01-01">${escapeHtml(holidaysText)}</textarea>
  </div>

  <h2>API Key 历史文件</h2>
  <div class="hint">只保存脱敏 API Key、指纹和来源，不保存 API Key 原文。留空使用扩展 globalStorage 下的 runtime-history.jsonl；相对路径以 globalStorage 为基准，支持 ~/ 开头。</div>
  <input type="text" id="apiKeyHistoryFile" value="${escapeHtml(apiKeyHistoryFile)}"
         placeholder="留空使用默认文件，或填写 D:\\codex-cost\\runtime-history.jsonl" />
  <div class="path-preview">实际文件：<span id="resolved-history-path">${escapeHtml(resolvedHistoryPath)}</span></div>

  <div id="actions">
    <button id="save">保存</button>
    <button id="reset" class="secondary">恢复默认</button>
    <span id="status"></span>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);

  function windowRowHtml(s, e) {
    return '<div class="window-row">' +
      '<input type="time" class="win-start" value="' + (s || '') + '" />' +
      '<span>—</span>' +
      '<input type="time" class="win-end" value="' + (e || '') + '" />' +
      '<button class="secondary small rm">删除</button>' +
      '</div>';
  }
  $('add-window').onclick = () => {
    const div = document.createElement('div');
    div.innerHTML = windowRowHtml('09:00', '12:00');
    $('windows').appendChild(div.firstChild);
  };
  document.addEventListener('click', e => {
    if (e.target.classList.contains('rm')) {
      e.target.closest('.window-row').remove();
    }
  });

  function collect() {
    const pricingOverrides = {};
    document.querySelectorAll('input[data-model][data-period][data-field]').forEach(inp => {
      const v = inp.value.trim();
      if (v === '') return;
      const n = Number(v);
      if (!isFinite(n) || n < 0) throw new Error('价格必须是非负数字');
      const { model, period, field } = inp.dataset;
      pricingOverrides[model] = pricingOverrides[model] || {};
      pricingOverrides[model][period] = pricingOverrides[model][period] || {};
      pricingOverrides[model][period][field] = n;
    });

    const windows = [];
    document.querySelectorAll('.window-row').forEach(row => {
      const s = row.querySelector('.win-start').value;
      const e = row.querySelector('.win-end').value;
      if (s && e) windows.push(s + '-' + e);
    });

    const weekdays = [...document.querySelectorAll('.weekday-cb:checked')].map(cb => Number(cb.value));

    const holidays = $('holidays').value.split('\\n')
      .map(s => s.trim()).filter(Boolean);

    return {
      pricingOverrides,
      peakHours: { windows, weekdays, holidays },
      apiKeyHistoryFile: $('apiKeyHistoryFile').value.trim(),
    };
  }

  function setStatus(text, cls) {
    const el = $('status');
    el.textContent = text || '';
    el.className = cls || '';
  }

  $('save').onclick = () => {
    try {
      const payload = collect();
      setStatus('保存中…', '');
      vscode.postMessage({ type: 'save', payload });
    } catch (e) {
      setStatus(e.message || String(e), 'err');
    }
  };
  $('reset').onclick = () => {
    if (!confirm('恢复所有默认值？当前自定义配置将被清除。')) return;
    vscode.postMessage({ type: 'reset' });
  };

  window.addEventListener('message', e => {
    const m = e.data;
    if (!m) return;
    if (m.type === 'saved') {
      if (m.resolvedHistoryPath) $('resolved-history-path').textContent = m.resolvedHistoryPath;
      setStatus(m.message, 'ok');
    }
    else if (m.type === 'error') setStatus(m.message, 'err');
  });

</script>
</body>
</html>`;
    }
}

/** 生成一行时段 HTML（TS 端使用，与 Webview 里的同名 JS 函数互不冲突） */
function htmlWindowRow(s: string, e: string): string {
    return '<div class="window-row">' +
        `<input type="time" class="win-start" value="${s}" />` +
        '<span>—</span>' +
        `<input type="time" class="win-end" value="${e}" />` +
        '<button class="secondary small rm">删除</button>' +
        '</div>';
}

function escapeHtml(s: string): string {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function randomNonce(): string {
    let s = '';
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 24; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
}

function validate(p: any): string | undefined {
    if (!p) return '数据为空';
    if (typeof p.apiKeyHistoryFile !== 'string') return 'API Key 历史文件路径格式错误';
    const ph = p.peakHours;
    if (!ph || !Array.isArray(ph.windows)) return '时段格式错误';
    for (const w of ph.windows) {
        const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(String(w));
        if (!m) return `时段格式错误：${w}`;
        if (m[1] >= m[2]) return `时段起点必须早于终点：${w}`;
    }
    if (!Array.isArray(ph.weekdays) || ph.weekdays.length === 0) return '至少勾选一个高峰星期';
    for (const d of ph.holidays || []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) return `节假日格式错误：${d}`;
    }
    return undefined;
}
