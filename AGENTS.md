# Weave 仓库开发约定

## 产品与数据边界

- Weave 是基于 Pi Durable 的独立 Electron 应用。不得读取或修改旧版 `~/.pi` 目录、Pi CLI 设置及其中的 `settings.json`、`auth.json`、`models.json`。
- Weave 通过 SQLite 和 `~/.weave` 下的托管目录保存自身数据（开发模式 `PI_STUDIO_DEV=1` 或未打包 Electron 默认隔离到 `~/.weave-dev`）；该数据根目录与 Electron 的 `userData` 分离。项目资源显式放在 `.weave/`（开发模式 `.weave-dev/`），远程主机运行目录使用 `$HOME/.weave`（开发模式 `$HOME/.weave-dev`），统一由 `electron/main/core/studio-paths.cjs` 提供。测试和交互检查可使用 `PI_STUDIO_USER_DATA` 指定隔离目录。
- 扩展以明确受信任的 Node.js 代码在 Electron 主进程执行。完整性摘要和静态命令检查不属于操作系统级沙箱，不得据此描述隔离能力。

## 目录归属

- `electron/main/index.cjs`：应用生命周期与主进程模块组装。桌面后端在本地 Electron 中运行。
- `electron/main/core/`：应用状态、SQLite、路径与共享基础能力。
- `electron/main/runtime/`：Pi Durable 组合、显式内置能力注册表与会话运行时核心代码。
- `electron/main/domains/`：按业务领域垂直内聚的主进程能力包（`appearance`、`browser`、`coding`、`conversation`、`desktop-control`、`extensions`、`git`、`harness`、`logs`、`mcp`、`models`、`network`、`permissions`、`plans`、`plugins`、`remote-control`、`remote-hosts`、`runtime-services`、`secrets`、`skills`、`storage`、`subagents`、`team`、`temporary-chat`、`terminal`、`tools`、`updates`、`usage`、`workspace`）；每个领域将自身的内置能力（`manifest.cjs` / `extension.cjs` / `index.cjs`）、服务实现与 `ipc.cjs` 收口在同一目录内，前后端保持同名对齐。
- `electron/main/services/`：仅保留跨领域桌面壳层与设置基础服务，聚合为 `window/`、`menu-bar/`、`tool-window/` 三个子目录与 `settings.cjs`。
- `electron/main/ipc/`：仅保留主进程 IPC 汇总入口（`index.cjs`）、通用设置（`settings.cjs`）与系统操作（`system.cjs`）；所有业务领域 IPC 放在对应 `domains/<domain>/ipc*.cjs`。
- `electron/preload/`：主窗口与菜单栏窗口的隔离桥接，不承载后端服务逻辑。
- `web/src/shell/`：应用框架与导航容器，按职责聚合为 `spatial/`、`layout/`、`sidebar/`、`settings/`、`session/`、`hooks/`、`right-panel/`、`styles/`。
- `web/src/features/`：按业务领域垂直组织的功能目录（与 `electron/main/domains/` 对齐，含独立出的 `temporary-chat/`、`mobile/`、`plans/`、`plugins/`、`secrets/`、`shortcuts/`、`team/` 等）；其中 `features/conversation/` 进一步聚合为 `composer/`、`transcript/`、`outline/`、`tasks/`、`diff-and-trace/`、`actions/`、`hooks/`、`styles/`。
- `web/src/shared/`：跨功能复用的基础层，聚合为 `ui/`、`settings/`、`markdown/`、`files/`、`lib/`、`styles/`。
- `web/src/types/`：前端类型、渲染进程契约与 `window.piApi` 声明。
- `web/src/styles/`：全局样式入口、主题、配色与设计变量。
- `web/menubar/`：不经过 Vite 打包的菜单栏前端；HTML 放在根层，脚本与样式分别放入 `scripts/`、`styles/`。
- `website/`：产品官网与在线手册。HTML 页面保留在根层以维持公开 URL，CSS、浏览器脚本、图片分别放入 `styles/`、`scripts/`、`assets/`。
- `remote/`：远程控制独立子系统，包含桌面与移动端共享的加密协议包（`remote/protocol/`）、Go 单二进制盲转发中继（`remote/relay/`）、React Native + Expo 原生 iOS/Android 移动 App（`remote/app/`）以及独立部署的移动端 PWA 备选客户端（`remote/web/`，构建产物输出到 `dist/remote-web/`）。
- `website/guide.html`：使用手册入口，开发与架构说明分别见 `website/plugin-dev.html`、`website/architecture.html`。
- `sdk/cli/`：供扩展与技能作者使用的命令行入口。
- `sdk/extensions/schemas/`、`sdk/extensions/types/`：扩展协议 JSON Schema 与公共 TypeScript 声明。
- `sdk/skills/schemas/`：技能仓库协议 JSON Schema。
- `scripts/dev/`、`scripts/build/`、`scripts/icons/`、`scripts/pty/`、`scripts/release/`、`scripts/upgrades/`：内部开发、生成、打包与维护脚本。
- `scripts/qa/`：桌面和网站交互检查；输出只写入忽略提交的 `.qa/`。
- `tests/electron/`、`tests/web/`、`tests/integration/`：按执行边界组织的自动测试，文件名说明所属能力、功能或服务。
- `examples/extensions/`：扩展作者示例；`extensions/`：随应用分发的官方扩展。
- `assets/`：桌面应用图标与内置资源；精选网站截图放在 `website/assets/screens/`。
- `dist/renderer/`：生成的前端构建产物；`release/`：生成的桌面安装包。两者均忽略提交，不存放维护中的源码。

