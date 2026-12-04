# 内嵌浏览器与 AI 浏览器操控

本文是 Pi Studio 悬浮工具面板中的浏览器，以及后续「Agent 可在可见浏览器中阅读与操作网页」能力的正式设计。它描述产品边界、分层能力、主进程控制面、工具契约、权限模型与分阶段交付；实现细节以代码为准，本文只固定约定。

相关边界见 [能力模块与依赖边界](capabilities.md)、[会话内容展示规则](conversation-content.md) 与 [资源作用域](../guides/resources.md)。

## 1. 目标与非目标

### 1.1 产品定位

Pi Studio 的浏览器是**工程工作台浏览器**，不是通用个人浏览器，也不是独立的「浏览器 Agent 产品」。

典型场景：

- 打开 `localhost` 预览、文档站、API 控制台、登录后的内部工具；
- Agent 在所属对话的浏览器工作区后台测试，人工可随时打开同一个页面观察或接管；
- 后续让 Agent 在受控权限下读取页面结构、截图，并对页面执行点击、输入等操作；
- 人可随时接管，且能看清 Agent 正在看什么、要做什么。

它与会话里「搜索/读取网页」工具互补：后者偏抓取与引用；本能力偏**可见、可交互、可接管的真实浏览会话**。

### 1.2 对标与取舍

| 参考 | 可借鉴 | 不照搬 |
| --- | --- | --- |
| ChatGPT 内嵌 / Browser Use 类能力 | 独立会话配置文件、按站点权限、Agent 可读可操作、人工可见与接管、可选标注与底层调试 | 完整消费级浏览器、默认系统 Cookie、无审批的任意操控 |
| 智谱等助手内嵌浏览器 | 侧栏多标签、地址栏与导航、和对话并排 | 重社交/资讯门户形态 |
| 桌面自动化 / CDP 工具链 | 结构化快照、动作语义、可回放的操作日志 | 默认开启完整 Chrome DevTools Protocol、静默接管用户日常 Chrome |

Studio 优先服务开发与项目交付，不把「替用户逛全网」当作默认目标。

### 1.2.1 设置与资料（已落地）

| 能力 | 约定 |
| --- | --- |
| 链接打开目标 | `webLinkOpenTarget` / `localLinkOpenTarget`：全部网页 / 全部本地链接。`workbench`=在 Studio 内打开（可浏览页面→工具面板浏览器，其他文件→预览，**不是** HTML 专用项）；`system`=系统浏览器或默认应用。 |
| 打开约束 | `linkOpenInstructAgent`（默认开）：会话 instructions + 浏览器 section 说明规则。`linkOpenBlockExternal`（默认开）：bash `beforeTool` 拦截 open/Playwright/系统浏览器。二者均可在设置中关闭。 |
| 下载询问路径 | `askDownloadPath` 为真时，内嵌分区下载先弹出保存位置；默认仍写入 Studio 托管下载目录。 |
| 偏好热更新 | `setBrowserPreferences` 通过 `subscribeBrowserPreferences` 广播 `{ type: 'preferences' }`，工具面板即时刷新（如完整网址）。 |
| 密码 | 主进程 `safeStorage` 信封；列表不含明文；仅显式「显示」IPC 可揭密；不向模型暴露。 |
| 联系信息 | 本机设置投影，便于查阅；当前不做网页自动填入。 |
| 扩展 | 仅加载已解压目录（`manifest.json`）；路径持久化并在启动时 best-effort 恢复；非扩展商店客户端。 |
| 外接 Chrome | 设置页发现/连接；浏览器页显示已外接会话条并可一键断开；`{ type: 'external', sessions }` 事件。 |

### 1.3 非目标（当前阶段明确不做）

- 成为默认系统浏览器，或同步系统 Chrome/Safari 的全部书签、扩展与 Cookie。
- 无审批的跨站登录、支付、下载可执行文件；不提供扩展商店一键安装（仅可选加载本机已解压扩展）。
- 扩展或模型注入任意 HTML/JS/CSS 到浏览器壳层（扩展 UI 仍走声明式数据）。
- 用扩展完整性摘要冒充操作系统级沙箱。
- 将完整 CDP 或外接 Chrome 作为**默认**路径（二者仅高级设置、默认关闭）。
- 多窗口浏览器产品形态。

## 2. 现状

| 层级 | 现状 |
| --- | --- |
| UI | `BrowserPanel` + **设置 → 浏览器**：多 guest 标签、历史、下载、清除数据、Agent 接管、站点策略、链接打开目标、下载询问路径、密码/联系人/解压扩展、外接 Chrome 状态条；工具面板入口；快捷键 `Mod+Shift+B`。 |
| 目标规范化 | `browser-target.ts`：补全 `https://`、允许显式 `file://…/*.html`。 |
| Guest | `<webview>` + `persist:pi-browser`；无 preload / nodeIntegration；`will-attach-webview` 限制 partition。 |
| Main service | `electron/main/services/browser/`：会话、下载、标签注册表、snapshot/截图、动作队列、站点策略、高级设置。 |
| Agent | `capabilities/browser`：tabs/open/navigate/snapshot/screenshot/click/type/scroll/wait/select/dialog/download/highlight；可选 `browser_evaluate` / `browser_cdp` / `browser_external`（默认关）。 |
| 权限 | 工具层 permissions + 站点 × action_class 第二道闸门；localhost 默认放行 read/act/wait/navigate。 |

地址栏右侧的「网页开发者工具」打开当前网页的 Chromium DevTools。用 Console 查看日志，用 Network 检查请求，再次点击按钮可关闭窗口。

