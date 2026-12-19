export function renderHtml(): string {
    return /* html */ `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  body {
    font-family: var(--vscode-font-family);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    min-width: 1028px;
    min-height: 100vh;
    box-sizing: border-box;
    margin: 0;
    padding: 20px 24px;
  }
  .card { width: 100%; min-width: 980px; }
  h2 { font-size: 15px; margin: 24px 0 10px; }
  .head { font-size: 13px; color: var(--vscode-descriptionForeground); }
  .total { font-size: 32px; font-weight: 600; margin: 6px 0 2px; }
  .sub { font-size: 12px; color: var(--vscode-descriptionForeground); margin-bottom: 16px; }
  .meta-grid {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 14px;
    padding-top: 2px;
    font-size: 12px;
  }
  .meta-grid .v { overflow-wrap: anywhere; }
  .meta-source { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .section {
    border: 1px solid var(--vscode-panel-border, #333);
    border-radius: 6px;
    padding: 10px 14px;
    margin-bottom: 10px;
  }
  .billing-segment {
    margin-top: 14px;
    padding-top: 10px;
    border-top: 1px dashed var(--vscode-panel-border, #333);
  }
  .billing-segment-head {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
    font-size: 12px;
    font-weight: 600;
  }
  .billing-segment-head .meta {
    color: var(--vscode-descriptionForeground);
    font-weight: 400;
  }
  .section-title { font-size: 13px; font-weight: 600; margin-bottom: 6px; }
  .row { display: flex; justify-content: space-between; font-size: 12px; line-height: 1.8; }
  .k { color: var(--vscode-descriptionForeground); }
  .v { font-family: var(--vscode-editor-font-family, monospace); }
  table {
    width: 100%;
    min-width: 980px;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: 12px;
    margin: 8px 0 4px;
  }
  th, td {
    padding: 5px 8px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--vscode-panel-border, #333);
  }
  th { font-weight: 600; color: var(--vscode-descriptionForeground); }
  td.num { font-family: var(--vscode-editor-font-family, monospace); text-align: right; }
  tfoot td { font-weight: 600; border-top: 1px solid var(--vscode-panel-border, #333); }
  th.time-col { width: 9%; }
  th.model-col { width: 14%; }
  th.identity-col { width: 34%; }
  th.cached-col { width: 10%; }
  th.uncached-col { width: 11%; }
  th.output-col { width: 8%; }
  th.cost-col { width: 7%; }
  th.period-col { width: 7%; }
  td.num { overflow-wrap: anywhere; }
  .identity-key {
    display: flex;
    gap: 8px;
    align-items: baseline;
    padding-bottom: 6px;
    margin-bottom: 6px;
    border-bottom: 1px dashed var(--vscode-panel-border, #333);
  }
  .identity-key .v { min-width: 0; overflow-wrap: anywhere; }
  .identity-input { line-height: 1.45; }
  .prompt-text, .prompt-full { white-space: pre-wrap; overflow-wrap: anywhere; }
  .prompt-empty { color: var(--vscode-descriptionForeground); }
  .prompt-details { margin: 0; }
  .prompt-details > summary {
    padding: 0;
    background: transparent;
    color: var(--vscode-textLink-foreground);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .prompt-full {
    margin-top: 6px;
    padding-left: 8px;
    border-left: 2px solid var(--vscode-panel-border, #333);
    color: var(--vscode-foreground);
  }
  .turn-meta-line {
    margin-top: 6px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    overflow-wrap: anywhere;
  }
  .turn-meta-line .v { color: var(--vscode-foreground); }
  details { margin-bottom: 8px; }
  summary {
    cursor: pointer;
    padding: 6px 10px;
    background: var(--vscode-textBlockQuote-background, rgba(127,127,127,0.1));
    border-radius: 4px;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="head">本轮消耗额度</div>
    <div id="current"><div class="sub">加载中…</div></div>
    <div id="today"></div>
    <div id="history"></div>
  </div>
  <script>
    const vscode = acquireVsCodeApi();

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
        '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
      }[c]));
    }

    function section(title, unit, tokens, amount) {
      return '<div class="section">' +
        '<div class="section-title">' + esc(title) + '</div>' +
        '<div class="row"><span class="k">单价</span><span class="v">' + esc(unit) + ' 元 / 百万 tokens</span></div>' +
        '<div class="row"><span class="k">用量</span><span class="v">' + esc(tokens) + ' tokens</span></div>' +
        '<div class="row"><span class="k">金额</span><span class="v">' + esc(amount) + ' 元</span></div>' +
        '</div>';
    }

    function renderCurrent(t) {
      if (!t) return '<div class="sub">暂无数据</div>';
      const segments = Array.isArray(t.segments) ? t.segments : [];
      return '<div class="total">' + esc(t.totalCostText) + ' 元</div>' +
        '<div class="sub">按「' + esc(t.periodLabel) + '」价格分段估算 · 开始 ' + esc(t.startedAtText) + '</div>' +
        renderModelMeta(t) +
        renderApiKeyMeta(t) +
        '<div class="section">' +
          '<div class="section-title">用户输入</div>' +
          renderUserInput(t.userInput) +
        '</div>' +
        segments.map((segment, index) =>
          renderBillingSegment(segment, index, segments.length)
        ).join('');
    }

    function renderBillingSegment(t, index, count) {
      const title = count > 1
        ? '计费段 ' + (index + 1) + ' / ' + count
        : '计费明细';
      return '<div class="billing-segment">' +
        '<div class="billing-segment-head">' +
          '<span>' + esc(title) + '</span>' +
          '<span class="meta">' + esc(t.periodLabel) + ' · ' + esc(t.startedAtText) + '</span>' +
        '</div>' +
        section('输入 · 缓存命中',   t.cachedInputUnitText,   t.cachedInputTokensText,   t.cachedInputCostText) +
        section('输入 · 缓存未命中', t.uncachedInputUnitText, t.uncachedInputTokensText, t.uncachedInputCostText) +
        section('输出',              t.outputUnitText,        t.outputTokensText,        t.outputCostText) +
      '</div>';
    }

    function renderUserInput(text) {
      const value = String(text == null ? '' : text);
      if (!value) return '<span class="prompt-empty">未记录</span>';
      const limit = 120;
      if (value.length <= limit) {
        return '<div class="prompt-text">' + esc(value) + '</div>';
      }
      const preview = value.slice(0, limit) + '…';
      return '<details class="prompt-details">' +
        '<summary>' + esc(preview) + '</summary>' +
        '<div class="prompt-full">' + esc(value) + '</div>' +
      '</details>';
    }

    function renderModelMeta(t) {
      return '<div class="section">' +
        '<div class="section-title">模型与推理</div>' +
        '<div class="meta-grid">' +
        '<span class="k">模型</span><span class="v">' + esc(t.model || 'unknown') + '</span>' +
        '<span class="k">推理档位</span><span class="v">' + esc(t.reasoningEffort || '未记录') + '</span>' +
        '<span class="k">Provider</span><span class="v">' + esc(t.modelProvider || '未记录') + '</span>' +
        '</div>' +
      '</div>';
    }

    function renderApiKeyMeta(t) {
      return '<div class="section">' +
        '<div class="section-title">API Key</div>' +
        '<div class="meta-grid">' +
        '<span class="k">API Key</span><span class="v">' + esc(t.apiKeyMasked || '未记录') + '</span>' +
        (t.apiKeySource
          ? '<span class="k">凭据来源</span><span class="v meta-source">' + esc(t.apiKeySource) + '</span>'
          : '') +
        '</div>' +
      '</div>';
    }

    function renderDayTable(day, expanded) {
      if (!day) return '<div class="sub">今天暂无记录</div>';
      const rows = day.records.map(t =>
        '<tr>' +
          '<td>' + esc(t.startedAtText) + '</td>' +
          '<td class="model-cell">' +
            '<div class="v">' + esc(t.model) + '</div>' +
            '<div class="turn-meta-line"><span class="k">推理档位</span> <span class="v">' +
            esc(t.reasoningEffort || '未记录') + '</span></div>' +
            (t.segmentCount > 1
              ? '<div class="turn-meta-line"><span class="k">计费段</span> <span class="v">' +
                esc(t.segmentIndex + ' / ' + t.segmentCount) + '</span></div>'
              : '') +
          '</td>' +
          '<td class="identity-cell">' +
            '<div class="identity-key"><span class="k">API Key</span><span class="v">' +
              esc(t.apiKeyMasked || '未记录') + '</span></div>' +
            '<div class="identity-input">' + renderUserInput(t.userInput) + '</div>' +
          '</td>' +
          '<td class="num">' + esc(t.cachedInputTokensText) + '</td>' +
          '<td class="num">' + esc(t.uncachedInputTokensText) + '</td>' +
          '<td class="num">' + esc(t.outputTokensText) + '</td>' +
          '<td class="num">' + esc(t.totalCostText) + '</td>' +
          '<td>' + esc(t.periodLabel) + '</td>' +
        '</tr>'
      ).join('');
      const openAttr = expanded ? ' open' : '';
      return '<details' + openAttr + '>' +
        '<summary>' + esc(day.date) + ' · ' + day.recordCount + ' 条记录 · ' + esc(day.totalCostText) + ' 元</summary>' +
        '<table>' +
        '<thead><tr><th class="time-col">时间</th><th class="model-col">模型与推理</th><th class="identity-col">API Key / 用户输入</th><th class="cached-col">输入 · 缓存命中</th><th class="uncached-col">输入 · 缓存未命中</th><th class="output-col">输出</th><th class="cost-col">费用</th><th class="period-col">时段</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
        '<tfoot><tr>' +
          '<td colspan="3">合计 ' + day.recordCount + ' 条记录</td>' +
          '<td class="num">' + esc(day.totalCachedText) + '</td>' +
          '<td class="num">' + esc(day.totalUncachedText) + '</td>' +
          '<td class="num">' + esc(day.totalOutputText) + '</td>' +
          '<td class="num">' + esc(day.totalCostText) + '</td>' +
          '<td></td>' +
        '</tr></tfoot>' +
        '</table>' +
      '</details>';
    }

    function renderCurrentInto(turn) {
      const container = document.getElementById('current');
      const nextKey = turn && turn.turnKey ? turn.turnKey : '';
      const sameTurn = container.dataset.turnKey === nextKey;
      const states = sameTurn
        ? [...container.querySelectorAll('details')].map(d => d.open)
        : [];

      container.innerHTML = renderCurrent(turn);
      container.dataset.turnKey = nextKey;
      if (sameTurn) {
        container.querySelectorAll('details').forEach((d, i) => {
          if (states[i] !== undefined) d.open = states[i];
        });
      }
    }

    function renderToday(date, day) {
      const container = document.getElementById('today');
      const states = [...container.querySelectorAll('details')].map(d => d.open);
      container.innerHTML = '<h2>今天 · ' + esc(date) + '</h2>' + renderDayTable(day, true);
      container.querySelectorAll('details').forEach((d, i) => {
        if (states[i] !== undefined) d.open = states[i];
      });
    }

    function snapshotDetails() {
      const states = {};
      document.querySelectorAll('#today details, #history details').forEach((d, i) => { states[i] = d.open; });
      return states;
    }
    function restoreDetails(states) {
      document.querySelectorAll('#today details, #history details').forEach((d, i) => {
        if (states[i] !== undefined) d.open = states[i];
      });
    }

    function renderFull(vm) {
      const scrollY = window.scrollY;
      const states = snapshotDetails();

      renderCurrentInto(vm.currentTurn);
      document.getElementById('today').innerHTML =
        '<h2>今天 · ' + esc(vm.todayDate) + '</h2>' + renderDayTable(vm.today, true);
      document.getElementById('history').innerHTML = vm.history && vm.history.length
        ? '<h2>历史</h2>' + vm.history.map(d => renderDayTable(d, false)).join('')
        : '';

      restoreDetails(states);
      window.scrollTo(0, scrollY);
    }

    window.addEventListener('message', e => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'full') {
        renderFull(msg.data);
      } else if (msg.type === 'current') {
        renderCurrentInto(msg.data);
        if (Object.prototype.hasOwnProperty.call(msg, 'today')) {
          renderToday(msg.todayDate, msg.today);
        }
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}