源码、测试、构建产物和截图应放入各自目录，不新增用途含混的通用文件夹。文档保留当前架构、接口契约和操作流程；过期计划、一次性审查记录与已完成任务清单不作为长期文档维护。

## 文件格式

- `web/src/` 中含 JSX 的组件使用 `.tsx`，hooks、数据与纯函数使用 `.ts`。功能、框架和共享组件的样式放在所属目录的 `styles/`；全局样式放在 `web/src/styles/`。
- Electron 主进程和预加载模块使用 `.cjs`。菜单栏页面放在 `web/menubar/`，桥接放在 `electron/preload/menu-bar.cjs`，原生窗口服务放在 `electron/main/services/menu-bar/`。
- Node 测试和维护脚本使用其运行器支持的模块格式。测试直接导入前端 TypeScript 时，显式保留 `.ts` 后缀。
- Schema 的公开 `$id` 保持稳定；文件目录调整不改变协议身份。修改官方扩展文件后，更新并验证对应完整性清单。

## 实现规则

- Pi Durable 是执行事实的唯一来源。Weave SQLite 只保存自身拥有的投影、设置、资源信任和元数据。
- 内置能力通过显式静态表注册，不在运行时扫描目录；打包后的应用必须具有确定的顺序、依赖校验和可见导入。
- 能力内部实现是私有的。其他领域仅通过该能力的 `index.cjs` 或共享运行时契约依赖它。
- 不为已删除的 Pi Coding Agent 模块或旧 IPC 结构添加兼容层。仅在保护现有 Weave 数据时进行数据迁移，并对迁移进行版本管理。
- 渲染进程契约必须能安全地序列化为 JSON。Durable 句柄、任务对象、存储路径、凭据和原始扩展实现不得跨入渲染进程。
- 扩展 UI 优先使用声明式数据与设计变量；需要独立交互界面的插件通过受控沙箱视图（`pi-ext://` + `iframe sandbox` + JSON `postMessage` 桥）加载自身 `ui/` 静态资源，不直接注入主渲染进程 DOM 或访问主进程特权。
- 凭据保留在主进程并由 `safeStorage` 保护，不得记录日志、投影到扩展数据或明文发送给渲染进程。
- 全局、用户、工作区、项目和会话设置必须具有明确的作用域及优先级；不得从较窄作用域推导较宽作用域。
- 工具、技能、MCP、Harness、子智能体和扩展资源的变化，必须在下一个安全请求边界热加载。
- 样式与主题令牌必须单一来源：`web/src/` 中的颜色字面量与颜色计算仅允许写在 `web/src/styles/palette.css`，字号、字重与圆角统一使用共享设计令牌，所有浮层、菜单与弹窗背景统一使用 `--dialog-surface`；修改 CSS 后必须通过 `node --test tests/web/theme.test.mjs`。
- 桌面端（`weave`）与官方插件市场（`weave-plugins`）分别独立维护、构建与发布，不得跨仓混用产物；涉及插件协议或展示能力改动时，各自完成校验并更新对应 `integrity.json`。
- 禁止未经用户明确指令擅自执行 `git commit`、`git push` 或打发布 tag。触发版本发布时，必须先递增 `package.json` 的 `version`、新增对应 `.github/release-notes/vX.Y.Z.md` 并通过 `node scripts/release/validate-release-notes.mjs vX.Y.Z` 校验，确保 tag 与 `package.json` 版本严格一致。

