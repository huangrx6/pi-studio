# Pi Studio 版本记录与发布规范

## 发布规则

1. **标签与 Release 严格一对一**：每一个推送到远端的 `vX.Y.Z` 标签都必须对应一个构建完整、校验通过的 GitHub Release。若发布工作流在生成正式 Release 前失败，必须先修复问题并清理失败的孤立标签，不得在远端保留无 Release 或缺产物的 `v*` 标签。
2. **版本号与说明先行**：打标签前必须先在 `package.json` 更新 `version`，并在 `.github/release-notes/vX.Y.Z.md` 编写符合规范的发布说明，同时更新本页版本记录表。
3. **发布前本地检查**：打标签前依次通过以下检查：
   ```sh
   node scripts/release/validate-release-notes.mjs --all
   pnpm run extension:schema
   pnpm test
   pnpm run build
   git diff --check
   ```
4. **工作流自动校验与标题提取**：`.github/workflows/release.yml` 会在构建开始前运行 `scripts/release/validate-release-notes.mjs`，校验失败立即中止；发布阶段自动将第一行 `# vX.Y.Z · <简短主题>` 提取为 GitHub Release 标题，并在正文中去除重复的一级标题。
5. **macOS 架构分开打包**：arm64 使用 `macos-26`，x64 使用 `macos-15` 的 Apple Silicon runner，两种镜像各自排队。x64 使用 Xcode 26 工具编译应用图标，通过 Rosetta 运行打包后的启动和终端回归。发布时合并两份架构更新元数据。
6. **复用编译产物**：默认分支 CI 按前端构建输入缓存渲染层，macOS 和 Windows 打包可复用命中的产物。macOS 按目标架构、Swift 工具链和源码缓存签名前的 Computer Use 可执行文件。缓存缺失时重新编译，每次发布都重新打包、执行签名校验和安装包回归。

## 重建当前版本

1. 保留 `package.json` 版本号，更新同一版本的发布说明，将候选提交推送到 `main`。
2. 手动运行 `Release`，选择候选提交所在分支，输入现有 `tag` 并启用 `verify_only`。待普通 CI、两种 macOS 架构的签名与安装包回归、Windows 安装回归及自动更新清单检查通过，再更新 tag。
3. 记录现有 tag 的引用，用 `git push --force-with-lease=refs/tags/<tag>:<旧引用> origin <已验证提交>:refs/tags/<tag>` 更新同名 tag。跟进 tag 触发的 `Release`，确认现有 GitHub Release 的三个安装包和自动更新文件均已更新。
4. 候选构建失败时保留当前正式发布，修复后用同一版本重新验证。若 tag 触发的构建失败，将 tag 恢复到上次验证通过的提交，再修复和重试。

## 发布说明模板

`.github/release-notes/vX.Y.Z.md` 必须严格遵循以下结构（仅保留有内容的分类小节，按固定顺序排列，可搭配 `> [!TIP]` 速览卡片、`###` 分层小节与平台下载矩阵表格提升阅读体验）：

```markdown
# vX.Y.Z · 简短中文主题

> 一句话总结本次发布的核心变化与面向用户的价值。

> [!TIP]
> **版本速览**：`核心特性一` · `核心特性二` · `核心特性三`

## ✨ 新增功能

### 模块分组
- **模块名称**：面向用户清晰说明新增能力。

## 🎨 体验与性能改进

- **模块名称**：说明交互、视觉或性能方面的优化。

## 🐛 问题修复

- **模块名称**：说明已修复的具体问题。

## ⚠️ 变更与升级提示

- **提示主题**：仅在涉及破坏性变更、功能下线或需要手动升级操作时保留本节。

## 📦 下载与平台说明

| 平台 | 架构 | 安装包 |
| --- | --- | --- |
| **macOS** | Apple Silicon (M 系列) | `Pi-Studio-X.Y.Z-arm64.dmg` |
| **macOS** | Intel (x64) | `Pi-Studio-X.Y.Z-x64.dmg` |
| **Windows** | x64 (64 位) | `Pi-Studio-X.Y.Z-Windows-x64-Setup.exe` |

- **安装与更新**：补充平台安装或自动更新提示。
```

---

## 历史版本记录

`v0.0.1` 至 `v0.0.5` 按五个产品阶段整合了早期版本；`v0.0.13` 统一整合了此前探索阶段的 `v0.0.13` – `v0.0.21` 稳定能力及近期全新远程主机、E2EE 手机远控、官方插件与定时计划升级。