智能体可用 `browser_console` 按级别读取当前文档及同源子页面的日志，用 `browser_network` 查找失败请求。开发者工具窗口关闭时也会采集。刷新或打开新文档后，控制台日志从头记录。

结论：L0–L4 主路径已落地（含设置页、可选 evaluate/CDP/外接 Chrome，均默认关）；WebContentsView 迁移仍为可选后续。

## 3. 目标架构

### 3.1 逻辑分层

```text
┌─────────────────────────────────────────────────────────────┐
│  Renderer：工具面板浏览器（多标签、地址栏、下载/历史入口）   │
│  JSON 安全状态 only；不持有 webContents / CDP / 凭据         │
└───────────────────────────┬─────────────────────────────────┘
                            │ IPC（browser.*）
┌───────────────────────────▼─────────────────────────────────┐
│  Main：Browser Service                                      │
│  标签生命周期 · 导航 · 会话 partition · 下载 · 历史投影     │
│  权限决策 · 操作队列 · 人工接管 · 审计事件                  │
└───────────────┬─────────────────────────────┬───────────────┘
                │                             │
                ▼                             ▼
     Guest WebContents / webview      Browser capability（Agent）
     独立 partition，不可信页面        tools → 调用 Browser Service
                                      Durable 为执行事实来源
```

原则：

1. **Guest 页面永远不可信**；主进程是唯一控制面。
2. **Pi Durable 仍是 Agent 执行事实的唯一来源**；浏览器标签状态、权限与下载元数据由 Studio SQLite / 用户数据目录投影，不回写 `~/.pi`。
3. **渲染进程只拿可序列化快照**（标签 id、url、title、loading、权限状态等），不拿句柄、路径密钥或原始扩展实现。
4. **会话浏览器与人工查看**。Agent 在所属会话的后台标签中执行工具。用户可从工作区的机器人标签查看同一个页面，自行选择查看位置。

### 3.2 源码归属（目标落点）

| 区域 | 职责 |
| --- | --- |
| `electron/main/services/browser/` | 应用服务：partition、标签/导航、下载、历史、截图与动作执行、与窗口绑定。**不**直接注册 Agent 工具。 |
| `electron/main/capabilities/browser/`（后续） | Agent 能力：manifest、工具提供、与 permissions 协作、公共 `index.cjs`。 |
| `electron/main/ipc/` 浏览器域 | 薄传输：renderer ↔ Browser Service；能力侧走既有工具通道，不把 Durable 句柄塞进 IPC。 |
| `web/src/shell/right-panel/` | 提供工作区文件与 Git 视图。 |
| `web/src/features/browser/` | hooks、纯函数、下载/历史面板等可复用 UI；不放 Electron 专有状态。 |
| `tests/electron/*browser*`、`tests/web/*browser*` | 按边界命名；安全与工具契约必须有自动测试。 |

能力注册继续走显式静态表，禁止运行时扫目录。

### 3.3 会话与身份隔离

| 配置 | 约定 |
| --- | --- |
| 默认 partition | 继续使用独立 `persist:pi-browser`（或等价命名空间），与应用主会话、系统浏览器隔离。 |
| Cookie / 存储 | 默认**不**导入系统浏览器 Cookie；用户若需登录，在内嵌浏览器内显式登录。 |
| 工作区可选配置（后期） | 可为工作区提供独立 partition 前缀，避免项目 A 的登录态污染项目 B；默认仍是用户级 Studio 浏览器配置文件。 |
| 本地文件 | 仅显式 `file://` HTML 文档 + 同目录资源；不得变成通用文件管理器。 |
| 外链 | 「在系统浏览器打开」保持显式动作；Agent 打开外链须遵循打开位置设置；默认工作台，不得擅自用系统浏览器完成敏感流程。 |
| 链接预览 | 由 `webLinkOpenTarget` / `localLinkOpenTarget` 决定。默认工作台：`browser_open` 打开可浏览页面，其他本地文件进应用内预览。`linkOpenBlockExternal` 只拦截 **bash** 里的 open / Playwright / 终端起浏览器；**MCP 工具（含 Chrome DevTools MCP）不在此拦截范围内**。 |

## 4. 能力分层（L0–L4）

能力按层递进；上层依赖下层稳定。产品可以只对用户开放到某一层，但实现与权限模型按层设计，避免后期推倒。

| 层 | 名称 | 内容 | 默认权限 |
| --- | --- | --- | --- |
| **L0** | 壳 | 多标签、导航、地址规范化、加载失败、外链、基本设置入口 | 用户本地操作；Agent 仅可「请求打开/聚焦」经确认或白名单 |
| **L1** | 只读感知 | 可访问性/DOM 精简快照、截图、当前 URL/title、选区文本、控制台错误摘要（可选） | 对已打开标签默认允许 Agent **读**；跨域新开页需策略 |
| **L2** | 受控操作 | 点击、类型、滚动、等待选择器/导航、前进后退、在页内查找 | 按 **站点 × 动作类** 询问或允许；写操作默认 ask |
| **L3** | 敏感面 | 文件选择、下载保存、剪贴板写入、弹窗/对话框、表单提交到未知域、清除存储 | 默认 deny 或强制 ask；高风险需更强确认 |
| **L4** | 底层 | CDP/调试器、脚本求值、挂接外部 Chrome、自定义协议 | 默认关闭；仅高级设置 + 显式信任；生产默认不暴露给普通对话 |

**人工接管**：任意时刻用户输入焦点进入页面或点击「接管」，暂停 Agent 操作队列；恢复需明确继续。接管状态投影到会话 UI 与工具结果。

## 5. 权限模型