## 知识库与文档回流

- **知识库根目录**：`/Users/huangrx6/Documents/workspace/notes/01 Projects/01 Weave`（总入口：`00-项目主页.md`）。`weave` 与 `weave-plugins` 共用这一份单一知识库；文档以现行代码和实测结果为准，旧原型与早期规划不得替代当前实现。
- **目录归属**：
  - `01-产品规划与竞品调研/`：产品功能总表（`01-Weave功能清单.xlsx`）与竞品对标。
  - `02-总体架构与技术设计/`：总体架构、功能架构、领域归属表、仓库目录布局与能力依赖边界。
  - `03-UI设计与交互原型/`：交互原型与 UI 对齐计划（需显式标明阶段）。
  - `04-研发知识库与工程手册/`：按 21 个子系统维护的专题目录（总索引见 `00-子系统专题总览与阅读导航.md`，维护规范见 `01-专题维护模板.md`），每个专题按五件套组织：`README.md`、`01-架构设计.md`、`02-架构图.html`、`03-功能清单.md`、`04-实现与验证.md`、`05-开源方案对比图.html`。
  - `05-接口契约与集成对接/`：扩展协议、声明式 UI、分发安装、插件原语、资源作用域与技能来源契约。
  - `06-部署运维与验收测试/`：发版与回滚、Pi Durable 升级、日志治理、网络代理、额度监控与定时计划运维手册。
  - `99-历史归档与备份/`：淘汰方案与历史材料归档，不与现行文档混放。
- **必须回流的情形**：凡改动涉及以下任一内容，在代码验证通过后必须同步回流更新知识库对应文档：
  1. 架构分层、目录/领域归属、能力依赖边界或数据存储路径/SQLite 迁移；
  2. 扩展/插件/技能/MCP/IPC 等协议契约、权限与安全边界；
  3. 子系统核心功能新增、重构、删除，或状态机、热加载、恢复与失败语义变化；
  4. 发版、回滚、依赖升级、日志或运维排查流程调整。
- **回流维护要求**：
  - 按 `04-研发知识库与工程手册/01-专题维护模板.md` 同步更新对应专题文档，记录关键源码入口、变更后的行为边界、最小可复跑验证及对应版本；同步核查所有源码路径、跨专题相对链接与 HTML 架构图的离线可读性。
  - 仅限纯局部样式微调或内部重构且未改变功能、边界与契约的改动可不回流；但阅读或更新过程中若发现知识库存在过时路径、失效链接或与现行实现冲突的描述（如旧目录 `.pi-studio/` 与现行 `.weave/` 不一致），应一并修正或归档至 `参考资料/` / `99-历史归档与备份/`。

## 验证

编辑时先运行最相关的小范围检查，完成后运行完整检查：

```sh
pnpm run extension:schema
pnpm test
pnpm run build
git diff --check
```

涉及扩展改动时，还需运行：

```sh
node sdk/cli/pi-studio-extension.mjs validate examples/extensions/agent-starter --scope user --json
```

涉及产品网站时，还需运行 `pnpm run qa:website`。GitHub Pages 直接发布 `website/`；网站本地资源应完整放在该目录内，源码文档链接指向实际维护的手册或仓库文件。

### 每次验证后的清理与归档

- 桌面和网站交互检查脚本放在 `scripts/qa/`，可复用的回放样本等固定输入放在 `scripts/qa/fixtures/`。只将本次运行的临时输出写入 `.qa/`，优先使用独立子目录。离线回归必须能在没有历史 `.qa/` 产物的环境中运行。
- **每次验证结束后立即清理自己生成的临时文件**，包括截图、录屏、日志、临时脚本、测试项目和隔离数据目录。失败或中断时也要清理。仍需排查的材料只保留必要部分，排查结束后随即清除。
- **有长期价值的材料先归档到知识库，再清理临时副本**。已确认的设计规则、交互原型与对照页放入 `03-UI设计与交互原型/`，可复用的基准数据和必要证据放入对应专题的 `参考资料/`。归档前脱敏，注明版本与验证条件，更新索引并确认链接和离线页面不依赖 `.qa/`。
- 清理范围仅限本次任务生成的文件。禁止整体清空共享目录或删除其他任务的文件、仍在使用的资料和复测必需的输入。保留仓库中的可复跑脚本与测试夹具。检查产物不提交，仅在 README 或精选文档图库确实使用时提交截图。
