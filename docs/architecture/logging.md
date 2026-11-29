# 应用日志与清理架构

Pi Studio 的应用日志由主进程统一采集、脱敏、落盘与清理，数据存储在 Studio 托管目录下，与 Electron `userData` 和旧版 `~/.pi` 目录隔离。

## 1. 数据根隔离与单写者约束

- **数据根归属**（`electron/main/core/studio-paths.cjs`）：
  - 打包版默认使用 `~/.pi-studio`；
  - 开发模式（`PI_STUDIO_DEV=1` 或未打包 Electron，即 `pnpm dev`、`pnpm start` 与直接执行 `electron .`，且未显式指定 `PI_STUDIO_USER_DATA`）默认隔离到 `~/.pi-studio-dev`，避免开发实例与打包版并发写入同一个 `pi-studio.sqlite` 与日志目录；启动时会在控制台输出当前数据目录提示；
  - 测试、QA 或临时指回正式数据目录时，`PI_STUDIO_USER_DATA` 优先级最高（例如 `PI_STUDIO_USER_DATA=~/.pi-studio pnpm dev`，注意先退出打包版以保持单写者），并与 Electron `userData` 合一。
- **开发数据初始化**：`~/.pi-studio-dev` 默认从零起步；如需一次性克隆生产数据用于本地调试，须先**完全退出**打包版与开发版，再使用 SQLite `.backup`（确保包含 WAL 提交记录，切勿只复制 `.sqlite` 主文件）：
  ```sh
  mkdir -p ~/.pi-studio-dev
  sqlite3 ~/.pi-studio/pi-studio.sqlite ".backup ~/.pi-studio-dev/pi-studio.sqlite"
  ```
- **单写者模型**：结合 Electron 的单实例锁（`electron/main/core/single-instance.cjs`），每个数据根同一时刻仅有一个主进程写入 SQLite 与日志目录；日志初始化严格位于 `requestSingleInstanceLock()` 成功之后。日志模块按单写者顺序追加设计，不引入跨进程心跳或 PID 存活猜测。

## 2. 存储位置与文件命名

- 日志目录：`<studio-data-root>/logs/`（由 `logsDirectory()` 提供）。
- 目录与文件权限（POSIX）：目录 `0o700`，日志文件 `0o600`；拒绝符号链接目录。
- 文件名格式：`app-YYYY-MM-DD[.<seq>].jsonl`
  - 文件名日期采用**本地自然日**，与界面“今天/最近 N 天”筛选口径一致；
  - 记录中的 `ts` 统一采用 **UTC ISO-8601**（`...Z`）；
  - 同日重启时读取现有顺序分片并继续向最新未满文件追加，不覆盖历史记录。

## 3. 记录格式、脱敏与单调时间戳

核心实现位于 `electron/main/core/log-redaction.cjs` 与 `electron/main/services/app-logger.cjs`：

- 字段结构：`ts`、`level`（`error | warn | info | debug`）、`process`、`scope`、`event`、`msg`（稳定英文兜底）、可选 `fatal`、`redaction`、`ctx`、`meta`、`err`、`repeated`。
- **事件名格式校验**：`log()` 入口强制校验 `event` 满足 `/^[a-z]+(?:\.[a-z0-9_]+)+$/` 且不超过 64 字符；不合法值（例如误拼入用户输入或凭据的字符串）在进入预热缓冲与骨架落盘前即替换为 `invalid.event`。
- **字段脱敏与截断**：
  - `ctx` 仅允许 14 个白名单键（`sessionId`、`childId`、`runId`、`requestId`、`taskId`、`channel`、`pluginId`、`extensionId`、`serverName`、`provider`、`model`、`worktreeId`、`planId`、`action`）。
  - `meta` 浅层清理：敏感键名替换为 `[REDACTED]`，嵌套对象折叠为 `[Object]`，UTF-8 上限 `1536 B`。
  - 模型供应商错误只保留 `name`、HTTP `status` 与 `code`，丢弃可能包含用户提示词的原始消息。
  - 字符串脱敏覆盖 `secret-vault` 同步缓存中的已存凭据、常见 Token 正则、URL 凭据，以及基于 `os.homedir()` 和 `fs.realpathSync()` 解析的用户主目录路径匿名化（含 Windows 盘符大小写与正反斜杠边界）。
  - 单行 JSONL 按 UTF-8 字节截断至 `<= 4 KiB`；截断后缀使用纯 ASCII `...`，避免触发 V8 将纯 ASCII 堆栈升级为双字节 UTF-16 字符串。