| 版本 | 平台支持 | 主要变化 |
| --- | --- | --- |
| [v0.0.18](../../.github/release-notes/v0.0.18.md) | macOS / Windows | 浏览器字段发现、逐页数据提取与操作时间线，桌面操控增量观测，浮动工作区独立窗口，插件安装审查和团队交互改进 |
| [v0.0.17](../../.github/release-notes/v0.0.17.md) | macOS / Windows | 新增团队群聊页签与多成员 CLI 终端墙，支持广播指令、终端休眠和 Worktree 隔离。全局视觉风格联动启动页、应用图标和全站配图。修复跨项目会话流式残影、插件视图重载断连、打包版终端剪贴板权限和临时对话删除报错 |
| [v0.0.16](../../.github/release-notes/v0.0.16.md) | macOS / Windows | 雕塑立体 `π. Pi Studio` 启动动效、外观设置新增 6 套可配置回复加载样式与等待行严格左对齐、悬浮工作区最大化 8px 同心呼吸边、全站 5 大模块（计划/插件/团队/远程控制/远程主机）3D 大配图融合隔离修复 |
| [v0.0.15](../../.github/release-notes/v0.0.15.md) | macOS / Windows | 工作台浏览器重构（`browser_inspect` / `browser_batch` / LCS 增量快照 / `<select>` 修复 / 媒体特性模拟）、插件版本管理与一键检查更新、技能安装状态精准识别、`tool_search` 已加载工具直达提示、官方插件解耦与全量 WebP 瘦身、切工作区零抖动与 `lsof -b` 防阻塞加固、移动端深浅/着色图标 |
| [v0.0.14](../../.github/release-notes/v0.0.14.md) | macOS / Windows | 多智能体团队工作台与外部 CLI 引擎编排、本地离线（sherpa-onnx）/ 云端双轨语音听写、桌面通知中心、浮动工作区设置与最大化铺满修复、独立官方远程插件源与任务看板 v2.1.8 分列独立滚动、Expo 原生移动端与三栏 Git 冲突解决、终端主题导入与浏览器增强 |
| [v0.0.13](../../.github/release-notes/v0.0.13.md) | macOS / Windows | 官方沙箱插件生态（任务看板 v2.1.7 / PARA 知识库 v1.4.2 / Excalidraw）、内嵌浏览器操控接管、无人值守定时计划（Plans）、SSH 远程主机、E2EE 手机远控、子智能体角色、应用日志与请求事件中心、全新视觉与官网 |
| [v0.0.12](../../.github/release-notes/v0.0.12.md) | macOS / Windows | 长对话流式前缀冻结与虚拟滚动、终端批处理、壁纸 2560px 降耗、更新三步闭环修复、用户消息附件合并气泡 |
| [v0.0.11](../../.github/release-notes/v0.0.11.md) | macOS / Windows | HTTP/SOCKS5 网络代理与免密钥测速、全应用 38 处折叠区与表单统一、实时流式 Token/TPS 指标、额度扩展认证 |
| [v0.0.10](../../.github/release-notes/v0.0.10.md) | macOS / Windows | 视频分镜工作台、图像与语音媒体模型配置、素材试听与 MP4 导出、控件细描边统一 |
| [v0.0.9](../../.github/release-notes/v0.0.9.md) | macOS / Windows | 单工作区多 Git 仓库与更多文件直览、修复并行子智能体 SQLite 锁冲突、附件分层归档与跨盘创建工作树 |
| [v0.0.8](../../.github/release-notes/v0.0.8.md) | macOS / Windows | Git 远端管理与同步预览、按项目维度统计用量、大仓库按需渲染、额度实时预览与 Windows 首次安装修复 |
| [v0.0.7](../../.github/release-notes/v0.0.7.md) | macOS / Windows | 可固定「会话进展」面板与任务历史、完整内置 Git 差异提交与工作树管理、子智能体专属头像 |
| [v0.0.6](../../.github/release-notes/v0.0.6.md) | macOS / Windows | 首个 Windows x64 原生安装包与托盘/标题栏适配、「额度状态」扩展、跨视图一键返回导航 |
| [v0.0.5](../../.github/release-notes/v0.0.5.md) | macOS | Pi Durable 1.5.2、内置模型额度自定义映射、长对话按轮翻页与浮动检索、首个官方「项目脚本速查」扩展 |
| [v0.0.4](../../.github/release-notes/v0.0.4.md) | macOS | 最终回答优先与长会话分页浏览、终端搜索与 zsh 集成、独立 `~/.pi-studio` 数据根目录 |
| [v0.0.3](../../.github/release-notes/v0.0.3.md) | macOS | 设置中心按场景重组、执行轨迹搜索筛选、工作台并排模型对比与更新进度反馈 |
| [v0.0.2](../../.github/release-notes/v0.0.2.md) | macOS | 全面迁入 Pi Durable 1.5.0、`/goal` 长期任务、独立加密凭据与 Git 工作树并行对比 |
| [v0.0.1](../../.github/release-notes/v0.0.1.md) | macOS | 首个整合里程碑：项目工作区流式对话、独立临时对话、模型与工具权限管理、子智能体分工 |

从 `v0.0.6` 起，所有正式版本均同步提供 Apple 芯片 Mac、Intel Mac 与 Windows x64 安装包。[前往下载最新版](https://github.com/huangrx6/pi-studio/releases/latest)
