/**
 * Shared multi-page documentation navigation & cross-page search registry.
 * Single source of truth for all 7 Pi Studio documentation pages under website/.
 */
(function () {
  const DOC_PAGES = [
    {
      file: "guide.html",
      group: "01 · 开始使用",
      shortTitle: "概览与快速开始",
      desc: "Pi Studio 是什么、3 分钟首次运行与界面地图",
      items: [
        { id: "overview", title: "Pi Studio 是什么", keywords: "概览 简介 是什么 Pi Studio Durable 桌面 Agent 工作台 架构" },
        { id: "quickstart", title: "3 分钟快速开始", keywords: "快速开始 安装 下载 macOS Windows DMG EXE 首次对话 API Key" },
        { id: "interface", title: "界面与导航地图", keywords: "界面地图 侧栏 导航轨 工作区 右侧工作台 状态栏 快捷键" },
      ],
    },
    {
      file: "workbench.html",
      group: "02 · 工作台与日常",
      shortTitle: "工作台与日常使用",
      desc: "多工作树、会话轨迹、多格式预览、内嵌浏览器与终端",
      items: [
        { id: "workspaces", title: "工作区与多工作树", keywords: "工作区 workspace Git worktree 多标签 分支记忆 添加项目 路径搜索" },
        { id: "conversations", title: "会话、/goal 与临时对话", keywords: "会话 对话 goal 长期目标 临时对话 悬浮大纲 聚合胶囊 思维链路 过程折叠 原样重发" },
        { id: "team-workbench", title: "多智能体团队与研发工作台", keywords: "团队 多智能体 AI 成员 模板库 项目群聊 协作看板 DAG 拓扑 方案竞速 审阅台 AI 自动审查 三栏合并 冲突 OpenCode Claude Codex" },
        { id: "files-changes", title: "文件预览与右侧 Git", keywords: "文件树 搜索 预览 PDF DOCX XLSX PPTX Diff 差异 提交 历史 同步" },
        { id: "browser-desktop", title: "内嵌浏览器、终端、语音听写与桌面通知", keywords: "内嵌浏览器 浏览器接管 CDP 终端 PTY zsh 主题导入 OSC52 浮动工作区 语音 听写 sherpa-onnx SenseVoice Whisper 通知 提示音 健康巡检 电脑操控 桌面控制" },
      ],
    },
    {
      file: "models-harness.html",
      group: "03 · 模型与治理",
      shortTitle: "模型、Harness 与观测",
      desc: "多协议模型、计价额度、Harness、权限、子智能体与日志",
      items: [
        { id: "models", title: "模型来源、思考强度与额度", keywords: "模型 OpenAI Anthropic Google Ollama API Key thinking 思考强度 单价 计价 额度 JSON" },
        { id: "harness", title: "Harness 与 AGENTS.md", keywords: "Harness Prompt 提示词 方案 装配 AGENTS.md 上下文压缩 工具白名单" },
        { id: "permissions-secrets", title: "权限策略与凭据保险箱", keywords: "权限 ask smart full 请求批准 帮我批准 完全权限 safeStorage 密钥 凭据保险箱" },
        { id: "subagents", title: "子智能体角色与 # 委派", keywords: "子智能体 subagent 角色 头像 并行 预算 工作树隔离" },
        { id: "usage-logs", title: "用量、调用记录与日志诊断", keywords: "Token 使用量 热力图 调用记录 请求事件 TTFT TPS 缓存命中率 日志 诊断包 网络代理 测速" },
      ],
    },
    {
      file: "automation-remote.html",
      group: "04 · 自动化与远控",
      shortTitle: "定时计划与远程操控",
      desc: "无人值守定时计划、SSH 远程主机集群与 E2EE 手机远控",
      items: [
        { id: "plans", title: "定时计划与执行日程 (Plans)", keywords: "定时计划 Plans 执行日程 周视图 日视图 模板库 无人值守 白名单 风险指纹 熔断 报告" },
        { id: "remote-hosts", title: "SSH 远程主机集群", keywords: "远程主机 SSH 服务器 ssh config 跳板机 bastion TOFU SFTP 端口映射 后台任务" },
        { id: "mobile-remote", title: "E2EE 手机远控（原生 App / PWA）与 pi-relay", keywords: "手机端 远程控制 远控 E2EE 加密 Noise pi-relay 中继服务器 局域网 公网 HTTPS WSS Caddy Nginx PWA Expo iOS Android IPA SideStore AltStore 扫码配对" },
      ],
    },
    {
      file: "plugins-ecosystem.html",
      group: "05 · 插件与生态",
      shortTitle: "插件、MCP 与技能",
      desc: "三大官方插件应用、外部 MCP 服务与 SKILL.md 技能管理",
      items: [
        { id: "plugins", title: "官方插件与工作台应用", keywords: "官方插件 插件目录 任务看板 task-board 知识库 PARA notes-library Excalidraw 白板 安装" },
        { id: "mcp", title: "外部工具 (MCP) 接入", keywords: "MCP stdio HTTP OAuth deferred tool_search 按需发现 单方法开关" },
        { id: "skills", title: "技能 (SKILL.md) 管理与编写", keywords: "Skill 技能 SKILL.md 发现 信任 斜杠命令 技能目录 技能源" },
        { id: "extensions-use", title: "扩展管理与界面定制", keywords: "扩展 extension 面板 图标 配色 对话摘要 槽位 启用 排序" },
      ],
    },
    {
      file: "plugin-dev.html",
      group: "06 · 插件扩展开发",
      shortTitle: "插件与扩展开发手册",
      desc: "Manifest 全字段、内置主题色变量、图片尺寸规范、沙箱桥接与发布",
      items: [
        { id: "dev-overview", title: "开发选型与目录结构", keywords: "插件开发 扩展开发 Plugin Extension Skill MCP 区别 目录结构 入门" },
        { id: "plugin-manifest", title: "pi-studio.plugin.json 全字段", keywords: "pi-studio.plugin.json manifest 字段 provides mcp skills cli extension 格式 必填" },
        { id: "extension-manifest", title: "pi-studio.extension.json 全字段", keywords: "pi-studio.extension.json manifest 字段 engines permissions runtime durableEntry contributes tools panels commands dataSources" },
        { id: "theme-tokens", title: "内置主题色与 CSS 设计变量", keywords: "主题色 配色 亮暗模式 dark light CSS 变量 tokens view-theme.mjs applyStudioTheme surface accent 字体 圆角 图标尺寸" },
        { id: "media-specs", title: "图标、封面与预览图尺寸规范", keywords: "图片 尺寸 大小 推荐 icon 128x128 1280x720 16:9 PNG WebP 亮暗双图 内置图标 颜色枚举 路径限制" },
        { id: "sandbox-bridge", title: "pi-ext:// 沙箱视图与 postMessage 桥", keywords: "pi-ext:// iframe sandbox panel.view postMessage host:context host:snapshot host:response view:ready view:invoke view:query view:sendPrompt extension.mjs" },
        { id: "declarative-ui", title: "声明式 JSON UI 与槽位规范", keywords: "声明式 UI block metricGrid table chart timeline actions status.chip composer.above tool.view 限额" },
        { id: "cli-publish", title: "CLI 校验、封签与插件源发布", keywords: "CLI pi-studio-extension pi-studio-plugin validate seal integrity.json registry.json sha256 发布 排查" },
      ],
    },
    {
      file: "architecture.html",
      group: "07 · 架构与贡献",
      shortTitle: "架构、安全与开发",
      desc: "Pi Durable 运行时、数据作用域、安全边界与本地贡献指南",
      items: [
        { id: "runtime-architecture", title: "Pi Durable 运行时与进程边界", keywords: "架构 Durable 主进程 preload 渲染进程 唯一事实来源 IPC 请求周期" },
        { id: "storage-scopes", title: "数据目录与 5 级作用域优先级", keywords: "SQLite ~/.pi-studio ~/.pi-studio-dev .pi-studio 作用域 全局 工作区 项目 会话" },
        { id: "security-hotreload", title: "热加载与安全边界说明", keywords: "安全边界 sandbox 信任模型 Node 完整性摘要 签名 热加载 safeStorage 凭据" },
        { id: "contributing", title: "仓库目录、本地开发与 FAQ", keywords: "仓库结构 目录 pnpm dev test build qa:website 贡献 故障排查 常见问题" },
      ],
    },
  ];

  window.PI_DOCS_PAGES = DOC_PAGES;

  const currentFile = (window.location.pathname.split("/").pop() || "guide.html").toLowerCase();
  const pageIndex = Math.max(0, DOC_PAGES.findIndex((p) => p.file === currentFile));
  const currentPage = DOC_PAGES[pageIndex] || DOC_PAGES[0];

  // Render full 7-group sidebar directory with cross-page links
  const navContainer = document.getElementById("docsNav");
  if (navContainer) {
    navContainer.innerHTML = DOC_PAGES.map((page) => {
      const isCurrentPage = page.file === currentPage.file;
      const itemsHtml = page.items
        .map((item) => {
          const href = isCurrentPage ? `#${item.id}` : `${page.file}#${item.id}`;
          const searchTokens = `${page.group} ${page.shortTitle} ${item.title} ${item.keywords}`;
          return `<li data-search="${searchTokens.replace(/"/g, "&quot;")}" data-page="${page.file}"><a href="${href}">${item.title}</a></li>`;
        })
        .join("");
      return `<section class="nav-group${isCurrentPage ? " is-current-page" : ""}" data-page="${page.file}">
        <h2 class="nav-group-title"><a class="nav-page-link" href="${page.file}"${isCurrentPage ? ' aria-current="page"' : ""}>${page.group}</a></h2>
        <ul>${itemsHtml}</ul>
      </section>`;
    }).join("");
  }

  // Update chapter counter badge
  const totalChapters = DOC_PAGES.reduce((sum, p) => sum + p.items.length, 0);
  const countEl = document.getElementById("docsChapterCount");
  if (countEl) countEl.textContent = `${DOC_PAGES.length} pages · ${totalChapters} topics`;

  // Render bottom Prev / Next pagination
  const pager = document.getElementById("docPager");
  if (pager) {
    const prev = DOC_PAGES[pageIndex - 1];
    const next = DOC_PAGES[pageIndex + 1];
    pager.innerHTML = `
      ${prev ? `<a class="pager-card is-prev" href="${prev.file}"><span class="pager-dir">← 上一专题</span><strong>${prev.shortTitle}</strong><small>${prev.desc}</small></a>` : `<span></span>`}
      ${next ? `<a class="pager-card is-next" href="${next.file}"><span class="pager-dir">下一专题 →</span><strong>${next.shortTitle}</strong><small>${next.desc}</small></a>` : `<span></span>`}
    `;
  }
})();
