import * as vscode from 'vscode';
import { LogWatcher, CostData, TurnRecord } from './logWatcher';
import { estimateUsage } from './costCalculator';
import { renderHtml } from './webviewHtml';
import { buildViewModel, turnToVM } from './viewModel';
import { formatAmount, formatInt, formatTime } from './utils';
import { SettingsPanel } from './settingsPanel';
import { EMPTY_RUNTIME_INFO } from './runtimeInfo';

let panel: vscode.WebviewPanel | undefined;

export function activate(context: vscode.ExtensionContext) {
    void removeLegacyApiKeyNameRules();

    const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBar.command = 'codexCost.showDetails';
    context.subscriptions.push(statusBar);

    let data: CostData = {
        currentTurn: undefined,
        days: [],
        runtime: EMPTY_RUNTIME_INFO,
    };
    let lastStructure = '';

    const updateStatus = () => {
        const t: TurnRecord | undefined = data.currentTurn;
        if (!t || (t.usage.input === 0 && t.usage.output === 0 && t.usage.cached === 0)) {
            statusBar.hide();
            return;
        }
        const est = estimateUsage(t.usage, t.model, t.startedAt);
        const apiKeyMasked = !t.completed && data.runtime.apiKeyMasked !== '未检测到'
            ? data.runtime.apiKeyMasked
            : (t.apiKeySnapshot?.apiKeyMasked || '未记录');
        const apiKeySource = !t.completed && data.runtime.apiKeySource
            ? data.runtime.apiKeySource
            : (t.apiKeySnapshot?.apiKeySource || '');
        statusBar.text = `$(credit-card) 本轮 ¥${formatAmount(est.totalCost)}`;
        statusBar.tooltip = [
            `模型：${t.model}`,
            `推理档位：${t.reasoningEffort || data.runtime.reasoningEffort || '未记录'}`,
            `API Key：${apiKeyMasked}`,
            apiKeySource ? `凭据来源：${apiKeySource}` : '',
            `开始：${formatTime(t.startedAt)}`,
            `计价：${est.periodLabel}`,
            `输入：${formatInt(t.usage.input)}（缓存 ${formatInt(t.usage.cached)}）`,
            `输出：${formatInt(t.usage.output)}`,
            '',
            '点击查看明细',
        ].filter(Boolean).join('\n');
        statusBar.show();
    };

    const updatePanel = () => {
        if (!panel) return;
        // 结构 = 天数 + 每天的轮数；结构变了就全量刷新
        const structure = data.days.length + ':' + data.days.map(d => d.turns.length).join(',');
        if (structure !== lastStructure) {
            lastStructure = structure;
            panel.webview.postMessage({ type: 'full', data: buildViewModel(data) });
        } else {
            // 结构没变：只更新「当前轮」数字，历史不重绘（滚动不受影响）
            panel.webview.postMessage({
                type: 'current',
                data: data.currentTurn
                    ? turnToVM(data.currentTurn, data.runtime)
                    : null,
            });
        }
    };

    const watcher = new LogWatcher((d) => {
        data = d;
        updateStatus();
        updatePanel();
    }, context.globalStorageUri.fsPath);
    watcher.start();
    context.subscriptions.push({ dispose: () => watcher.dispose() });

    context.subscriptions.push(
        vscode.commands.registerCommand('codexCost.showDetails', () => {
            if (panel) { panel.reveal(); return; }
            panel = vscode.window.createWebviewPanel(
                'codexCostDetails',
                'Codex 费用明细',
                vscode.ViewColumn.One,
                { enableScripts: true, retainContextWhenHidden: true }
            );
            lastStructure = '';
            panel.webview.html = renderHtml();
            panel.webview.onDidReceiveMessage((msg) => {
                if (msg && msg.type === 'ready') {
                    lastStructure = '';
                    updatePanel();
                }
            });
            panel.onDidDispose(() => { panel = undefined; lastStructure = ''; });
        }),

        vscode.commands.registerCommand('codexCost.refresh', () => {
            watcher.refreshNow();
            vscode.window.setStatusBarMessage('Codex 费用已刷新', 1500);
        }),

        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('codexCost')) {
                lastStructure = '';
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