浏览器权限是**工具权限的特化**，仍遵守全局 `deny > ask > allow`，并与 [资源作用域](../guides/resources.md) 一致：用户 / 精确工作区 / 精确会话显式规则共同参与。

### 5.1 决策键

最小决策维度：

```text
(scope) × origin_pattern × action_class × [optional tool_name]
```

建议 `action_class`：

| action_class | 示例 |
| --- | --- |
| `navigate` | 打开 URL、跟链、改地址 |
| `read` | snapshot、screenshot、get_title |
| `act` | click、type、scroll、hover、select |
| `wait` | wait_for、wait_navigation |
| `download` | 接受下载、选择保存路径 |
| `clipboard` | 读/写剪贴板 |
| `dialog` | alert/confirm/prompt、beforeunload |
| `storage` | 清 Cookie、清缓存 |
| `evaluate` | JS 求值、CDP（L4） |

`origin_pattern` 使用可审计的主机匹配（精确 host、`*.example.com`、`localhost`、`*.local`），避免过宽的 `*` 作为工作区默认。

### 5.2 默认策略（建议基线）

| 场景 | 基线 |
| --- | --- |
| `http://localhost` / `127.0.0.1` / 常见本地端口 | `read` + `act` 可工作区默认 allow；`download`/`evaluate` 仍 ask |
| 用户已打开的当前标签 | `read` allow；`act` ask（或工作区信任后 allow） |
| 新 origin 导航 | `navigate` ask |
| 未知公网 | `read` ask 或 allow-once；`act` ask |
| `evaluate` / CDP / 系统浏览器 | deny，直到用户高级设置打开 |

权限 UI 需展示：站点、动作类、永久/仅本会话/仅一次，以及最近一次 Agent 请求原因（来自工具参数的短说明）。

### 5.3 与现有 permissions 能力的关系

- 浏览器工具仍走 `electron/main/capabilities/permissions/` 的工具守卫。
- Browser Service 在执行前做**第二道**站点策略校验（防止工具层通过后 origin 已跳转到未授权域）。
- 会话内容区对浏览器相关工具步骤的展示遵循 [会话内容展示规则](conversation-content.md)：收起时显示动作与目标 URL/选择器摘要，展开可看参数与结果；成功读取的网页来源可进入来源列表（与现有 web sources 策略对齐，避免重复刷屏）。

## 6. Agent 工具契约

工具名以下表为设计约定；实现时可加 `browser_` 前缀或纳入 MCP 风格提供者，但**语义与参数应稳定**，以便技能与提示词依赖。

### 6.1 工具一览

| 工具 | 层 | 作用 | 主要参数 | 结果要点 |
| --- | --- | --- | --- | --- |
| `browser_tabs` | L0 | 列出/聚焦标签 | `action: list\|focus`，`tabId?` | 标签列表（id、title、url、active） |
| `browser_open` | L0 | 打开或复用 | `url`，`newTab?`，`tabId?` | `tabId`、最终 url |
| `browser_navigate` | L0 | 当前标签导航 | `tabId?`，`url` \| `back` \| `forward` \| `reload` | 导航后 url/title |
| `browser_snapshot` | L1 | 结构化页面快照 | `tabId?`，`mode?`，`frameRef?`，`interactiveOnly?`，`viewportOnly?`，`maxChars?`，`includeIframes?` | DOM 快照与 Chromium 原生无障碍树，支持增量 diff 压缩 |
| `browser_discover_fields` | L1 | 查找表格候选与实际字段 | `selector?`，`tableHint?`，`fields?`，`frameRef?`，分页参数 | 列出原生和 ARIA 表格、字段与候选列。只有范围和请求字段均唯一时提供 `extractArgs` |
| `browser_extract` | L1 | 按字段提取页面记录 | `selector?`，`rowSelector?`，`fields[]`，`frameRef?`，`candidateId?`，`offset?`，`limit?` | 结构化值、逐字段来源和问题，支持原生表格及行内选择器 |
| `browser_extract_pages` | L2 | 逐页或逐批提取订单表 | `extract`，`orderField`，`mode?`，`nextSelector?`，`scrollSelector?`，`virtualized?`，`markerSelector?`，`readySelector?`，`endSelector?`，`maxPages?`，`timeoutMs?` | 支持下一页、加载更多和无限滚动。保留去重结果、来源和每次输入的验证状态 |
| `browser_inspect` | L1 | 设计系统、样式、动效与滚动提取 | `mode: tokens\|element\|motion\|scroll`，`ref?`，`hoverRef?`，`focusRef?`，`clickRef?` | 只读结构化提取：CSS 变量/色彩/字体/间距、元素计算样式与受限只读 CDP 匹配规则、`@keyframes`/自动 hover `interactiveDeltas`、多停靠点滚动编排 |
| `browser_screenshot` | L1 | 视口或全页图 | `tabId?`，`fullPage?` | 1× 逻辑上限 JPEG（视口 1440px / 全页受限只读 CDP 拼接），进入会话附件管道 |
| `browser_click` | L2 | 点击 | `ref` 或坐标策略见下 | 成功/失败原因；返回紧凑增量 snapshot 摘要 |
| `browser_type` | L2 | 输入 / 批量填表 | `ref`+`text` 或 `fields[]`，`submit?`，`clear?` | 框内用 AX 控件编号。AX 批量填写须同一文档，框内提交用带 `expect` 的批次 |
| `browser_press` | L2 | 按键和快捷键 | `key`、`ref?` | 框内用 AX 控件编号，焦点复核后发送 Chromium 键盘事件 |
| `browser_scroll` | L2 | 滚动 | `ref?`，`direction`，`amount?` | 即时滚动，支持页面或滚动容器 |
| `browser_wait` | L2 | 等待 | `ref?`，`selector?`，`text?`，`textGone?`，`urlIncludes?`，`networkIdle?`，`timeoutMs` | 超时为明确错误 |
| `browser_select` | L2 | 原生 `<select>` / 自定义 ARIA 下拉选择 | `ref`，`values` | 支持框内原生单选和多选。DOM 路径也支持 Radix/ARIA 下拉 |
| `browser_batch` | L2 | 批量多步交互 | `steps[]`（1–15 步），每步可传 `target`、`waitFor`、`expect` | 同一标签队列串行执行，逐步返回阶段耗时、失败码和输入状态，结果未确认时停止 |
| `browser_viewport` | L2 | 视口尺寸与媒体特性模拟 | `preset?`，`width?`，`height?`，`colorScheme?`，`reducedMotion?`，`reset?` | 支持 `prefers-color-scheme` / `prefers-reduced-motion` 模拟与截图验收 |
| `browser_dialog` | L3 | 处理对话框 | `accept?`，`promptText?` | 需权限 |
| `browser_download` | L3 | 查询/保存下载 | `id`，`action` | 路径不直接回给不可信方；对 Agent 给安全投影 |
| `browser_highlight` | L1 | 页面标注 | `ref?`，`clear?`，`label?` | 给人看 Agent 目标；动作前也会自动高亮 |
| `browser_evaluate` | L4 | 页内脚本求值 | `expression`，`tabId?` | **默认关**；需高级开关 + 站点 evaluate allow |

