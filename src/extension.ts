import * as vscode from 'vscode';
import { LogWatcher, CostData, TurnRecord } from './logWatcher';
import { estimateSegments } from './costCalculator';
import { renderHtml } from './webviewHtml';
import { buildViewModel, currentTurnToVM, dayToVM } from './viewModel';
import { beijingToday, formatAmount, formatInt, formatTime } from './utils';
import { SettingsPanel } from './settingsPanel';
import { EMPTY_RUNTIME_INFO } from './runtimeInfo';

let panel: vscode.WebviewPanel | undefined;

export function activate(context: vscode.ExtensionContext) {
    void removeLegacyApiKeyNameRules();

    const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBar.command = 'codexCost.showDetails';
    statusBar.name = 'Codex 本轮费用';
    statusBar.text = '$(credit-card) Codex 成本';
    statusBar.tooltip = 'Codex 费用监控正在初始化，点击查看明细';
    statusBar.show();
    context.subscriptions.push(statusBar);

    const output = vscode.window.createOutputChannel('Codex Cost Monitor');
    context.subscriptions.push(output);

    let data: CostData = {
        currentTurn: undefined,
        days: [],
        runtime: EMPTY_RUNTIME_INFO,
    };
    let lastStructure = '';
    let lastCurrent = '';
    let lastWatcherError = '';

    const reportError = (error: unknown) => {
        const message = error instanceof Error
            ? `${error.message}\n${error.stack || ''}`.trim()
            : String(error);
        if (!message || message === lastWatcherError) return;
        lastWatcherError = message;
        output.appendLine(`[${new Date().toISOString()}] ${message}`);
    };

    const updateStatus = () => {
        const t: TurnRecord | undefined = data.currentTurn;
        if (!t) {
            statusBar.text = '$(credit-card) Codex 暂无记录';
            statusBar.tooltip = '未找到 Codex 会话记录，点击查看明细或执行“立即刷新”';
            statusBar.show();
            return;
        }
        const estimate = estimateSegments(t.segments, t.model, t.startedAt);
        const apiKeyMasked = !t.completed && data.runtime.apiKeyMasked !== '未检测到'
            ? data.runtime.apiKeyMasked
            : (t.apiKeySnapshot?.apiKeyMasked || '未记录');
        const apiKeySource = !t.completed && data.runtime.apiKeySource
            ? data.runtime.apiKeySource
            : (t.apiKeySnapshot?.apiKeySource || '');
        statusBar.text = `$(credit-card) 本轮 ¥${formatAmount(estimate.totalCost)}`;
        const segmentCosts = estimate.segments.length > 1
            ? estimate.segments
                .map((segment, index) =>
                    `第${index + 1}段 ${segment.periodLabel} ¥${formatAmount(segment.totalCost)}`
                )
                .join('；')
            : '';
        statusBar.tooltip = [
            `模型：${t.model}`,
            `推理档位：${t.reasoningEffort || data.runtime.reasoningEffort || '未记录'}`,
            `API Key：${apiKeyMasked}`,
            apiKeySource ? `凭据来源：${apiKeySource}` : '',
            `开始：${formatTime(t.startedAt)}`,
            `计价：${estimate.periodLabel}`,
            segmentCosts ? `分段费用：${segmentCosts}` : '',
            `输入：${formatInt(t.usage.input)}（缓存 ${formatInt(t.usage.cached)}）`,
            `输出：${formatInt(t.usage.output)}`,
            '',
            '点击查看明细',
        ].filter(Boolean).join('\n');
        statusBar.show();
    };

    const updatePanel = () => {
        const activePanel = panel;
        if (!activePanel || !activePanel.visible) return;
        // 结构 = 天数 + 每天的计费记录；结构变了就全量刷新
        const structure = data.days
            .map(day => `${day.date}:${day.records
                .map(record => `${record.id}:${record.apiKeySnapshot?.apiKeyFingerprint || ''}`)
                .join(',')}`)
            .join('|');
        if (structure !== lastStructure) {
            lastStructure = structure;
            const vm = buildViewModel(data);
            lastCurrent = vm.currentTurn ? JSON.stringify(vm.currentTurn) : '';
            void activePanel.webview
                .postMessage({ type: 'full', data: vm })
                .then(sent => {
                    if (!sent) {
                        lastStructure = '';
                        lastCurrent = '';
                    }
                }, reportError);
        } else {
            // 结构没变：只更新本轮和今天的数字，较早的历史不重绘（滚动不受影响）
            const current = data.currentTurn
                ? currentTurnToVM(data.currentTurn, data.runtime)
                : undefined;
            const signature = current ? JSON.stringify(current) : '';
            if (signature === lastCurrent) return;
            lastCurrent = signature;
            const todayDate = beijingToday();
            const todaySummary = data.days.find(day => day.date === todayDate);
            const today = todaySummary ? dayToVM(todaySummary) : undefined;
            void activePanel.webview.postMessage({
                type: 'current',
                data: current || null,
                todayDate,
                today,
            }).then(sent => {
                if (!sent) lastCurrent = '';
            }, reportError);
        }
    };

    const watcher = new LogWatcher((d) => {
        data = d;
        lastWatcherError = '';
        try {
            updateStatus();
            updatePanel();
        } catch (error) {
            reportError(error);
        }
    }, context.globalStorageUri.fsPath, reportError);
    watcher.start();
    context.subscriptions.push({ dispose: () => watcher.dispose() });

    context.subscriptions.push(
        vscode.commands.registerCommand('codexCost.showDetails', () => {
            if (panel) { panel.reveal(); return; }
            panel = vscode.window.createWebviewPanel(
                'codexCostDetails',
                'Codex 费用明细',
                vscode.ViewColumn.One,
                { enableScripts: true, retainContextWhenHidden: false }
            );
            const currentPanel = panel;
            lastStructure = '';
            lastCurrent = '';
            currentPanel.webview.html = renderHtml();
            currentPanel.webview.onDidReceiveMessage((msg) => {
                if (msg && msg.type === 'ready') {
                    lastStructure = '';
                    lastCurrent = '';
                    updatePanel();
                }
            });
            currentPanel.onDidChangeViewState(() => {
                if (currentPanel.visible) {
                    lastStructure = '';
                    lastCurrent = '';
                    updatePanel();
                }
            });
            currentPanel.onDidDispose(() => {
                if (panel === currentPanel) panel = undefined;
                lastStructure = '';
                lastCurrent = '';
            });
        }),

        vscode.commands.registerCommand('codexCost.refresh', () => {
            watcher.refreshNow();
            vscode.window.setStatusBarMessage('Codex 费用已刷新', 1500);
        }),

        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('codexCost')) {
                lastStructure = '';
                lastCurrent = '';
                watcher.refreshNow();
            }
        }),
		
		vscode.commands.registerCommand('codexCost.openSettings', () => {
			SettingsPanel.createOrShow(context.globalStorageUri.fsPath);
		}),
    );
}

export function deactivate() {}

async function removeLegacyApiKeyNameRules(): Promise<void> {
    const configuration = vscode.workspace.getConfiguration('codexCost');
    const inspected = configuration.inspect<unknown>('apiKeyNameRules');
    if (!inspected) return;

    const scopes = [
        { target: vscode.ConfigurationTarget.Global, value: inspected.globalValue },
        { target: vscode.ConfigurationTarget.Workspace, value: inspected.workspaceValue },
        { target: vscode.ConfigurationTarget.WorkspaceFolder, value: inspected.workspaceFolderValue },
    ];
    for (const scope of scopes) {
        if (scope.value === undefined) continue;
        try {
            await configuration.update('apiKeyNameRules', undefined, scope.target);
        } catch {
            // 清理失败不影响费用监控。
        }
    }
}
