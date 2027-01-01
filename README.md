# Codex Cost Monitor

在 VS Code 状态栏和明细面板中查看 Codex 任务的 token 用量，并按 DeepSeek 价格估算本轮、当天和历史费用。

[下载最新版本](https://github.com/Fire1000/codex-cost-monitor/releases/latest) · [问题反馈](https://github.com/Fire1000/codex-cost-monitor/issues)

> 费用是根据本地 Codex 日志和可配置价格表计算的估算值，不是 DeepSeek 或 OpenAI 的官方账单。

## 功能

- 状态栏实时显示本轮费用，悬停可查看模型、推理档位、脱敏 API Key 和用量。
- 本轮消耗汇总当前任务的全部计费段，并展示 Provider、凭据来源、用户输入及每段输入/输出费用拆解。
- 同一任务跨越高峰和空闲时段时自动拆成多个计费段；“今天”和“历史”按计费段展示。
- “今天”和“历史”按日期整理计费记录，API Key 与用户输入合并为一列上下展示。
- 明细页面自动铺满编辑器区域，最小宽度为 980px。
- 支持分别配置缓存命中输入、缓存未命中输入和输出的价格。
- 自动按中国法定节假日计算空闲时段，并支持补充自定义日期。
- 可配置脱敏 API Key 历史文件的保存位置。

## 安装

### 使用 GitHub Release 安装

1. 打开仓库的 **Releases** 页面。
2. 下载最新版本的 `codex-cost-monitor-<version>.vsix`。
3. 在 VS Code 中打开扩展面板。
4. 点击右上角 `…`，选择 **从 VSIX 安装…**。
5. 安装完成后重新加载 VS Code 窗口。

也可以在终端执行：

```powershell
code --install-extension .\release\codex-cost-monitor-0.1.1.vsix
```

### 前置条件

- VS Code 1.85 或更高版本。
- Codex 已至少执行过一次任务。
- Codex 会话日志位于 `CODEX_HOME` 指定目录，或默认的 `~/.codex/sessions/`。

## 快速开始

1. 使用 Codex 执行一次任务。
2. 查看状态栏右下角的 `本轮 ¥...`。
3. 点击状态栏，打开费用明细。
4. 在命令面板执行 `Codex 费用：打开配置界面` 调整价格和高峰时段。

常用命令：

| 命令 | 作用 |
|---|---|
| `Codex 费用：显示本轮明细` | 打开费用面板 |
| `Codex 费用：立即刷新` | 重新扫描 Codex 日志 |
| `Codex 费用：打开配置界面` | 调整价格、时段和 API Key 历史文件 |

## 配置

配置界面会将设置写入用户级 `settings.json`，切换工作区后仍然生效。

### 价格覆盖

单位均为“元 / 百万 tokens”。未填写的字段继续使用内置默认价。

```json
"codexCost.pricingOverrides": {
  "deepseek-flash": {
    "peak": {
      "cachedInput": 0.04,
      "uncachedInput": 2.0,
      "output": 8.0
    },
    "offPeak": {
      "cachedInput": 0.02,
      "uncachedInput": 1.0,
      "output": 4.0
    }
  }
}
```

### 高峰时段

时间按北京时间计算。`weekdays` 中 `1` 代表周一，`7` 代表周日。

扩展已内置国务院办公厅公布的 2025–2027 年中国法定节假日放假安排，无需配置，放假日期全天按空闲价计算。调休上班的周六、周日仍按自然周末计为空闲时段。

```json
"codexCost.peakHours": {
  "windows": ["09:00-12:00", "14:00-18:00"],
  "weekdays": [1, 2, 3, 4, 5],
  "holidays": ["2028-01-01"]
}
```

`holidays` 只用于补充内置日历未覆盖的日期，内置法定节假日始终生效。`peakHours` 是整体覆盖，修改时请填写完整的 `windows`、`weekdays` 和 `holidays`。

### API Key 历史文件

默认文件为扩展 `globalStorage` 目录下的 `runtime-history.jsonl`。可以配置为绝对路径、相对于 `globalStorage` 的路径，或以 `~/` 开头的用户目录路径。

```json
"codexCost.apiKeyHistoryFile": "D:\\codex-cost\\runtime-history.jsonl"
```

配置页面会显示解析后的实际文件路径。该文件只保存脱敏 API Key、SHA-256 指纹、凭据来源和捕获时间，不保存 API Key 原文。

## 内置参考价

| 模型 | 时段 | 缓存命中 | 缓存未命中 | 输出 |
|---|---|---:|---:|---:|
| `deepseek-flash` | 空闲 | 0.02 | 1.0 | 4.0 |
| `deepseek-flash` | 高峰 | 0.04 | 2.0 | 8.0 |
| `deepseek-v4-pro` | 空闲 | 0.15 | 4.5 | 13.5 |
| `deepseek-v4-pro` | 高峰 | 0.30 | 9.0 | 27.0 |

默认高峰时段为北京时间周一至周五 `09:00–12:00`、`14:00–18:00`，中国法定节假日、周末及每日其余时段为空闲时段。

费用公式：

```text
总费用 = 缓存命中输入费用 + 缓存未命中输入费用 + 输出费用
```

```text
缓存命中输入费用   = 缓存命中 tokens / 1,000,000 × 缓存命中单价
缓存未命中输入费用 = 未命中缓存 tokens / 1,000,000 × 缓存未命中单价
输出费用           = 输出 tokens / 1,000,000 × 输出单价
```

计费按日志中每次 `token_count` 的记录时间归入对应时段：

- 同一任务中，相邻用量落在同一时段时合并为一个计费段；时段切换时从实际切换边界起建立新计费段，之后即使切回原时段也不会与更早的计费段合并。
- 本轮费用是当前任务所有计费段分别按各自时段单价计算后的合计，状态栏和本轮明细都会按段展示。
- 今天和历史按计费段展开为多条记录；任务跨日期时，各计费段归入其实际发生日期。
- 历史计费段使用自身时间判断时段，不会因当前时间变化而改用当前时段价格；修改价格或高峰时段配置后会按新配置重新计算。

## 数据与隐私

- 插件只读取 Codex 写入本机的会话日志。
- 当前 API Key 从 Codex 配置、`auth.json` 或相关环境变量中读取。
- 界面只显示脱敏后的 API Key，不显示原文。
- API Key 历史记录不包含原文，只保存脱敏值、SHA-256 指纹和来源。
- 计费与日志解析均在本机完成，插件不会上传会话内容或 API Key。

## 常见问题

### 状态栏没有显示费用

1. 确认 Codex 已经运行过至少一轮任务。
2. 执行 `Codex 费用：立即刷新`。
3. 如使用了自定义日志目录，检查 `CODEX_HOME` 是否指向正确位置。

快速检查日志：

```powershell
Get-ChildItem -Recurse -Filter "rollout-*.jsonl" "$env:USERPROFILE\.codex\sessions" |
  Sort-Object LastWriteTime |
  Select-Object -Last 3 Name, LastWriteTime, FullName
```

### 费用和官方账单不一致

- 插件按 Codex 本地日志中的 token 记录估算。
- 每个计费段会累加落到该时段内的模型请求 token 用量，并按该段时段价格计费。
- 内置价格是参考价，DeepSeek 调价后需要在配置界面更新。
- 内置日历覆盖范围之外的年份，请确认已在 `holidays` 中补充对应日期。

### 历史轮次显示“未记录”API Key

Codex 日志不保存 API Key。扩展中断后，会使用同一会话前后轮次中一致的脱敏值和指纹自动补回漏记轮次；来源中会标记“相邻轮次恢复”。如果轮次前后缺少可用于对照的记录，或前后 API Key 不一致，则仍不会猜测补录。

## 开发

```powershell
git clone https://github.com/Fire1000/codex-cost-monitor.git
cd codex-cost-monitor
npm ci
npm run compile
```

在 VS Code 中按 `F5` 启动扩展开发宿主。修改代码后也可以运行：

```powershell
npm run watch
```

### 生成发布包

```powershell
npm run package:release
```

脚本会删除 `release/` 中旧的 `.vsix`，只保留当前 `package.json` 版本对应的安装包。发布 GitHub Release 时上传该文件即可。

### 项目结构

```text
src/
├── extension.ts       # 扩展入口、状态栏、命令与面板生命周期
├── logWatcher.ts      # 扫描并解析 Codex 会话日志
├── runtimeInfo.ts     # 读取模型、Provider 与脱敏凭据
├── runtimeHistory.ts  # 保存按轮次关联的脱敏 API Key 快照
├── chinaHolidays.ts   # 内置中国法定节假日放假安排
├── costCalculator.ts  # 模型匹配、时段判断和费用计算
├── viewModel.ts       # Webview 展示数据
├── webviewHtml.ts     # 费用明细页面
├── settingsPanel.ts   # 可视化配置页面
└── utils.ts           # 时间与格式化工具
```

## 已知限制

- 依赖 Codex 本地日志的未公开格式，Codex 更新后可能需要同步调整解析逻辑。
- 不会自动从官网同步价格。
- 日志较多时，首次扫描可能需要少量时间。
- API Key 历史从扩展开始运行后才有可靠记录。
- 单条 `token_count` 用量无法再细分到多个时段，按该条日志的记录时间归属；任务跨时段时会在相邻用量进入不同时段后拆分为多条记录。

## 许可证

[MIT](LICENSE)