**元素定位**优先使用 snapshot 返回的 `ref`。点击前检查目标是否能收到指针事件，遇到遮挡时返回错误，等待上层界面处理后重试。

**字段发现与提取**分别使用 `browser_discover_fields` 和 `browser_extract`。发现返回可见表格的标题、实际列名、重复列及候选位置。可选 `tableHint` 按表格标题、附近标题、无障碍名称或 DOM ID 做字面筛选，字段别名做精确匹配。如果多个范围或列符合条件，工具保留候选。调用方可显式选择某张表的 `extractScope` 和某列的 `extractField`。

原生表格按完整列标题或从 1 起算的逻辑列序号取值。可以同时指定标题和序号，验证该列标题仍然匹配。卡片、列表或自定义表格使用范围、行选择器以及行内字段选择器。发现返回的 `candidateId` 绑定当前文档的表格节点。ARIA 表格还会复核用于生成选择器的表头与布局。字段支持字符串、数字、布尔值、字符串允许值与必填标识。缺失、歧义和不符合约束的数据统一保留为 `null`，并附字段问题。

发现和提取都在隔离世界读取当前文档，沿用站点 read 授权。跨域子框使用 AX `frameRef` 绑定原文档并独立授权。提取来源含 URL、范围和每条记录的坐标。原生表格坐标是 1 起算的物理行与单元格，选择器模式使用行／范围内的相对 CSS 路径。长列表返回 `nextOffset`，单次最多 50 条和约 20 KB 模型正文。复跑用 `pnpm run qa:browser-panel --field-discovery` 和 `pnpm run qa:browser-panel --extract-benchmark --iterations=10`。

**订单表逐页提取**复用发现结果的 `extractArgs`，第一页保留 `candidateId`，并由调用方提供字符串订单字段和唯一的下一页控件。`extract-pages.cjs` 在同一标签动作队列中读取整页。选中控件必须满足站点 `read` / `act` 授权及 Chromium 指针命中检查，每次翻页只发送一次左键。点击后的轮询只读取证据。表格绑定有效、订单集合变化且读数稳定后才接收下一页。提供 `markerSelector` 时页码也必须变化，可用 `readySelector` 和 `aria-busy` 标记加载状态。

顶层支持同源整页导航。iframe 内原文档更新仍校验原表结构。子框整页跳转后，旧编号继续失效。分页仅在自己的点击之后，按原 Chromium frame 和各级父文档的嵌入节点找回同一框，以提交后的 loader 和来源分配新引用。已知异源链接在点击前校验目标授权，实际提交的来源在字段发现和读取前复核 `read` / `act`。以原表格名称和确切字段别名重新发现，唯一结果可以使用新的选择器和列序。匹配歧义、框被替换或权限不满足时停止。

每个订单保留首次读到的值、字段问题和所有已接收页的来源坐标。`records[].sources[].page` 对应 `pages[].page` 的 URL 和页码标记。框内来源还记录该页使用的框引用和范围选择器。`flips[]` 记录输入是否发出及是否确认。若下一页无新订单或结果无法确认，保留已接收页并停止。相同停止现场再次调用会返回 `previous_stop`。该工具是会改变网页状态的交互工具，纳入计划审计，Durable 恢复时不自动重放。默认最多 5 页，硬上限 10 页、每页 200 条和约 40 KB 输出，达到限制时停止。

**无分页按钮的订单表**使用 `mode: "load_more"` 或 `"infinite_scroll"`。加载更多要求 `nextSelector` 唯一，沿用只点击一次的原生点击路径。无限滚动默认移动文档视口，也可用 `scrollSelector` 指定包含表格的唯一滚动容器。追加式列表单次滚到底，验证原订单仍在渲染范围且出现新订单。回收行节点的虚拟表显式传 `virtualized: true`，每次移动半个视口，通过旧窗口后缀和新窗口前缀的连续重叠确认位置衔接。