- **进程内单调 `ts`**：写入侧将时间戳钳制为 `ts = max(now, lastEmittedMs)`；预热完成时先排空 `pendingBeforeSecrets` 再放行新日志；队列原地合并保留原 `ts`，配额告警复用触发条目 `ts`。保证单文件与同日顺序分片按 `ts` 单调不减。

## 4. 密钥缓存预热与 Fail-Closed 策略

- `electron/main/services/secret-vault.cjs` 维护同步只读缓存，并暴露 `isSecretRedactionCacheReady()` 与 `isSecretRedactionCacheFailed()`。
- **预热中（`warming`）**：日志暂存入有界缓冲 `pendingBeforeSecrets`（最多 256 条且 `<= 512 KiB`），溢出优先淘汰非致命的 `debug`/`info` 并计入 `pendingDropped`；预热完成后先排空缓冲再放行新日志，若有丢弃则输出 `logger.pending_dropped`。
- **独立超时定时器（`unref`）、耗时测量与 `slow` / `failed` 分态**：`refreshSecretRedactionCache()` 在 `app.whenReady()` 后立即异步启动（不阻塞首屏窗口绘制，通过 Electron `safeStorage.decryptStringAsync` 非阻塞解密），并同时通过独立 `secretWarmupTimer`（默认 30 秒，`unref()`）与调用前后耗时测量识别慢预热：
  - 异步路径超过 30 秒且密钥库尚未报错（例如首次访问 macOS 钥匙串授权弹窗等待用户点击）：切换为 `secretCacheState = 'slow'` 并记录 `logger.secret_cache_slow`，继续保持 fail-closed 缓冲等待（**不触发**界面异常横幅）；用户确认授权后正常切回 `ready` 并脱敏回放预热期间日志。
  - **同步回退路径限制**：若运行在无异步 API 的同步 `safeStorage.decryptString` 回退路径且阻塞主线程，`logger.secret_cache_slow` 只能在阻塞结束后事后记录，阻塞期间没有任何可见状态。
  - 仅当密钥库读取明确报错、拒绝，或数据库中存在已加密凭据却返回不完整解密结果（`SECURE_STORAGE_UNAVAILABLE` 降级）时：切换为 `secretCacheState = 'failed'`，排出安全骨架、写入 `logger.secret_cache_failed` 与 `logger.pending_dropped`，并供界面展示钥匙串异常横幅。
- **Fail-Closed 骨架模式**：处于 `failed` 或预热前调用 `flushSync()`（含早期启动崩溃）时，仅写入 `ts`、`level`、`fatal`、`process`、`scope`、`event`（已校验）、`redaction: "skeleton"` 与 `msg: ""`，不包含 `ctx`/`meta`/`err` 自由文本。若后续 `refreshSecretRedactionCache()` 恢复成功，自动切回 `ready` 并恢复完整脱敏日志。

## 5. 主进程运行时采集（阶段 1B）

- **单实例门禁**：崩溃监听、IPC 包装与日志后台维护均在 `installSingleInstanceGuard()` 返回 `true` 后安装；次实例退出前不创建 `logs/` 目录或文件。
- **崩溃与退出落盘**（`electron/main/core/crash-logging.cjs`、`electron/main/core/app-lifecycle.cjs`）：
  - `fatal: true` 语义为**“进程可能处于不一致状态”**（而非“进程已退出”，因为 Electron 主进程未捕获异常弹窗关闭后进程仍可能存活）；
  - 使用 Node 的 `uncaughtExceptionMonitor` 记录 `crash.uncaught_exception`（`fatal: true`）并在 `try/catch` + 重入保护内执行 `flushSync()`，保持与未接入时一致的错误提示框与退出码行为；
  - `unhandledRejection` 仅记录 `crash.unhandled_rejection`，不触发退出；
  - 监听 `render-process-gone`（`fatal: true`）与 `child-process-gone` 并同步刷盘；
  - `before-quit` 清理结束后在退出前执行最终同步刷盘。
