<div align="center">

<img src="./website/assets/pi-mark.svg" width="56" height="56" alt="Pi Studio" />

# Pi Studio

**基于 Pi Durable 的下一代本地优先 AI Agent 与多智能体研发桌面工作台（Windows & macOS）**

把多工作树代码协作、**异构多智能体团队工作台**（AI 成员 / 模板库 / 项目群聊 / 协作看板 / 审阅台与三栏合并）、**本地离线与云端语音听写**、**桌面通知中心**、沙箱插件生态、全局任务看板、PARA 本地知识库、定时执行日程、远程 SSH 主机与端到端加密移动控制融进同一个桌面窗口。

[下载 Windows / macOS 版](https://github.com/huangrx6/pi-studio/releases/latest) · [产品官网](https://huangrx6.github.io/pi-studio/) · [在线手册](https://huangrx6.github.io/pi-studio/guide.html) · [版本记录](./docs/releases/README.md) · [反馈问题](https://github.com/huangrx6/pi-studio/issues)

</div>

<br />

![Pi Studio 主工作台：左侧按 main 与 feat/tag-search 工作树组织对话，中间预览 README，右侧展开文件树](./website/assets/screens/workbench-dark.png)

> *左侧按 Git 工作树（`main` / `feat/tag-search`）自动归组对话；主画布支持对话、源码、Markdown 预览与差异核对多标签切换；右侧常驻文件树与 Git 视图，状态栏实时呈现响应速率与运行服务。*

---

## 核心能力与界面一览

### 1. 对话工作台、执行轨迹与昼夜双色系统

- **透明可控的执行过程**：随时展开「执行过程」核对工具调用与文件变更，运行中支持补充要求或使用 `⌘ Enter` 将后续指令排队。
- **长对话悬浮大纲**：右侧固定槽位胶囊导航与首尾聚合浮层，超长会话一键精准回跳。
- **独立子智能体委派**：使用 `/goal <目标>` 分轮推进长任务，或将审查/测试委派给拥有独立 Durable 上下文、专属模型与工具白名单的子智能体。
- **昼夜统一设计体系**：全局中性色阶与语义柔和徽章在浅色与深色模式下保持高对比度与一致层次。

| 深色模式（Obsidian） | 浅色模式（Ceramic） |
| :---: | :---: |
| ![深色模式对话与代码实现](./website/assets/screens/conversation-dark.png) | ![浅色模式对话与代码实现](./website/assets/screens/conversation-light.png) |

---

### 2. 多智能体团队协作与研发工作台（Team Workbench）

在一座统一桌面工作台里编排 **Pi Studio 内置引擎** 与 **Claude Code、Codex CLI、OpenCode、Gemini CLI、Antigravity CLI、Qwen Code、Kimi CLI、CodeBuddy、Cursor Agent、Kiro CLI、Copilot CLI、Factory Droid、Pi CLI** 等 15+ 官方 Coding Agent CLI：

- **AI 成员与独立模板库**：可收藏式 3D 角色卡片与独立悬浮详情抽屉，为每位成员独立配置官方引擎、模型、思考强度、隔离方式、本机/远程 SSH 执行主机以及按需注入隔离 Worktree 的 Skills 与 MCP；支持一键从模板创建成员或将常用配置保存进 SQLite 模板库。
- **项目群聊频道**：与主对话一致的沉浸体验，支持 `@` 成员选择面板、`/` 快捷命令（`/plan` 只读拆解 DAG 依赖图、`/task` 建卡派发）、实时流式输出与折叠「思考过程 / 工具调用轨迹」、按频道自动复用外部 CLI Session，以及带轮次上限的受控成员互聊与任务实时进度条。
- **群聊页签与 CLI 终端墙**：同时打开多个项目群聊，从页签查看运行、未读和等待确认状态。切换到「CLI 终端墙」后，可在独立 Git Worktree 或共享项目目录中运行外部 CLI，集中查看输出、处理确认、批量启动或休眠，并向选中的成员广播指令。
- **协作看板、DAG 拓扑与 Fan-Out 方案竞速**：按隔离 Git Worktree 并行派发多个异构成员，支持看板 / DAG 依赖图 / Best-of-N 多引擎竞速对比、独立并发配额与预算熔断。
- **沉浸式审阅台、主 Agent 自动审查与三栏冲突合并**：行级代码批注、Worktree 隔离终端、一键/自动主 Agent 代码审查返工闭环、精准按文件 Squash 合并，遇冲突自动弹出 **JetBrains IDEA 风格三栏可视化合并器**（左：当前分支、中：实时合并结果与手工编辑、右：任务分支，逐块 `»` / `«` / 双向保留）。

| AI 成员与 15+ 官方 CLI 引擎 | 协作看板、DAG 拓扑与方案竞速 |
| :---: | :---: |
| ![AI 成员管理与官方 CLI 生态](./website/assets/screens/team-members-dark.png) | ![多智能体协作看板](./website/assets/screens/team-board-dark.png) |

![沉浸式审阅台：行级代码批注、AI 自动审查与分体交付](./website/assets/screens/team-review-dark.png)

---

### 3. 官方插件生态：任务看板、知识库与 Excalidraw 白板

Pi Studio 通过声明式协议与受控沙箱视图（`pi-ext://` + `iframe sandbox` + JSON `postMessage` 桥）加载独立交互应用，并直接向 AI 暴露读写工具与技能。

![Pi Studio 官方插件目录](./website/assets/screens/plugins-dark.png)

- **任务看板（`studio.task-board`）**：顶部 4 列 KPI 状态概览、**看板 / 列表 / 归档**三视图切换、优先级信号标识、排期进度与逾期提醒、侧滑任务详情与进展时间线，并支持一键呼出临时对话整理今日日报与本周周报。
- **PARA 知识库（`studio.notes-library`）**：直连本地笔记目录，提供首页仪表盘、三栏阅读与分屏编辑、KaTeX 数学公式、Mermaid 图表、Callout 提示框、双向链接、滚动联动本页大纲及一键带入 AI 对话。
- **Excalidraw 画布（`studio.excalidraw`）**：在聊天旁实时生成架构图、流程图与拓扑图，并支持手工二次编辑与导出。

| 全局任务看板（看板 / 列表 / 归档 + KPI 概览） | 三栏 PARA 知识库（阅读 / 源码 / 分屏 + 本页大纲） |
| :---: | :---: |
| ![全局任务看板暗色界面](./website/assets/screens/task-board-dark.png) | ![三栏知识库浅色界面](./website/assets/screens/notes-library-light.png) |

---

### 4. 定时计划、远程主机与端到端加密远控

- **执行日程与定时计划**：内置周视图 / 日视图可视化排程，为每个定时任务独立绑定工作区、固定模型与无人值守权限白名单，支持唤醒补跑与运行报告归档。
- **远程主机管理**：统一纳管多台 SSH 服务器，支持环境与 CLI 自动探针、跳板机、远程文件、端口映射与快捷终端。
- **原生移动 App & PWA 远程控制**：提供 React Native + Expo 原生 iOS/Android 移动 App（`remote/app/`，支持 GitHub Actions 自动打包无签名 iOS `.ipa` 供 SideStore / AltStore 侧载）与独立移动端 PWA（`remote/web/`），搭配 Go 单二进制盲转发中继 `pi-relay` 与独立「设置 → 手机端」配对审计台，全链路端到端加密远程审批与查看桌面任务。

| 定时计划与执行日程 | 远程 SSH 主机与环境探针 |
| :---: | :---: |
| ![执行日程周视图界面](./website/assets/screens/plans-light.png) | ![远程主机管理暗色界面](./website/assets/screens/remote-hosts-dark.png) |

---

### 5. 多协议模型、Harness 装配与用量分析

| 能力 | 说明 | 界面预览 |
| --- | --- | --- |
| **多协议模型接入与单价** | 原生支持 OpenAI Completions / Responses、Anthropic Messages、Google Generative AI；支持每百万 Token 自定义单价、多币种切换与输入框实时切模型 / 思考强度。 | [查看模型配置截图](./website/assets/screens/models-light.png) |
| **Harness 提示词与运行** | 按场景维护系统指令、技能说明、工具策略与上下文压缩方案；自动读取项目根目录 `AGENTS.md` 团队规范。 | [查看 Harness 截图](./website/assets/screens/harness-light.png) |
| **Token 用量与调用记录** | 按项目、日期与模型统计输入/输出/缓存命中率，配合年度活动热力图与逐次请求 Trace 追踪。 | [查看用量分析截图](./website/assets/screens/usage-light.png) |
| **悬浮桌面工具箱与浮动工作区** | 同一窗口内随时呼出 PTY 终端（支持主题导入与 OSC 52）、内嵌浏览器、插件视图与运行服务监控；支持自定义入口位置、尺寸预设与退出保活策略。 | [查看欢迎页截图](./website/assets/screens/home-light.png) |
| **双轨语音听写与桌面通知** | 内置 `sherpa-onnx` 离线模型（SenseVoice / Whisper / Parakeet + Silero VAD）与云端转写双轨听写、工作区词表与 AI 文本整理；支持后台任务、权限审批、团队决策与终端响铃系统通知。 | [查看在线手册](https://huangrx6.github.io/pi-studio/workbench.html) |

---

## 快速上手

1. **安装应用**
   在 [Releases 最新版本](https://github.com/huangrx6/pi-studio/releases/latest) 中下载对应平台安装包：
   - Windows x64：运行 `Windows-x64-Setup.exe`
   - Apple 芯片 Mac：打开 `arm64.dmg` 并将 Pi Studio 拖入「应用程序」
   - Intel Mac 可下载 [v0.0.17](https://github.com/huangrx6/pi-studio/releases/tag/v0.0.17)
   - *说明：macOS 安装包使用项目自签名证书，尚未经过 Apple 公证；首次打开若提示无法验证开发者，确认来源后可在「系统设置 → 隐私与安全性」点击「仍要打开」（[Apple 官方说明](https://support.apple.com/zh-cn/102445)）。*
2. **接入模型**
   打开「设置 → 模型配置」，添加模型服务商地址与 API Key，启用至少一个模型。
3. **打开工作区并开始协作**
   点击「新对话」，选择本地项目文件夹（或远程主机目录）与权限模式，即可用自然语言提问，并用 `@` 引用具体文件、`/` 调用内置命令与技能。

---

## 数据安全、权限与扩展边界

- **本地优先存储**：Pi Studio 通过 SQLite 与 `~/.pi-studio/` 下的托管目录保存会话投影、设置与资源信任（开发模式默认隔离到 `~/.pi-studio-dev/`），不读取或修改旧版 `~/.pi` 目录。项目级资源显式存放于 `.pi-studio/`。
- **凭据保护**：模型 API Key、远程主机凭据与密钥库均保留在 Electron 主进程，由操作系统 `safeStorage` 加密保护，不落明文日志、不发送给渲染进程或扩展。
- **权限作用域**：全局、用户、工作区、项目与会话权限具有清晰优先级；工具、技能、MCP、Harness、子智能体与扩展变更在下一个安全请求边界热加载。
- **扩展执行边界**：扩展以明确受信任的 Node.js 代码在 Electron 主进程执行（完整性摘要与静态检查不属于操作系统级沙箱），独立交互界面通过 `pi-ext://` 与 `iframe sandbox` 隔离渲染。

进一步阅读：[资源作用域与生效规则](./docs/guides/resources.md) · [技能管理](./docs/guides/skill-hub.md) · [示例扩展](./examples/extensions/agent-starter) · [扩展开发指南](./docs/extensions/README.md) · [扩展分发](./docs/extensions/distribution.md)

---

## 从源码运行与验证

需准备 Node.js 22.19.0+ 以及 [package.json](./package.json) 指定的 pnpm 版本：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

提交改动前请执行完整校验：

```sh
pnpm run extension:schema
pnpm test
pnpm run build
git diff --check
```

涉及官方官网改动时请额外运行：

```sh
pnpm run qa:website
```

---

## 仓库目录

| 目录 | 说明 |
| --- | --- |
| `electron/main/` | Electron 主进程后端：`core/` 基础能力、`runtime/` Durable 运行时、`domains/` 垂直业务域与 IPC |
| `electron/preload/` | 主窗口与菜单栏窗口的隔离桥接层 |
| `web/` | 桌面前端：React 主工作台（`shell/`、`features/`、`shared/`、`styles/`）与独立菜单栏页（`menubar/`） |
| `remote/` | 远程控制子系统：端到端加密协议（`protocol/`）、Go 盲转发中继（`relay/`）、Expo 原生 iOS/Android 移动 App（`app/`）与移动端 PWA（`web/`） |
| `assets/official-plugins/` | 随应用分发的官方插件包（任务看板、知识库、Excalidraw）与注册表 `registry.json` |
| `website/` | 产品官网（3D 空间交互主页）与在线使用手册（GitHub Pages 直接发布） |
| `docs/` | 按架构、开发指南、扩展、维护与发布分类的 Markdown 文档（入口见 [docs/README.md](./docs/README.md)） |
| `sdk/` | 扩展与技能开发 CLI、JSON Schema 与 TypeScript 公共声明 |
| `scripts/` | 开发、构建、图标、PTY、发布与桌面/官网 QA 脚本 |
| `tests/` | 按主进程、前端与集成边界组织的自动化测试 |

详细目录规范见 [仓库结构](./docs/architecture/repository-layout.md) 与 [能力模块说明](./docs/architecture/capabilities.md)。本项目采用 [MIT 许可证](./LICENSE)，第三方开源组件许可见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