滚动在 Chromium 隔离世界复核原表、容器身份、位置和内容后消费一次本地凭据，再执行一次 `scrollTo`。这两种模式在当前文档内读取。授权读取无需 `act`，执行加载需按实际框来源检查 `read` / `act`。`pages[]` 在此代表确认过的批次，滚动批次还带 `scrollTop`。累积视图中原坐标仍在的订单只记录原来源，实际新增的重复订单行可附第二个来源。虚拟表记录首次看到的窗口，避免将回收的行位置算作新来源。

稳定观测一直没有新订单号时返回 `no_new_orders`。加载未稳定、虚拟窗口无法衔接或原文档已变时返回 `unconfirmed`。`endSelector` 指向唯一可见的结束提示，出现时不发下一次输入。两种逐批模式沿用 5 批默认值、10 批上限和约 40 KB 输出上限，每次观察最多扫描 500 条渲染行。

隔离 Electron Guest 回归使用 `pnpm run qa:browser-panel --order-pages` 和 `pnpm run qa:browser-panel --order-batches`，核对点击和滚动次数以及返回的来源坐标。

批次步骤可以用 `target` 按角色和确切名称在 DOM 中查找元素。用 `within` 按祖先角色、名称、CSS 选择器或文本缩小范围。匹配多个元素时报告歧义。语义定位默认等待目标可见，点击、输入、选择和按键还会等到目标启用。现有 `ref` 步骤可传 `waitFor` 进行同样的等待。跨域 iframe 使用原生 AX 控件编号，`waitFor`、结果基线和 `expect` 都在该编号绑定的框内文档观察。子框换页后，旧文档的未确认结果会停止整个批次。

`waitFor` 和 `expect` 支持可见 CSS 匹配、文本出现、文本消失和 URL 包含指定内容。与选择器一起使用时，文本条件在匹配元素内检查。提交步骤用 `expect` 表达本次提交的结果。条件在动作前已成立时拒绝执行。动作可能已经送出且无法确认结果时，返回 `status: "unconfirmed"` 和 `stoppedAt`，省略最终快照。即使 `stopOnError` 为 `false`，后续步骤也不会执行。先在页面上确认结果，再决定是否重试。

每个已尝试步骤通过 `results[].diagnostic` 返回目标类型、可用的元素编号、输入状态、耗时和阶段列表。阶段包括来源与文档预检、等待及语义定位、结果基线、文档复检、动作、DOM 点击探测和结果验证。实际经过的阶段才会出现，动作阶段的耗时包含嵌套的探测。`not_dispatched` 表示在发送前已失败，`unknown` 表示输入可能已送出，`dispatched` 表示输入调用已完成，`not_applicable` 用于等待和视口设置。`confirmed` 表示工具观察到了调用方指定的结果条件。工具错误保留结构化诊断，模型同时能看到每步的简短摘要。

浏览器工具栏的「操作时间线」显示当前标签最近 20 个批次，包含进行中的步骤。失败行直接显示失败阶段和已知原因，展开后可核对定位类型或编号、等待条件类型、输入状态、验证范围与各阶段耗时。未确认批次显示跳过的步骤数。历史仅存于当前 Guest 的内存，导航复用该 Guest 时保留。面板浮在宿主 UI 中，开关面板保持页面尺寸和 WebContents 不变。

主进程从批次执行路径投影元数据，IPC 通知只发送 Guest 归属和批次状态。工具面板读取批次前校验发送方、标签所属会话和 Guest 宿主。时间线展示条件的类型、时限和诊断错误码，不投影输入值、定位文本、选择器、网址与页面错误原文。复跑面板行为使用 `pnpm run qa:browser-panel --batch-timeline`。

从仓库根目录先运行 `pnpm run build`，再运行 `pnpm run qa:browser-panel --batch-benchmark --iterations=10`。基准用一个隔离的 Electron Guest 检查遮挡、换页后使用旧编号和异步提交未确认，结果写入 `.qa/browser-batch-benchmark/results.json`。

```json
{
  "steps": [{
    "action": "click",
    "target": { "role": "button", "name": "查看详情", "within": { "role": "row", "textIncludes": "订单 A-2002" } },
    "waitFor": { "timeoutMs": 3000 },
    "expect": { "selector": "[role=dialog]", "textIncludes": "订单 A-2002", "timeoutMs": 5000 }
  }]
}
```

**默认不开放**的工具：任意 `eval`/CDP（仅高级开关后的 `browser_evaluate`）、读取本地任意路径、把 guest Cookie 明文导出到模型上下文。

### 6.2 Snapshot 格式（L1）

设计目标：给模型足够结构以下一步动作，同时控制体积。

```json
{
  "tabId": "tab_…",
  "url": "https://example.com/path",
  "title": "…",
  "truncated": false,
  "refs": {
    "e12": { "role": "button", "name": "保存", "value?": "", "states?": ["enabled"] }
  },
  "tree": [
    { "ref": "e1", "role": "navigation", "name": "主导航", "children": ["e2", "e3"] }
  ],
  "warnings": ["iframe:cross-origin omitted"]
}
```

约定：