- **IPC 元信息拦截**（`electron/main/ipc/logging-wrapper.cjs`）：
  - 统一包装 `ipcMain.handle`、`ipcMain.on`、`ipcMain.once` 及 `removeListener`/`off`/`removeAllListeners`，保持重复 `handle` 报错、原始 `event`（含 `event.returnValue` 与 `event.reply`）及原函数引用移除的原生兼容；
  - 仅记录 `channel`、耗时与脱敏后的错误 `code`/`message`，绝不记录 `args`；
  - 长耗时或流式通道必须在代码评审阶段**显式声明**进 `SLOW_CALL_EXCLUDED_CHANNELS`，新增未声明通道默认纳入慢调用监控。
- **Pi Durable `onReport` 只读观察者**（`electron/main/runtime/durable-runtime.cjs`）：不 `await`、不修改报告内容与顺序，日志异常静默降级。
- **设备存储集成**（`electron/main/services/device-storage.cjs`）：维护统计包含 `logBytes`、`cleanableLogBytes` 与 `logFileCount`，清理时复用 `protectedActiveFiles()` 跳过当前活跃日志文件。

## 5. 磁盘配额与三层单日预算

在单写者模型下，`dailyBytesWritten` 在启动/跨日扫描一次当日目录后即在进程内精确维护：

| 配额项 | 默认值 | 说明 |
| --- | --- | --- |
| 单文件轮转上限 | `10 MiB` | 超限顺序切分至 `.seq+1` |
| **单日总上限** | **`50 MiB`** | 计入目录总容量上限 |
| ├ 常规级别（`debug`/`info`/`warn`/`error`/`fatal`） | `0 .. 45 MiB` | 达到 `45 MiB` 后写入一条 `logger.quota_reached` 并停止非 `error` 落盘 |
| ├ 普通 `error` 预留 | `45 .. 49.75 MiB`（`4.75 MiB`） | 普通 `error` 风暴在此停止，无法侵占致命崩溃空间 |
| └ `fatal` 崩溃专用预留 | `49.75 .. 50 MiB`（`256 KiB`） | 仅允许 `logger.fatal()`（`uncaughtException` 等）写入 |
| 保留天数 | `14 天`（可选 7/14/30） | 持久化于 `studio.app.logging` |
| 日志目录总容量上限 | `100 MiB`（可选 50/100/250/500） | 超限按最旧非保护文件淘汰 |

- **调试模式钳位**：`debugUntil` 在读写时钳制在 `now + 30 分钟` 内，运行期同时用单调时钟（`process.hrtime.bigint()`）强制到期。
- **清理保护与查询**：`protectedActiveFiles()` 保护当前活跃写入文件；删除遇 `EBUSY`/`EPERM`/`EACCES` 时当轮去重跳过、下轮重试，若因保护或锁定仍超总容量则记录 `logger.quota_protected`。`queryLogs()` 按 `(date DESC, seq DESC)` 倒序扫描，使用 `{ file, offset }` 字节偏移游标，默认限定最近 1 天、最多扫描 `10 MiB` 或 `20,000` 行。

## 6. 内存总预算（四缓冲合并上限 `5.0 MiB`）

| 内部结构 | 条目上限 | UTF-8 字节上限 | 稳态占用 |
| --- | --- | --- | --- |
| 环形缓冲 `ring` | `500` | `2.0 MiB` | `<= 2.0 MiB` |
| 异步写队列 `writeQueue` | `1,000` | `2.0 MiB` | 正常每 250ms 排空趋近 `0` |
| 预热缓冲 `pendingBeforeSecrets` | `256` | `0.5 MiB` | 预热完成后为 `0` |
| 刷屏折叠表 `foldMap` | `256` 键 | `0.5 MiB` | 按 5 秒窗口过期释放 |
| **最坏情况合并上限** | — | **`5.0 MiB`** | 稳态通常 `<= 2.5 MiB` |

`tests/electron/app-logger.test.cjs` 通过 5 轮独立 `--expose-gc` 子进程覆盖三种形态（均要求中位堆增量 `<= 1.25x` 跟踪字节数）：
1. 500 条满载 4 KiB 互异中文 `ring` 缓冲；
2. 四缓冲联合满载（中文 + 阻塞写队列 + 折叠表 + 预热缓冲，`<= 5 MiB`）；
3. 5,000 次 28 帧 ASCII 长堆栈同指纹高频折叠负载。

## 7. 发布前未完成验证项

- **原生 Windows 宿主机 / Windows CI 验证（未完成）**：Windows 路径匿名化（盘符大小写、反斜杠）与文件占用 `EBUSY` 跳过目前仅在 macOS 上通过跨平台单元测试覆盖，正式发布前必须在 Windows CI 或真机上实跑完整测试套件。
