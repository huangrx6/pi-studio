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

## 发布说明模板

`.github/release-notes/vX.Y.Z.md` 必须严格遵循以下结构（仅保留有内容的分类小节，按固定顺序排列）：

```markdown
# vX.Y.Z · 简短中文主题

> 一句话总结本次发布的核心变化与面向用户的价值。

## ✨ 新增功能

- **模块名称**：面向用户清晰说明新增能力。

## 🎨 体验与性能改进

- **模块名称**：说明交互、视觉或性能方面的优化。

## 🐛 问题修复

- **模块名称**：说明已修复的具体问题。

## ⚠️ 变更与升级提示

- **提示主题**：仅在涉及破坏性变更、功能下线或需要手动升级操作时保留本节。

## 📦 下载与平台说明

- **macOS (Apple Silicon)**：`Pi-Studio-X.Y.Z-arm64.dmg`（自动更新使用 `.zip`）
- **macOS (Intel)**：`Pi-Studio-X.Y.Z-x64.dmg`
- **Windows (x64)**：`Pi-Studio-X.Y.Z-Windows-x64-Setup.exe`
```

---

## 历史版本记录

v0.0.1 至 v0.0.5 按五个产品阶段整合了早期版本，后续版本按实际发布的 GitHub Release 编号。早期因 CI 失败从未发布的内部标签（v0.0.15、v0.0.16、v0.0.18、v0.0.19）已清理，其有效改动分别并入 v0.0.17 与 v0.0.20。

| 版本 | 平台支持 | 主要变化 |
| --- | --- | --- |
| [v0.0.21](../../.github/release-notes/v0.0.21.md) | macOS / Windows | 定时计划（Plans）、应用日志与诊断中心、请求事件与模型配置重塑、欢迎页动态氛围、Git 面板升级 |
| [v0.0.20](../../.github/release-notes/v0.0.20.md) | macOS / Windows | 工作树多标签与分支记忆、右侧文件搜索与 Git 面板、通用桌面操控，修复 macOS 编译与签名 |
| [v0.0.17](../../.github/release-notes/v0.0.17.md) | macOS / Windows | 内嵌浏览器操控接管、PARA 知识库与插件工作台、新 Dock 图标与启动动效、对话过程折叠与终端同步 |
| [v0.0.14](../../.github/release-notes/v0.0.14.md) | macOS / Windows | 子智能体角色与运行默认值、插件市场（任务看板 / Excalidraw）、桌面控制与设备存储设置 |
| [v0.0.13](../../.github/release-notes/v0.0.13.md) | macOS / Windows | 工作台内嵌浏览器与 Agent 工具、浏览器设置与外接调试、思维链路时间线、消息原样重发 |
| [v0.0.12](../../.github/release-notes/v0.0.12.md) | macOS / Windows | 长对话流式性能与虚拟滚动、终端批处理、壁纸降耗、更新三步流程修复、用户消息附件合并 |
| [v0.0.11](../../.github/release-notes/v0.0.11.md) | macOS / Windows | 网络代理与免密钥测速、统一 38 处折叠区与表单分区、实时流式指标、额度扩展认证 |
| [v0.0.10](../../.github/release-notes/v0.0.10.md) | macOS / Windows | 视频分镜工作台、图像与语音媒体模型、素材试听与 MP4 导出、控件样式统一 |
| [v0.0.9](../../.github/release-notes/v0.0.9.md) | macOS / Windows | 多仓库工作区与文件直览、并行子智能体锁修复、附件分层归档与工作树跨盘创建 |
| [v0.0.8](../../.github/release-notes/v0.0.8.md) | macOS / Windows | Git 远端管理与同步预览、按项目查看用量、模型额度预览与 Windows 安装修复 |
| [v0.0.7](../../.github/release-notes/v0.0.7.md) | macOS / Windows | 会话进展面板与任务历史、子智能体头像、扩展状态定制、Git 差异提交与工作树管理 |
| [v0.0.6](../../.github/release-notes/v0.0.6.md) | macOS / Windows | 首个 Windows x64 安装包与系统托盘/标题栏适配、额度状态扩展、视图返回导航 |
| [v0.0.5](../../.github/release-notes/v0.0.5.md) | macOS | 会话按轮翻页与提问导航、内置模型额度监控、Pi Durable 1.5.2 与首个官方脚本扩展（整合原 v0.0.23–v0.0.28） |
| [v0.0.4](../../.github/release-notes/v0.0.4.md) | macOS | 最终回答优先与长会话分页、终端搜索与 zsh 集成、独立 `~/.pi-studio` 数据目录（整合原 v0.0.19–v0.0.22） |
| [v0.0.3](../../.github/release-notes/v0.0.3.md) | macOS | 设置中心重组、执行轨迹筛选、工作台模型对比与更新进度提示（整合原 v0.0.11–v0.0.18） |
| [v0.0.2](../../.github/release-notes/v0.0.2.md) | macOS | 迁移至 Pi Durable 1.5.0、`/goal` 长期任务、独立加密凭据与工作树对比（整合原 v0.0.4–v0.0.10） |
| [v0.0.1](../../.github/release-notes/v0.0.1.md) | macOS | 首个整合版：项目工作区对话、临时对话、模型与工具管理、子智能体分工（整合原 v0.0.1–v0.0.3） |

从 v0.0.6 起，所有正式版本均提供 Apple 芯片 Mac、Intel Mac 与 Windows x64 安装包。[前往下载最新版](https://github.com/huangrx6/pi-studio/releases/latest)