- 同一文档中仍然存在的元素保留 `ref`。元素被移除或主文档因导航、后退或刷新而替换后，旧引用失效。工具会提示重新采集快照。
- 页面地址、文档和采集条件一致时，动作结果可以返回增量。切换快照模式、筛选条件或输出预算后，下一次动作返回完整的精简快照作为基线。
- 默认 DOM 快照只遍历同源 iframe。用 `browser_snapshot({ mode: 'ax' })` 读取 Chromium 原生无障碍树以及已授权的跨域 iframe。iframe 编号用于 `browser_snapshot({ mode: 'ax', frameRef })`，框内控件编号用于 `browser_click`、`browser_type`、`browser_select` 和 `browser_press`。框内自定义下拉可以先打开，再通过 AX 快照点击具体选项编号。
- 跨域 iframe 需要在「设置 → 浏览器 → 智能体控制与站点策略」为框的实际来源单独允许读取和操作。来源包含协议、主机和端口。未获读取授权时，原生树只显示该框的来源和授权状态。截图也要求内嵌框可读取，对已聚焦的 iframe 发送键盘输入时会检查该框权限。
- iframe 文档重新加载或导航后，需要重新获取框内编号。原生点击使用真实指针输入，在内层控件和外层 iframe 边界依次检查命中位置。
- 框内写入用隔离世界解析 Chromium 后端节点，在操作前复核已提交的 loader、安全来源和读写授权。`browser_type` 的 `submit: true` 和可识别的框内表单提交键要求在带 `expect` 的批次中执行。批次内触发一次提交，然后只观察结果。复跑含权限撤销、按键、旧编号和异步确认的 Guest 用例可用 `pnpm run qa:browser-panel --accessibility-only`。
- 隐藏节点的大规模文本会被省略。密码字段的明文值不进入快照。
- 超长页面截断并声明 `truncated` / `omittedCount`，由模型缩小范围或滚动后再采。

### 6.3 执行与并发

- 同一 `tabId` 上的操作**串行队列**；禁止并行 click 导致竞态。
- 导航中的 act 自动等待可配置的安静窗口或明确 `browser_wait`。
- 用户接管时队列挂起；工具返回 `status: "paused_by_user"`。
- 标签关闭则进行中的工具失败并清理队列。

## 7. UI 与工作台

### 7.1 壳（L0）应有能力

- **多标签**：新建、关闭、切换、标题/favicon（可后期）、固定（可选）。
- **导航条**：后退、前进、刷新、地址栏（沿用 `normalizeBrowserTarget`）、加载指示、错误条。
- **溢出菜单**：历史、下载、站点权限、清除本站数据、在系统浏览器打开、复制 URL。
- **与对话协同**：Markdown 链接、来源按钮、工具结果中的 URL → `openToolWindow({ kind: 'browser', url })`；Agent 打开的标签在工作台高亮「由 Pi 打开」。
- **接管控件**：Agent 操作中显示状态条（当前工具、目标 ref/url）；一键暂停。

### 7.2 工具面板与会话

工具面板、快捷键和会话链接都可打开浏览器标签。浏览器与终端、插件共用工具面板标签栏。点击主窗口右下角的按钮可展开面板。收起后可以继续使用对话及文件标签，再打开会恢复当前会话的工具标签。切换会话时，各自的工具标签组独立，切回后可继续使用已运行的页面。Studio SQLite 保存打开的标签、活动标签和页面地址。退出确认默认保留标签，应用重启后先恢复标签栏，打开某个标签时才加载其内容。

`browser_open` 在后台为当前对话创建或复用 AI 标签。每个 AI 访客有独立的 `WebContentsView` 和非零视口，工具面板只显示其入口。`browser_tabs(action="focus")` 选择后续工具的目标，手动标签的活动项保留。共享工作区布局依然按对话校验 AI 标签归属。执行期间为目标访客暂时关闭后台节流，并在最后一个重叠调用结束后恢复。

首次点击「AI 浏览器」标签会打开独立查看窗口。窗口顶部的「移回浮动工作区」将原 `WebContentsView` 挂入该工具组的面板，面板中的「弹出为独立窗口」可将它移出。「返回工具标签」显示此前选中的手动标签，点机器人标签可按本次运行中选定的位置继续查看。工作区本身弹出时，它的独立工具窗口也能承载 AI 页面。

主进程分开记录手动活动标签、工具组正在展示的 AI 标签和会话的 AI 操作目标。移回时同步面板的位置与尺寸，弹出时用 `showInactive()` 显示查看窗口。整个切换只更换原生视图的父容器。网页的 DOM、未提交表单、编号和正在等待结果的动作队列都继续使用原 Guest。收起面板或关闭查看窗口后，工具仍可在后台执行。可用 `pnpm run qa:browser-panel --background-stage` 复跑原生窗口、表单、焦点和批次回归。

### 7.3 渲染技术路径

| 阶段 | 方案 | 说明 |
| --- | --- | --- |
| 近 | 增强 `<webview>` | 改动面小，延续现有 attach 策略；多标签可用多个 webview 或隐藏切换。 |
| 中 | `WebContentsView`（或等价主进程视图）嵌入 | 更利于主进程统一截图、下载、CDP 与布局；壳仍在 React，视图由 main 摆放。 |
| 远 | 可选外部 Chrome attach | 仅 L4；默认关闭，文档单独警告供应链与隐私风险。 |

无论哪条路径，**IPC 与工具契约保持不变**，避免 UI 换实现时改 Agent 协议。

## 8. 安全基线（实现时不得削弱）

1. Guest：无 nodeIntegration、无 preload、contextIsolation、sandbox；仅允许 Studio partition 附着（现有 `will-attach-webview` 逻辑保留并扩展到多标签 id）。
2. 导航与请求：主框与子资源策略由 `services/browser/` 统一处理；新能力不得用 `will-navigate` 单独当唯一闸门（`loadURL` 会绕过）。
3. 弹窗：默认在应用内处理或拒绝；不得静默 `shell.openExternal` 一串未知 URL。
4. 下载：默认路径在 Studio 用户数据或用户选定目录；可执行文件扩展名额外确认；路径不进入不可信日志。
5. 截图与快照：可能含隐私；进入会话投影时遵循附件与保留策略；默认不上传第三方。
6. 凭据：站点登录态留在 partition；Studio 账户凭据仍 `safeStorage`，禁止写入 guest 或扩展数据。
7. 扩展：不得提供可执行浏览器脚本贡献点；声明式 UI 只能发「打开 URL / 聚焦标签」类意图，由主进程执行。

## 9. 数据与审计

| 数据 | 存储 | 说明 |
| --- | --- | --- |
| 标签运行态 | 主进程内存 | tabId、webContents、队列、接管标志 |
| 最近标签 / 历史 | SQLite 或 `~/.pi-studio` 下托管文件 | 可关；不含密码字段 |
| 站点权限 | SQLite（permissions 域或 browser 专用表） | 与 scope 模型一致 |
| 下载元数据 | SQLite + 磁盘文件 | 保留校验和与来源 URL |
| 工具审计 | 会话事件 / request-trace 可观测 | 记录 action_class、origin、结果码；不记录密码与完整 Cookie |

Durable 会话记录工具调用与结果投影；浏览器服务状态不是第二套对话真相源。

## 10. 分阶段交付

### Phase 1 — 工具面板浏览器（L0）

- 多标签、下载列表（至少捕获与打开目录）、简易历史、设置里的「清除浏览器数据」。
- 工具面板与 `openToolWindow` API 稳定；链接打开行为统一。
- 测试：地址规范化、session 拒绝非法 scheme、多标签切换不串 session 配置。

### Phase 2 — Agent 只读（L1）

- `browser_tabs` / `open` / `navigate` / `snapshot` / `screenshot`。
- 能力模块注册 + permissions 接线；会话 UI 展示浏览器步骤。
- 默认仅 read；navigate 对新 origin ask。

**状态（已实现）**：主进程 `services/browser` 提供标签注册表、命令桥（`pi:browser-command`）、DOM-lite snapshot 与视口截图；`capabilities/browser` 注册五件工具；`browser_tabs` / `browser_snapshot` / `browser_screenshot` 列入 SAFE_TOOLS；默认 Agent 工具列表迁移至 version 4 自动加入浏览器工具；渲染进程 guest 在 `dom-ready` 后上报 `webContentsId` 并完成 open 命令 ack；会话活动摘要识别 `browser_*`。

### Phase 3 — 受控操作与站点权限（L2–L3 核心）

- click/type/scroll/wait/select；串行队列与人工接管。
- 站点 × 动作权限 UI；localhost 友好默认。
- dialog/download 最小闭环。

**状态（已实现）**：`browser_click` / `type` / `scroll` / `wait` / `select` / `dialog` / `download`；snapshot 写入 `data-pi-ref` 供动作定位；每标签串行队列 + 全局/标签接管暂停；`studio.browser.sitePolicies` 第二道站点策略（localhost 默认放行 read/act/wait/navigate）；浏览器工具栏「接管」与「允许当前站点操作」；默认工具列表 version 5；`browser_wait` / `browser_download` 进入 SAFE_TOOLS，写操作仍走 ask。

### Phase 4 — 增强与 L4 可选

- 页面内标注（给人看 Agent 目标）、更强 a11y、iframe 策略细化。
- 可选 CDP / evaluate（默认关）。
- 评估 WebContentsView 迁移；文档化外部 Chrome attach 风险（若做）。

**状态（已实现）**：

- snapshot 写入 `data-pi-ref`；支持 `mode: dom_lite | a11y`；同域 iframe 可遍历，跨域记入 `warnings`。
- 点击/输入/选择等动作前自动高亮目标；`browser_highlight` 可显式标注或清除（设置可关批注）。
- **设置 → 浏览器**：总开关、链接打开位置、完整网址、清除数据、下载目录、历史访问、网站权限表、开发者模式。
- `studio.browser.preferences`（兼容旧 `evaluateEnabled`）：evaluate / cdp / externalChrome 默认 `false`；Agent 控制默认开。
- `browser_evaluate` 需全局 evaluate + 站点 `evaluate=allow`；`browser_cdp` 需全局 cdp + 站点 `cdp=allow`；`browser_external` 需 cdp + externalChrome，经本机调试端口发现/连接。
- 关于页保留清除数据入口并链到浏览器设置；不进入默认工具白名单自动开通 L4 工具。
- 下文 §14 记录 WebContentsView 结论与外接风险（外接已实现但默认关）。

每阶段结束须满足：相关 `pnpm test` 域用例、安全回归、文档与 `docs/README.md` 索引仍准确。

## 11. 验收标准（跨阶段）

1. 用户能在主窗口的悬浮工具面板中用多标签浏览 localhost 与文档站。
2. Agent 在授权下能打开页面、基于 snapshot 指认控件并完成简单表单流程；用户能看见并一键接管。
3. 未授权站点不能被工具静默连续操作；权限决定可复盘。
4. Guest 无法获得 Node 或应用 preload；非法 webview 附着仍被拒绝。
5. 渲染进程日志与 IPC 载荷无可敏感明文凭据；工具结果体积受控。
6. 与 Durable、permissions、会话展示规则无第二套冲突语义。

## 12. 开放问题

- 工作区级 partition 是否默认开启，还是仅企业/多项目用户需要。
- snapshot：默认 `dom_lite`，可选 `a11y`；同域 iframe 默认纳入、跨域省略并警告（已定）。
- 「由 Agent 打开的标签」是否自动随会话归档关闭，以免登录态残留。
- 下载的默认目录：Studio 托管目录 vs 系统下载文件夹。
- WebContentsView：见 §14；当前继续 webview 多实例，IPC/工具契约已与视图实现解耦。

决策应写回本文对应小节，避免只存在于聊天记录。

## 13. 维护入口（当前代码）

| 路径 | 说明 |
| --- | --- |
| `web/src/features/browser/BrowserPanel.tsx` | 单页浏览器（历史、下载、清除数据），由会话工具面板统一管理标签 |
| `web/src/features/browser/BrowserSettings.tsx` | 设置 → 浏览器（偏好、权限、L4） |
| `web/src/features/browser/browser-tab.ts` | 单个浏览器页的导航状态 |
| `web/src/features/browser/browser-target.ts` | 地址规范化 |
| `electron/main/services/tool-window.cjs` | 按会话创建和恢复浏览器标签 |
| `web/src/shared/shortcuts.ts` | `openBrowser` / `Mod+Shift+B` |
| `electron/main/services/browser/` | partition、下载、标签、snapshot、动作、策略、高级设置 |
| `electron/main/capabilities/browser/` | Agent 浏览器工具 |
| `electron/main/ipc/browser.cjs` | 浏览器 IPC |
| `electron/main/services/local-html.cjs` | 本地 HTML 白名单 |
| `electron/main/window.cjs` | `will-attach-webview` |
| `electron/main/index.cjs` | webview 创建后的弹窗与导航策略；初始化 Browser Service |

### 落地状态摘要

| 阶段 | 状态 |
| --- | --- |
| Phase 1 壳 | 已实现 |
| Phase 2 只读 | 已实现 |
| Phase 3 操作与站点策略 | 已实现 |
| Phase 4 标注 / a11y·iframe / 设置页 / 可选 evaluate·CDP·外接 Chrome | 已实现（L4 默认关） |

相关代码：`electron/main/services/browser/`、`electron/main/capabilities/browser/`、`web/src/features/browser/BrowserPanel.tsx`、`tests/electron/browser-*.test.cjs`。

本文生效后，浏览器相关的架构变更应先更新本文与索引，再改代码中的公共契约。

## 14. Phase 4 决策备忘

### 14.1 页面标注

- Agent 在 click/type/select/scroll-to-ref/wait-ref 前**尽力**高亮 `data-pi-ref` 目标（蓝框 + 角标）。
- `browser_highlight` 供显式标注或 `clear`；属 `read` 类站点策略。
- 标注样式注入 guest 文档，不经过扩展 HTML/CSS 通道。

### 14.2 Snapshot 模式与 iframe

| 项 | 约定 |
| --- | --- |
| 默认 mode | `dom_lite`：可交互与标题类节点 |
| `a11y` | 更强调 role/name、tabIndex、常见 ARIA 状态 |
| 同域 iframe | 默认递归采集，frame 路径记在 ref 元数据 |
| 跨域 iframe | 不读内部 DOM；`warnings` 含 `iframe:cross-origin omitted` |
| 定位 | 快照时写入 `data-pi-ref`；导航或大改 DOM 后需重新 snapshot |

### 14.3 L4：evaluate / CDP / 外接 Chrome（默认关）

存储键：`studio.browser.preferences`（`evaluateEnabled` 仍双写旧键以兼容）。

| 能力 | 全局开关 | 站点策略 | 工具 |
| --- | --- | --- | --- |
| 脚本求值 | `evaluateEnabled` | `evaluate=allow` | `browser_evaluate` |
| 完整 CDP（guest） | `cdpEnabled` | `cdp=allow` | `browser_cdp` |
| 外接 Chrome | `externalChromeEnabled` 且必须 `cdpEnabled` | 调试端口信任 | `browser_external` |

1. UI：**设置 → 浏览器 → 开发者模式**（风险升高提示）；关于页仅快捷入口。
2. localhost **不**自动放行 evaluate/cdp。
3. 工具权限仍可再挡一层；**不**写入默认 Agent 工具白名单自动开通。
4. 结果截断；不导出 Cookie / 密码框明文；部分高危 CDP 方法（如 Browser.*、创建 Target）直接拒绝。
5. 外接：仅 `http://127.0.0.1:9222` 类调试端点；`/json/list` 发现 page 目标；WebSocket CDP；**不**并入 `persist:pi-browser`，**不**替代内嵌默认会话。

### 14.4 WebContentsView 迁移评估

| 维度 | 继续 `<webview>`（当前） | 迁到 `WebContentsView` |
| --- | --- | --- |
| 改动面 | 小；壳在 React 内 | 主进程布局与 resize、与 React 面板同步成本高 |
| 截图 / 下载 / 动作 | 已通过 webContentsId 在主进程完成 | 略更直接，收益有限 |
| 多标签 | 多 webview 实例已可用 | 多 View 叠放需自管 z-index 与焦点 |
| CDP | webview 的 webContents 亦可 debugger | View 同等能力 |
| 风险 | webview 长期标记复杂 | 大改 UI 合成，回归面大 |

**结论（Phase 4）**：保持 webview；工具与 IPC 契约不绑定视图类型。若 Electron 弃用 webview 或出现无法在 guest 完成的主进程布局需求，再立项迁移，并保持 `tabId` / 工具参数不变。

### 14.5 外部 Chrome attach（已实现，非默认）

| 风险 | 说明 |
| --- | --- |
| 隐私 | 可触及该调试实例中的 Cookie、已登录会话与扩展状态 |
| 供应链 | 依赖本机 Chrome 版本与调试端口，行为不一致 |
| 安全 | 远程调试端口若暴露等于把浏览器控制面打开 |
| 产品边界 | 与「工程工作台独立配置文件」定位并列，不得替换默认会话 |

约定：默认关；设置页双重警告；禁止静默 attach；断开可一键清理会话；**不得**替代内嵌 `persist:pi-browser`。
