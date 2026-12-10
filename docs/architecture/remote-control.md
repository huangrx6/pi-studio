# Pi Studio 远程控制架构（V1 最终实施版）

状态：实施基线（合并版，已修正两版共同遗漏项）｜ 适用范围：手机 / 平板 / 异地电脑远程查看与操控本机 Pi Studio

相关文档：[仓库结构](repository-layout.md) · [能力模块与依赖边界](capabilities.md) · [应用日志与清理架构](logging.md) · [会话内容展示规则](conversation-content.md) · [电脑操控（只读）](desktop-control.md)

---

## 0. 决策摘要

| 议题 | 决定 | 理由 |
| --- | --- | --- |
| 领域边界 | 新增 `electron/main/domains/remote-control/`，与现有 `domains/remote-hosts/` 正交 | `remote-hosts` 是「桌面 → SSH 远端」；`remote-control` 是「异地端 → 本机」。信任模型完全不同，不能合并。 |
| 中继形态 | 自研极简 WSS 中继 `pi-relay`（Go 单二进制），不用 EMQX | 中继只做路由和字节盲转发，不需要 MQTT 的主题、ACL、持久会话。去掉 Broker、Auth Gateway、凭据同步后，攻击面与故障面都收敛。 |
| 信任模型 | 中继**不可信于机密性与完整性**，只提供可用性；身份与完整性由端到端 Noise 握手决定 | 中继被攻破最多断连、延迟、丢包、看连接元数据，无法读明文，无法冒充任何一端。 |
| 端到端协议 | **Noise**：配对用 `Noise_XXpsk0_25519_ChaChaPoly_SHA256`，重连用 `Noise_IK_25519_ChaChaPoly_SHA256` | 成熟、分析充分。`IK` 正好匹配「主机公钥已 pin、设备公钥加密传输、前向保密」。`XXpsk0` 让配对由一次性秘密认证，防中继中间人。 |
| 密码原语 | `@noble/curves`、`@noble/ciphers`、`@noble/hashes`（纯 JS、已审计、版本锁定），共享包 `remote/protocol/`（CJS + ESM 双导出，纯 JS RFC 4648 base64url） | 不依赖各浏览器 / Hermes 运行时差异。Node、React Native 与 PWA 共用实现和测试向量。 |
| 配对机制 | 128 位一次性秘密 `S`，经二维码（URL fragment）或 27 字符手动码交付，5 分钟有效，**桌面端必须人工确认，无自动确认**；同物理设备重配对自动撤销旧路由并绑定新路由 | 消除短码爆破与 `offerId` 抢占。fragment 不发送给静态站点服务端。 |
| 鉴权分层 | 路由层：每条路由两个 bearer 令牌（中继只存 SHA-256 哈希）；端到端层：Noise 静态密钥 | 路由令牌泄露最多占坑或拒绝服务，无法通过 Noise 冒充对端。 |
| 传输策略 | V1：WSS 中继（`conversation.snapshot` 内置载荷裁剪与 360 KB 字节预算，省略超大内联 base64 图片防触发中继 1 MiB 突发限流）。P4：用户自带 `wss` 域名的直连端点（如 Tailscale HTTPS 证书） | PWA 运行在 HTTPS 页面里，浏览器会拦截混合内容 `ws://`；载荷裁剪保证含大图会话稳定直出不断连。 |
| 权限与审批 | 按设备授予独立 scope；`approve` 默认关闭；高危类别永远只在桌面端审批；远程不能提权、不能读密钥 | 手机丢失是最高概率风险，审批是最大风险面。 |
| 客户端 | 已落地 React Native + Expo SDK 58 原生 iOS/Android App（`remote/app/`，Keychain/Keystore 硬件保管、6 套插画主题包、轮次聚合流式对话与 Turn Diff/Todo 工作区）与独立域名 PWA（`remote/web/`）双形态；不承诺锁屏后台推送 | 兼顾原生 App 流畅交互与免安装 PWA 备选；离线推送由 IM 桥接与后续正式签名推送补齐。 |
| 数据归属 | Pi Durable 仍是执行事实的唯一来源；桌面端 SQLite + `safeStorage` 存元数据与私钥；中继只存路由与配对哈希，**零业务内容** | 中继数据库丢失后，主机在线即可从本地路由表重建，不丢任何会话内容。 |

---

## 1. 目标与非目标

### 目标

- 在手机、平板或异地电脑上查看和操作本机 Pi Studio：工作区、会话列表、流式输出、发送/排队/中断、切换模型与思考强度、查看任务清单、子智能体与本轮 Diff，并按策略远程审批低风险工具权限。
- 国内网络即开即用（4G/5G、多层 NAT、企业网、校园网），只依赖出站 `443`（WSS）。
- 中继被攻破或网络被监听时，对话、提示词、代码、凭据、模型 Key 均不泄露，攻击者无法伪造主机或设备。
- 每台设备独立授权、随时降级、一键撤销且即时生效。
- 断线、切网、锁屏、主机休眠唤醒后自动恢复；不漏已确认事件，不重复执行提交。

### 非目标（V1）

- 远程交互式终端。
- 远程安装扩展、修改完整性策略、修改权限模式或提升到完全权限。
- 中继端离线消息队列。业务内容永不在中继落盘或缓存。
- 锁屏后台实时通知。
- 同一会话多主机并发写入的冲突合并。会话以桌面端 Pi Durable 队列顺序为准。

---

## 2. 威胁模型与安全不变量

### 2.1 威胁矩阵

| 攻击者 | 能力 | 防护 | 残余风险 |
| --- | --- | --- | --- |
| 网络被动监听者 | 观察外层 TLS 流量 | 外层 TLS + 内层 Noise，256 字节桶填充，不压缩 | 时序、大小、活跃度等元数据 |
| 被攻破或恶意的中继 | 读写全部路由密文；看到路由令牌哈希、`hostId`、`routeId`、来源 IP | Noise 认证加密；令牌只存哈希；零业务内容；prologue 绑定传输类型 | 断连、延迟、丢包、拒绝服务、占用未确认配对；可踢掉连接（last-writer-wins）；可看元数据。无法冒充任何一端（无静态私钥，无法完成 `IK`/`XXpsk0`） |
| 拿到二维码照片的旁人 | 获得一次性 `S` | 一次性、5 分钟过期、桌面端人工确认（展示设备名与双方指纹） | 确认前可抢先占用 `pair-device` 通道，由桌面拒绝兜底 |
| 被盗的已解锁手机 | 持有设备静态私钥与 `devTok` | `approve` 默认关闭；高危永不远程；桌面端一键撤销（双层） | 撤销前窗口期内可按已授 scope 读会话、发消息 |
| 被盗的锁屏手机 | 无法解锁系统 | 设备私钥由不可导出 AES-GCM 密钥包裹，依赖系统锁屏 | 同上 |
| 持有某路由 `devTok` 的人 | 可以占用该路由的设备槽位，反复踢掉真实设备 | 撤销即终态；每路由替换频率限流（见 6.2） | 拒绝服务，直到撤销该设备 |
| 被攻破的 PWA 交付站点 | 可向浏览器下发任意 JS | 严格 CSP、无第三方脚本、SRI、发布清单；与中继不同域名 | PWA 固有信任边界，原生 App 阶段消除 |
| 局域网主动攻击者（ARP/MITM） | 篡改局域网流量 | 直连端点同样走 `Noise_IK` 且 pin 主机静态公钥 | 拒绝服务 |
| 伪造的 `X-Forwarded-For` | 绕过按 IP 的限流 | 中继只信任来自回环地址的代理，并取 Caddy 覆盖写入的值（见 12.1） | — |
| 被攻破的桌面端 | 控制宿主进程 | 不在本方案防护范围内 | — |

### 2.2 安全不变量（实现必须断言，并纳入自动测试）

1. **认证前置**：任一端只接受通过 Noise 握手，并在首条传输帧上完成确认的对端。未认证的业务帧一律丢弃并断开。
2. **中继零明文**：中继只接触路由控制信息与 Noise 密文，永不接收业务明文。
3. **凭据隔离**：主机私钥、设备私钥、路由令牌、模型 API Key、保险箱内容、SSH 私钥，不出现在任何 RPC 响应、桌面日志或中继日志中。
4. **解密失败即熔断**：任一 AEAD 解密失败、nonce 异常、帧长越界，均为致命错误。立即关闭连接，写脱敏审计，不做「容忍 N 次」。
5. **零越权变更**：远程请求永远不能修改权限模式、不能授予或修改任何设备 scope、不能读取设备列表以外的配置。
6. **IK 零副作用**：收到 `IK` 消息 1 时，主机不得提升会话为 `ready`，不得踢掉现存会话，不得更新 `last_seen_at`，不得触发防休眠。只有收到首条合法传输帧后才激活。
7. **对端字符串即纯文本**：设备名、平台名等来自对端的元信息字符串，显示前一律截断到 32 字符、去除控制字符与双向排版字符，只作为纯文本渲染（远程输入的会话文本按现有会话内容展示规则处理）。
8. **撤销是终态**：路由一旦 `revoked`，中继与主机都不得复活它。重新配对只能生成新路由。

---

## 3. 架构总览

```mermaid
flowchart LR
  subgraph Phone["手机 / 异地端 (PWA)"]
    P1["Mobile UI"] --> P2["RPC Client"] --> P3["Noise Session (@noble)"] --> P4["Relay Client (WSS 443)"]
  end

  subgraph Relay["pi-relay (国内服务器, Go 单二进制 + Caddy)"]
    R1["控制 API (Ed25519 原始字节验签)"] --> R2["SQLite WAL 路由表 (仅哈希)"]
    R3["数据面: 按 routeId 盲转发二进制帧"]
  end

  subgraph Desk["Pi Studio 主进程"]
    D1["Relay Client (WSS 出站)"] --> D2["Noise Session"] --> D3["RPC Router + Scope Gate"] --> D4["Pi Durable 既有入口"]
    D5["Direct Listener (P4, 可选, 仅 wss 域名)"] --> D2
  end

  P4 <-->|"WSS 443 (仅密文)"| R3
  D1 <-->|"WSS 443 (仅密文)"| R3
  P4 -.->|"P4 直连 (同样跑 Noise IK)"| D5
```

- 桌面主机只发起出站连接，无需公网 IP，无需路由器端口映射。
- `pi-relay` 只监听 `127.0.0.1:8787`，由 Caddy 负责 TLS 终结、自动证书与 `443` 反代。

---

## 4. 身份与密钥

| 材料 | 算法 | 所在端 | 生成时机 | 存储 |
| --- | --- | --- | --- | --- |
| 主机签名密钥 `hostSig` | Ed25519 | 桌面 | 首次启用 | `safeStorage`（复用 `domains/secrets/secure-value.cjs`） |
| 主机静态密钥 `hostStatic` | X25519 | 桌面 | 首次启用（与 `hostSig` 同时） | `safeStorage` |
| 设备静态密钥 `devStatic` | X25519 | 手机 | 首次配对 | IndexedDB，经不可导出 AES-GCM 密钥包裹 |
| 配对秘密 `S` | 128 位随机 | 桌面生成 | 每次发起配对 | 仅内存；结束即清零 |
| `proofKey` | `HKDF-SHA256(S, salt="", info="pi-remote/v1/proof", 32 B)` | 双方派生 | 配对开始 | 内存；发给中继用于匹配配对双方 |
| `pskKey` | `HKDF-SHA256(S, salt="", info="pi-remote/v1/psk", 32 B)` | 双方派生 | 配对开始 | 内存；仅用于 `Noise_XXpsk0` |
| 路由令牌 `hostTok`、`devTok` | 各 256 位随机 | 桌面生成 | 配对开始 | 桌面：`hostTok` 入 `safeStorage`；`devTok` 经配对加密通道下发给手机 |
| 会话临时密钥 `e` | X25519 | 双方 | 每次握手 | 内存；会话结束即销毁 |

> **域分离**：`proofKey` 与 `pskKey` 通过不同 `info` 从 `S` 单向派生。中继即使看到 `proofKey`，也无法推出 `S` 或 `pskKey`。

### ID 与人工核对指纹

- `hostId`：`Base32(SHA256(hostSig.pub))` 取前 26 字符（130 位），用于索引与展示。
- `deviceId`：`Base32(SHA256(devStatic.pub))` 取前 26 字符。
- **指纹**：`SHA256(hostStatic.pub)` 与 `SHA256(devStatic.pub)` 各取前 96 位，按 4 个十六进制字符一组，共 6 组展示，如 `A7F2-9C14-3B8E-04D1-6E2A-91BC`。配对时双端都显示，供人工核对。

### 重置与移除

- **重置主机身份**（桌面端高危二次确认）：重新生成 `hostSig` 与 `hostStatic`；所有路由在中继侧撤销（终态）；桌面端设备表清空。旧设备因静态公钥 pin 不符被拦截，手机端提示「电脑身份已变化，请重新配对」，永不静默信任。
- **设备「忘记此电脑」**：手机端先尝试 `device.revokeSelf`。无论是否成功，都立即删除本地主机记录与加密后的 `devTok`。若离线未能通知，仍需在桌面端撤销才会让中继与主机侧失效。

---

## 5. 配对

### 5.1 入口与编码

- **二维码 URL**：`https://<app-origin>/pair#r=<relayOrigin>&s=<S base64url>`
  - 参数全部在 URL fragment 中，浏览器不会发给 PWA 静态服务器。
  - PWA `/pair` 页读取后立即 `history.replaceState(null, '', '/pair')` 擦除地址栏与历史记录。
  - 二维码携带的是 `S`，不是 `proofKey`。手机端自行派生两个密钥。
- **手动配对码**：`S`（128 位）按 Crockford Base32 编码为 26 个数据字符，末尾追加 1 个 Crockford 标准校验符（mod 37），共 **27 字符**，按 `5-5-5-5-5-2` 分组。
  - 输入时忽略空格与连字符；容错 `I/L → 1`、`O → 0`。
  - 校验符不对时立即提示，不发起网络请求。

### 5.2 配对时序

```mermaid
sequenceDiagram
  autonumber
  participant D as Pi Studio 桌面端
  participant R as pi-relay
  participant C as 手机 PWA

  D->>R: POST /v1/pairings (Ed25519 签名: hostId, proofHash, routeId, hostTokHash, devTokHash)
  R-->>D: 200 (pairing 记录 300 s; pending 路由 600 s 未激活即删)
  D->>R: WSS role="pair-host", token=proofKey
  R-->>D: {"t":"ok"}

  Note over D,C: 用户扫码或输入 27 字符手动码；手机派生 proofKey 与 pskKey
  C->>R: WSS role="pair-device", token=proofKey
  R-->>C: {"t":"ok"}
  R-->>D: {"t":"peer_online"}
  R-->>C: {"t":"peer_online"}

  Note over C,D: Noise_XXpsk0 (握手载荷只含版本号)
  C->>D: [Noise] pair.request {name, platform, protocol:1}
  Note over D: 人工确认卡 (60 s): 设备名(已清理)、平台、deviceId 前 8 位、双方指纹
  D->>D: 允许 -> 设备记录 pending_first_connect; 路由 accepted_pending_activation
  D-->>C: [Noise] pair.accepted {routeId, devTok, relayOrigin, hostId, hostName, scopes}
  D->>R: PUT /v1/routes/{routeId} (upsert, 置 active, 清除 600 s 过期)
  Note over C,D: 双方关闭 pair 通道; 中继在 pair 通道关闭后删除 pairing 记录 (一次性消耗)
  C->>R: WSS role="device" (devTok) -> Noise_IK -> 首帧确认 -> 设备转 active
```

### 5.3 配对边界与状态

- **一次性消耗**：`pairing` 记录在以下任一条件发生时删除：配对通道关闭（无论成功与否）、300 秒过期、桌面取消。`S` 在两端同时清零。
- **单设备独占**：同一配对只接受 1 个 `pair-device`。第二个返回 `pairing_busy`。
- **先到等待**：配对通道中先到的一端最多等 60 秒，超时自动关闭。
- **确认期断连即取消**：确认卡展示期间手机断开，桌面立即取消本次配对，提示重新扫码。
- **拒绝或超时**：回复 `pair.rejected`（若对端仍在线），删除 `pending` 路由。
- **接受后手机未收到（孤儿设备）**：桌面已写入设备记录但手机未收到 `pair.accepted`（如手机在此时崩溃）。
  - 设备记录保持 `pending_first_connect`，不自动删除（设备可能只是尚未上线）。
  - 设置页的设备列表显示「未完成首次连接」标记，并提供「移除」按钮。
  - 手机从未拿到 `devTok` 时，即使路由存在也无法使用，无安全风险。
- **`PUT` 失败（接受后、激活前主机崩溃或断网）**：
  - 本地路由处于 `accepted_pending_activation`。主机启动时与重连后会对该状态的路由重试 `PUT`，直到成功。
  - 中继侧路由仍为 `pending` 时，设备连接返回 `route_pending`，设备按退避重试，不报错。
  - 若 600 秒内没有激活，中继删除 `pending` 路由。主机重试 `PUT` 时会重新 upsert，因此仍可恢复。

---

## 6. 路由层（`pi-relay`）协议

### 6.1 数据面 WebSocket

- **端点**：`wss://<relay>/v1/ws`，子协议 `pi-relay.v1`。
- **首帧认证**（10 秒内，文本 JSON）：
  ```json
  {"v":1,"role":"host|device|pair-host|pair-device","route":"<routeId>","token":"<base64url>"}
  ```
  `pair-*` 不带 `route`，`token` 为 `proofKey`。
- **校验顺序（先令牌后状态，避免泄露路由是否存在）**：
  - `host` / `device`：先按 `routeId` 查路由。路由不存在，或 `SHA256(token)` 与 `host_tok_hash` / `dev_tok_hash` 不匹配（恒定时间比较），统一返回 `bad_auth`。
  - 令牌正确后再看状态：
    - `pending` → `route_pending`
    - `revoked` → `route_revoked`（只有持有有效令牌的人才能看到）
    - `active` → 通过
  - `pair-*`：`SHA256(token)` 与 `proof_hash` 比较，且配对未过期、未消费。失败统一返回 `bad_auth`。
- **响应**：成功 `{"t":"ok"}`；失败 `{"t":"err","code":"..."}` 并立即关闭。错误码：`bad_auth`、`route_pending`、`route_revoked`、`pairing_expired`、`pairing_busy`、`rate_limited`。
- **替换规则（处理 Wi-Fi ↔ 5G 半开连接）**：
  - `pair-*`：拒绝重复连接，返回 `pairing_busy`。
  - `host` / `device`：**last-writer-wins**。新连接通过认证后，中继以 Close Code `4001`（reason `replaced`）关闭同路由同角色的旧连接，并向对端依次推送 `peer_offline` 与 `peer_online`。对端收到 `peer_offline` 必须立即销毁当前 Noise 会话，回到等待新握手的状态。
  - **替换频率限流**：每路由每分钟最多 `10` 次替换。超限则拒绝新连接并返回 `rate_limited`，限制持有 `devTok` 的人反复踢人。
- **转发规则**：
  - 客户端发送的**二进制帧**逐字节转发给对端，中继不解析、不修改、不缓存。
  - 客户端**文本帧**只允许 `{"t":"ping"}`（中继回 `{"t":"pong"}`）。其他文本帧视为协议违规，直接关闭。
  - 中继下发的控制文本帧只有：`peer_online`、`peer_offline`、`revoked`、`pong`、`route_pending`（仅在握手前的认证阶段）。
  - 对端离线时，中继丢弃业务二进制帧，并向发送方回 `peer_offline`。不做离线缓存。

### 6.2 限额与保护（默认可配置）

| 指标 | 默认值 | 超限动作 |
| --- | --- | --- |
| 单 WS 消息上限 | `128 KiB` | 立即关闭（Noise 单帧 ≤ 65535 B，留足余量） |
| 单路由流量 | 持续 `256 KiB/s`，突发 `1 MiB` | 返回 `rate_limited` 并关闭，客户端退避 |
| 单路由替换频率 | `10` 次/分钟 | 拒绝新连接，返回 `rate_limited` |
| 单 IP 并发 WS | `200`（未认证 `20`） | 拒绝新连接 |
| 首帧认证超时 | `10 s` | 关闭 |
| 单主机路由上限 | `10` 条 active；`1` 个 pending 配对 | 控制 API 返回 `429` / `limit_exceeded` |
| 控制 API | 单主机 `30/min`；单 IP `60/min`；注册 `20/IP/天` | 返回 `429` |
| 桌面端失败握手 | 每路由 `30` 次/分钟（未知设备或握手失败） | 桌面端暂停该路由 `60 s`，写审计 |

### 6.3 控制面 API（HTTPS + JSON，原始字节签名）

所有写操作（包括注册）都须用 `hostSig` 签名。签名不依赖 canonical JSON，避免跨语言序列化漂移。

**请求头**：
- `X-Pi-Host`: `<hostId>`
- `X-Pi-Ts`: `<Unix 毫秒>`
- `X-Pi-Nonce`: `<16 字节随机 hex>`
- `X-Pi-Sig`: `<Base64URL(Ed25519.sign(hostSig.priv, signingInput))>`

**签名输入（UTF-8 字节）**：
```text
METHOD + "\n" + PATH + "\n" + X-Pi-Ts + "\n" + X-Pi-Nonce + "\n" + SHA256_HEX(rawBodyBytes)
```

- 中继校验：`|now − ts| <= 120_000 ms`；`(hostId, nonce)` 在 `240 s` 去重缓存中未出现过。
- `POST /v1/hosts` 额外携带 `sigPub`（Base64URL）。中继先校验 `Base32(SHA256(sigPub))[0..26] == X-Pi-Host`，再用 `sigPub` 验签（私钥持有证明，防止抢注）。

| 方法 | 路径 | 语义 |
| --- | --- | --- |
| `POST` | `/v1/hosts` | 幂等注册，返回 `hostId`。已存在返回 `200` |
| `POST` | `/v1/pairings` | 创建 `pending` 路由与 `pairing` 记录。已有 `pending` 配对返回 `409` |
| `PUT` | `/v1/routes/{routeId}` | upsert 路由并置为 `active`，清除过期。路由已 `revoked` 返回 `409`（终态不复活） |
| `DELETE` | `/v1/routes/{routeId}` | 撤销为终态：立即向全部连接发 `{"t":"revoked"}` 并关闭，记录保留 30 天。幂等 |
| `GET` | `/v1/health` | 版本与状态，不含敏感信息 |

#### 路由状态机

| 状态 | 进入条件 | 允许的操作 | 离开条件 |
| --- | --- | --- | --- |
| `pending` | `POST /v1/pairings` | 配对通道 | `PUT` → `active`；`600 s` 未激活 → 删除 |
| `active` | `PUT` | 设备与主机连接 | `DELETE` → `revoked` |
| `revoked` | `DELETE` | 仅对有效令牌返回 `route_revoked` | `30 天` 后硬删除（终态，不可复活） |

- **双层独立撤销**：中继侧 `DELETE` 秒级断开传输；主机侧删除 `remote_devices` 记录，拒绝后续 `IK` 握手。任一层生效即可阻断访问。
- **中继可重建**：主机启动与每次重连后，对本地 `accepted_pending_activation` 与 `active` 路由执行 `PUT`（`revoked` 路由不重放）。中继数据库清空或迁移后，已配对设备在主机上线时自动恢复，无需重新扫码。

---

## 7. 端到端加密会话（Noise）

### 7.1 Prologue（传输绑定）

```text
prologue = UTF8("pi-remote/1") || 0x00 || UTF8(transportKind)
transportKind ∈ { "relay", "direct" }
```

双方必须用相同 `prologue` 初始化 `HandshakeState`。这把传输方式绑进握手哈希，防止中继把直连降级为中继，或替换传输路径。

### 7.2 配对握手：`Noise_XXpsk0_25519_ChaChaPoly_SHA256`

握手载荷保持最小化，业务字段放在握手后的首条加密 RPC（`pair.request`）中：

1. **消息 1（手机 → 主机）**：`-> psk, e`。载荷 `{"v":1}`。
2. **消息 2（主机 → 手机）**：`<- e, ee, s, es`。载荷 `{"v":1}`。
3. **消息 3（手机 → 主机）**：`-> s, se`。载荷 `{"v":1}`。

- 完成后双方得到并验证对方静态公钥，且已证明共同持有 `pskKey`。
- 手动码输错导致 `pskKey` 不一致时，因 `psk0` 在消息 1 即混入对称密钥，主机处理消息 1 时 AEAD 校验即失败并关闭连接，手机提示「配对码不正确或已过期」。

### 7.3 重连握手：`Noise_IK_25519_ChaChaPoly_SHA256`

手机已 pin 主机静态公钥 `hostStatic.pub`：

1. **消息 1（手机 → 主机）**：`-> e, es, s, ss`。载荷 `{"v":1,"caps":[...]}`。`s` 即 `devStatic.pub`，在消息内加密，中继不可见。
   - 不携带时间戳。重放消息 1 无副作用（见不变量 6），时间检查没有安全收益。
2. **主机校验**：解出 `devStatic.pub`，查 `remote_devices`。
   - 设备不存在、已撤销、或与路由不匹配：**静默关闭，不回任何错误帧**。
   - 设备合法：返回消息 2（`<- e, ee, se`，载荷 `{"v":1}`），会话进入 `AWAITING_CONFIRM`，不激活。
3. **首帧确认**：手机完成 `Split()` 后，立即发送首条加密帧（推荐 `status.get`）。主机用 `ee + se` 派生的密钥成功解密后，才提升为 `ready`，更新 `last_seen_at`，联动防休眠，并替换该设备残留的旧会话。首帧解密失败视为致命错误，立即关闭。

### 7.4 传输阶段、填充与 REKEY

- **加密**：Noise `CipherState`（ChaCha20-Poly1305），每方向独立密钥，64 位单调递增 `nonce`。
- **单帧上限**：Noise 密文 ≤ `65,535` 字节（明文 ≤ `65,519`，含 16 字节 Tag）。
- **填充**：加密前加 2 字节 `uint16_be` 实际长度，尾部补 `0x00` 到 `256` 字节整数倍（上限 `65,519`）。**不压缩**，避免压缩长度侧信道。
- **确定性 REKEY**：每个方向发送或接收第 `2^20` 条传输帧后，双方在该精确帧边界同步调用 `CipherState.Rekey()`。不依赖时钟，不会失步。
- **时间维度轮换**：单连接持续满 `1 小时`，客户端主动发起新的 `IK` 重连，获得新的临时密钥（前向保密）。
- **致命错误**：AEAD 失败、nonce 异常、长度非法，立即销毁 `CipherState`，关闭底层 WS，写脱敏审计。

### 7.5 超时与保活

- 握手超时：`10 s`（从 `peer_online` 到首帧确认）。
- 应用层 `ping`：加密通道内每 `20 s` 一次。`60 s` 内无任何合法密文帧即判定断线。

### 7.6 共享包与测试向量

- 位置：`remote/protocol/`，注册进 `pnpm-workspace.yaml`，CJS + ESM 双导出。
- 依赖（版本锁定）：`@noble/curves`、`@noble/ciphers`、`@noble/hashes`。
- 内容：Noise `HandshakeState` 与 `CipherState`（`XXpsk0`、`IK`）、分片帧编解码、填充、RPC 类型、Noise 标准测试向量。CI 在 Node 与浏览器中强制执行。
- 若没有成熟的 JS 实现，按规范自行实现（约 400 行），以测试向量为准。

---

## 8. 应用层协议（RPC 与分片）

### 8.1 分片帧（位于 Noise 填充内）

底层 TCP + TLS + WS + Noise 保证单连接内严格有序、不丢帧。断线恢复由 `epochId + rev` 与幂等提交负责，分片层不引入 ACK 重传状态机。

```text
[1B kind][4B msgId (uint32_be)][2B idx (uint16_be)][2B total (uint16_be)][payload]
kind: 1 = data_chunk, 3 = ping, 4 = pong
```

- 单片 `payload` ≤ `60,000` 字节。加 9 字节头后，填充到 `60,160`（256 的整数倍）。
- 单条逻辑消息上限 `8 MiB`（`total <= 140`）。
- 重组超时：**相邻分片空闲 `15 s`**；单消息总存活 `120 s`（兼容 256 KiB/s 限速下传输 8 MiB）。超时或 `idx` 越界立即丢弃释放缓冲。
- 载荷编码：V1 用 UTF-8 JSON。以后切换 CBOR 时随主协议版本号升级。

### 8.2 RPC 信封

```ts
export type RemoteReq = { t: 'req'; id: string; method: string; params?: unknown };
export type RemoteRes =
  | { t: 'res'; id: string; ok: true; result?: unknown }
  | { t: 'res'; id: string; ok: false; error: { code: RemoteErrorCode; message: string } };
export type RemoteEvt = {
  t: 'evt';
  stream: string;   // 例如 "conv:<id>" 或 "permissions"
  epochId: string;  // 所属 watch 实例（见第 9 节）
  rev: number;      // 该 epoch 内单调递增，从 1 开始
  type: string;
  data: unknown;
};
```

### 8.3 方法与最小 scope

| 方法 | 最小 scope | 说明 |
| --- | --- | --- |
| `status.get` | `read` | 主机名、版本、在线设备数、防休眠状态、当前设备 scopes。也是推荐的首帧确认 |
| `workspace.list` | `read` | 工作区摘要与最近会话概览 |
| `conversation.list` | `read` | 分页会话列表，脱敏 |
| `conversation.snapshot` | `read` | 返回 `{ epochId, rev, state }`：最近消息页、运行状态、待审批、任务进度 |
| `conversation.subscribe` | `read` | `{ convId, epochId?, fromRev? }`，见第 9 节 |
| `conversation.unsubscribe` | `read` | 取消订阅 |
| `conversation.submit` | `write` | `{ convId, clientRequestId, text }`，幂等，带远程来源归属 |
| `conversation.create` | `write` | 在指定工作区新建会话 |
| `conversation.interrupt` | `write` | 中断当前生成 |
| `conversation.continue` | `write` | 从断点或失败处继续 |
| `conversation.setModel` / `setThinking` | `write` | 只接受 `models.list` 返回的值 |
| `models.list` | `read` | 脱敏的模型名与思考档位，不含 provider 凭据或 API Key |
| `permission.list` | `read` | 待审批列表：风险类别、完整命令或路径 |
| `permission.respond` | `approve` | `{ requestId, decision: 'allow_once' \| 'deny' }`，仅限可远程审批的类别 |
| `todos.get` / `subagents.list` / `subagents.transcript` | `read` | 任务清单、子智能体进展与输出 |
| `changes.summary` / `changes.fileDiff` | `read` | 只读差异 |
| `keepAwake.get` / `keepAwake.set` | `control` | 读取或切换防休眠 |
| `device.revokeSelf` | `read` | 设备主动解绑自身 |

### 8.4 错误码

`unauthorized`、`scope_denied`、`not_found`、`conflict`、`busy`、`invalid_params`、`unsupported_method`、`rate_limited`、`host_busy`、`snapshot_required`、`internal`。

未知方法返回 `unsupported_method`，连接不断开，便于新旧版本降级。

---

## 9. 事件同步、幂等与归属

### 9.1 `epochId + rev`

现有 `conversations.cjs` 中的 `entry.revision` 是单次 watch 生命周期内的内存计数器。watch 销毁或应用重启会归零。不改 Pi Durable 内核，用以下规则解决：

- `events.cjs` 为每个会话的 watch 实例生成随机 `epochId`。同一会话的所有订阅者共享同一个 `epochId`。`rev` 在 epoch 内单调递增。
- 每个 epoch 维护环形缓冲，保留最近 `2000` 条事件或 `10 分钟`。
- `conversation.subscribe({ convId, epochId, fromRev })`：
  - `epochId` 与当前一致，且 `fromRev` 在窗口内 → `{ mode: 'replay', epochId, latestRev }`，然后回放 `fromRev + 1 .. latestRev`。
  - `epochId` 缺失或不一致（桌面重启、watch 重建），或 `fromRev` 超出窗口 → `{ mode: 'snapshot_required', epochId, latestRev }`。客户端调用 `snapshot` 后再订阅。
- 客户端只接受同一 `epochId` 下 `rev == lastRev + 1` 的事件。跳号或 `epochId` 变化时，立即 `snapshot`，并清空旧缓冲。

### 9.2 增量合并

- `assistant.delta` 每 `60 ms` 合并为一条事件，`rev` 保持连续。
- 以下事件不合并，立即推送：`assistant.completed`、`run.started`、`run.completed`、`run.failed`、`permission.requested`、`permission.resolved`、`todo.changed`、`turn.diff`。

### 9.3 幂等提交与来源归属

- `conversation.submit` 必须携带 `clientRequestId`（UUID v4）。主机在 `remote_submit_idempotency` 中以 `(device_id, client_request_id)` 去重，保留 `24 小时`。重试直接返回原结果，不重复执行。
- 远程提交带 `origin: { type: 'remote', deviceId, deviceName }`，与桌面输入共用 Pi Durable 提交队列，按到达顺序排队。远程不能绕过队列。
- 桌面端会话顶栏显示 `来自 <设备名>`。设备名按不变量 7 清理后显示。

---

## 10. 授权模型与远程审批

### 10.1 独立 scope

| Scope | 含义 | 新设备默认 |
| --- | --- | --- |
| `read` | 查看工作区、会话、实时流、模型列表、任务、子智能体、Diff、待审批项 | 开启 |
| `write` | 发送、新建、中断、继续、切换模型与思考档位 | 开启 |
| `approve` | 远程处理允许范围内的工具权限确认 | 关闭，需在桌面端对该设备单独开启 |
| `control` | 控制桌面防休眠等宿主级开关 | 关闭，需在桌面端对该设备单独开启 |

scope 变更在桌面端落库后立即生效。`rpc-router.cjs` 每次调用都强制校验，不信任客户端缓存。

### 10.2 风险分级与多端原子审批

`approval.cjs` 直接复用 `permissions/permission-policy.cjs` 的工具与命令分类器（单一事实源，避免桌面与远程口径分裂），把每个确认请求归入以下风险类别：

| 风险类别 | 远程审批策略 |
| --- | --- |
| `read_only` | 允许（设备需已开启 `approve`） |
| `workspace_edit` | 默认禁止。桌面端可对单台设备显式勾选「允许远程审批工作区写入」 |
| `shell`、`network`、`outside_workspace`、`credential`、`mode_change` | **永远禁止远程审批**。手机端只显示「需在桌面端确认」的只读提示 |

**与 `permissions/confirmations.cjs` 的多端原子联动（first-decision-wins）**：
- 在 `confirmations.cjs` 抽出共享的 pending 注册表，并加一次性原子决议锁。
- 桌面先决议：生效，向已订阅的远程设备推送 `permission.resolved`。
- 手机先决议：校验设备 `approve` scope 与风险类别，生效后立即向桌面主窗口发 `pi:confirm-dismissed` 关闭弹窗，并广播 `permission.resolved`。
- 审批卡显示完整命令或完整路径，不截断。`允许一次` 与 `拒绝` 两个按钮等权，都不默认选中。
- 不提供「始终允许」或「记住规则」。不能延长桌面既有超时。超时仍默认拒绝。

### 10.3 永久禁止远程的能力

- 读取或导出保险箱、模型 API Key、SSH 私钥、任何 provider 凭据。
- 修改权限模式，包括从询问提升到完全权限。
- 安装、启用、信任扩展，修改扩展完整性策略。
- 修改任何设备的 scope（设备不能给自己提权）。
- 交互式远程 Shell（V1 不开放）。

---

## 11. 桌面端模块、存储与 UI

### 11.1 模块（`electron/main/domains/remote-control/`）

遵循仓库的垂直领域边界，其他领域只依赖 `index.cjs`。

```text
electron/main/domains/remote-control/
├── index.cjs           # 唯一对外边界（由 electron/main/index.cjs 装配）
├── ipc.cjs             # 渲染进程 IPC（pi:remote-control-*），严格 JSON
├── store.cjs           # SQLite 读写 + safeStorage 访问
├── identity.cjs        # Ed25519/X25519 生成、hostId、指纹格式化
├── noise-session.cjs   # 封装 remote/protocol 的 XXpsk0 / IK 状态机与首帧确认
├── pairing.cjs         # 一次性配对、300 s TTL、60 s 人工确认、孤儿设备标记
├── relay-client.cjs    # WSS 出站、原始字节签名、退避重连、4001 替换处理、PUT 重放
├── direct-listener.cjs # P4：可选直连监听（仅用户自带 wss 域名）
├── rpc-router.cjs      # scope 校验、方法分发、幂等表、失败握手限流
├── events.cjs          # 复用 conversations.cjs 的订阅，epochId + rev 环形缓冲，60 ms 合并
├── approval.cjs        # 接入 confirmations.cjs 原子决议 + permission-policy 风险分级
└── audit.cjs           # 脱敏审计（零明文、零凭据）
```

共享代码：`remote/protocol/`（类型、分片、Noise、测试向量），桌面与 PWA 共用。

### 11.2 生命周期

- **启动**：若远程控制已启用，先 `POST /v1/hosts` 幂等注册，再对本地 `accepted_pending_activation` 与 `active` 路由执行 `PUT`，然后为每条 `active` 路由启动 `relay-client`。
- **会话状态**：`relay-client` 认证成功 → 等 `peer_online` → `IK` → 首帧确认 → `ready` → RPC 与事件。收到 `peer_offline` 立即销毁 Noise 会话，等待下一次 `peer_online`。
- **防休眠**：至少一台设备 `ready` 且 `auto_keep_awake = true` 时，远程控制服务用自身的 `powerSaveBlocker` 断言（`prevent-app-suspension`）保活（`reconcileRemoteKeepAwake`）。全部离线后释放。该链路独立于官方防休眠插件，不读也不改插件会话。

### 11.3 SQLite（经 `studio-db.cjs` 版本化迁移）

| 表 | 核心字段 | 说明 |
| --- | --- | --- |
| `remote_control_settings` | `enabled`、`relay_origin`、`direct_endpoint`、`host_name`、`auto_keep_awake`、`default_scopes_json` | 全局配置 |
| `remote_devices` | `id`（`deviceId`）、`name`、`platform`、`dev_static_pub`、`route_id`、`scopes_json`、`allow_workspace_edit_approve`、`status`（`pending_first_connect` / `active` / `revoked`）、`created_at`、`last_seen_at`、`last_transport` | 设备与权限 |
| `remote_routes` | `route_id`（PK）、`device_id`、`dev_tok_hash`、`state`（`pending_pair` / `accepted_pending_activation` / `active` / `revoked`）、`host_tok_ref` | 路由索引。令牌明文不入此表 |
| `remote_submit_idempotency` | `device_id`、`client_request_id`、`conversation_id`、`result_json`、`created_at` | 24 小时，定期清理 |
| `remote_audit` | `id`、`ts`、`event`、`device_id`、`detail_json` | 无明文，保留 90 天 |

`safeStorage` 键（不入明文 SQLite、日志或渲染进程）：
- `remote_control.host_sig_priv`
- `remote_control.host_static_priv`
- `remote_control.host_tok:<routeId>`

### 11.4 Preload / IPC（`pi:remote-control-*`）

- `remoteControlState()` → `{ status: 'disabled' | 'connecting' | 'online' | 'degraded' | 'error', relayOrigin, relayRttMs, hostId, hostFingerprint, hostName, onlineDeviceCount, config }`
- `remoteControlSetConfig(patch)`、`remoteControlTestRelay(origin)`
- `remoteControlStartPairing({ scopes })` → `{ pairingId, qrUrl, manualCode, hostFingerprint, expiresAt }`
- `remoteControlCancelPairing(pairingId)`、`remoteControlDecidePairing(pairingId, 'allow' | 'deny')`
- `remoteControlListDevices()`、`remoteControlUpdateDevice(id, { name, scopes, allowWorkspaceEditApprove })`、`remoteControlRevokeDevice(id)`、`remoteControlRevokeAll()`
- `remoteControlListAudit({ limit })`、`remoteControlResetHostIdentity()`
- `onRemoteControlEvent(cb)`：状态、配对请求（已清理的设备名、平台、`deviceId` 前 8 位、双方指纹）、设备上下线、远程提交、远程审批。

### 11.5 桌面端 UI（升级 `web/src/features/mobile/`）

沿用设计系统（`palette.css`、`typography.css`、`tokens.css`、`PreferenceGroup`、`SettingsDialog`、`SettingsEmptyState`）。侧栏 `mobile` 分区从占位页升级为 3 个子视图，加 2 处全局联动：

1. **配对与连接（`pairing`）**
   - 顶栏：总开关与中继状态胶囊（`已连接 · 28 ms` / `重连中` / `未启用`）。
   - 双栏：左栏发起配对（新设备初始权限、SVG 二维码、27 字符手动码可复制、5 分钟倒计时、刷新与取消）；右栏展示本机 6 组身份指纹、当前中继、零明文说明。
   - 手机发起配对后弹出确认卡：设备名、平台、`deviceId` 前 8 位、双方 6 组指纹，60 秒倒计时，需人工点击「允许配对」。
2. **已配对设备（`devices`）**
   - 设备卡片：图标、名称、状态（`在线 · 中继 · E2EE 已验证` / `离线` / `未完成首次连接`）、最近活跃时间。
   - Scope 切换。开启 `approve` 或 `workspace_edit` 审批时二次确认。重命名、单台撤销、「全部断开」。
3. **连接与安全（`settings`）**
   - 中继地址：默认国内中继，或自建 `pi-relay` 域名，附连通性检测。
   - 本机显示名、有设备连接时自动防休眠、默认新设备权限。
   - 只读审计（配对、撤销、权限变更、解密失败熔断）。「重置主机身份」为高危操作，需二次确认。
4. **全局联动**
   - **底部状态栏胶囊（`StudioStatusBar`）**：仅远程控制启用时显示。`远程在线 · N 台` / `远程待机` / `中继重连中`，点击直达远程控制面板。
   - **会话来源标签**：远程提交时，会话顶栏显示 `来自 <设备名>`。

---

## 12. 中继服务端（`pi-relay`）

### 12.1 实现与网络边界

- Go 1.22+，单个静态二进制，放在 `remote/relay/`，由部署脚本发布。
- `pi-relay` 只监听 `127.0.0.1:8787`。Caddy 监听 `80/443`，负责自动证书、HTTP → HTTPS 重定向，并反代 `/v1/*`。
- Caddy 反代配置必须覆盖客户端 IP 头：`header_up X-Forwarded-For {remote_host}`。
- **中继客户端 IP 取法**：只有来自回环地址（即 Caddy）的请求才读取 `X-Forwarded-For`，并取其最右侧的值（由 Caddy 覆盖写入，客户端无法伪造）。若不这样做，所有请求都会共享 `127.0.0.1` 这一个限流桶，限流形同虚设。
- Caddy 访问日志格式中去掉 `remote_ip` 字段，只保留状态码与路径前缀，保留 `7 天`。
- 存储：SQLite（WAL）保存路由与配对哈希；WS 连接与限流窗口仅在内存中。
- V1 单节点。P4 如需水平扩展，按 `routeId` 前缀一致性分片到无共享节点。

### 12.2 数据表

| 表 | 字段 |
| --- | --- |
| `hosts` | `host_id`（PK）、`sig_pub`、`created_at` |
| `routes` | `route_id`（PK）、`host_id`、`host_tok_hash`、`dev_tok_hash`、`state`（`pending` / `active` / `revoked`）、`expires_at`（仅 `pending`）、`created_at`、`revoked_at` |
| `pairings` | `pairing_id`（PK）、`proof_hash`（UNIQUE）、`route_id`、`expires_at`、`consumed` |

- 不存业务内容、设备名、用户 IP。
- `revoked` 路由保留 30 天后硬删除。过期的 `pending` 路由和 `pairings` 由每分钟的清理任务删除。

### 12.3 日志与部署

- 结构化日志只记：时间、事件名、`routeId` 前 8 位（或其哈希）、错误码、转发字节数。**绝不记录令牌、明文或客户端 IP**。
- 服务器基线：国内云 2 核 4 GB，带宽 5 Mbps 起，已备案域名，防火墙只开放 `443`，SSH 限制来源 IP，`systemd` 托管。
- 容量参考：单路流式约 `10 KB/s`。每 `1 Mbps` 约支撑 `12` 路并发流式，`5 Mbps` 约 `60` 路。空闲长连接几乎不占带宽，主要消耗内存。

---

## 13. PWA 客户端（`mobile-web/`）

### 13.1 交付与安全头

- 独立域名，如 `https://app.<domain>`，与中继 `https://relay.<domain>` 严格不同源。
- 构建产物使用内容哈希文件名，输出 SRI 与发布清单。
- 响应头：
  - `Content-Security-Policy`: `default-src 'self'; script-src 'self'; connect-src 'self' wss:; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'`
  - `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`
  - **`connect-src` 为何使用 `wss:`**：用户可以自建中继，也可以配置自带域名的直连端点，这些地址在部署时无法枚举。连接的内容全部经 Noise 认证和加密，因此 `wss:` 不会暴露明文；真正的防线是 `script-src 'self'` 的严格限制。
- Service Worker 只缓存带哈希的静态资源，绝不缓存会话数据、API 响应或凭据。

### 13.2 本地密钥存储

- `devStatic.priv` 与 `devTok` 存入 IndexedDB，由另一把存于 IndexedDB 的不可导出（`extractable: false`）WebCrypto AES-GCM 密钥包裹。
- 边界：防磁盘取证与系统备份导出。不防同源 XSS，XSS 在页面运行期间可以使用密钥（见第 2.1 节）。
- 严禁用 `localStorage` 或 `sessionStorage` 存放任何私钥或令牌。

### 13.3 页面

1. **配对（`/pair`）**：
   - 扫码（需要相机权限），或输入 27 字符手动码。读取 URL fragment 后立即擦除。
   - **微信内置浏览器（`MicroMessenger`）**：给出明确引导，要求在系统浏览器中打开并添加到主屏幕，避免微信内存储被清理后频繁掉配对。
   - 显示主机名与双方 6 组指纹，等待桌面确认。
2. **主机列表**：已配对电脑，显示在线、离线、身份变更告警，支持切换。
3. **会话列表**：按工作区分组，运行中会话带状态标，支持下拉刷新与新建。
4. **会话页**：流式 Markdown（代码块横向滚动）、输入栏（发送、排队、中断、模型与思考强度）、顶部抽屉（任务、子智能体、本轮 Diff）。
5. **审批浮层**：仅当设备拥有 `approve` 且风险类别允许时出现。显示完整命令或路径。`允许一次` 与 `拒绝` 无默认焦点。高危类别只显示「需在桌面端确认」。
6. **设置**：只读查看当前 scope，忘记此电脑，版本与协议信息。

### 13.4 生命周期与断线恢复

- 切后台或锁屏不承诺保活。回到前台立即 `Noise_IK` 重连，并携带 `(epochId, lastRev)` 执行 `conversation.subscribe`。
- 监听 `online` / `offline` 与 WS 关闭。退避：`0.5 s` 起，倍增，上限 `30 s`，抖动 `±20%`。

---

## 14. 失败模式与恢复

| 场景 | 系统行为 |
| --- | --- |
| 中继短暂不可用 | 双端指数退避重连，UI 显示离线。内容不经过中继，零丢失 |
| 中继数据库丢失 | 主机启动或重连时 `PUT` 重放本地路由即恢复。未完成的配对需要重新扫码 |
| 主机休眠或断网 | 中继发 `peer_offline`，手机显示离线。主机唤醒后重连，手机自动 `IK` 恢复 |
| 手机锁屏，或 Wi-Fi ↔ 5G 切换 | 旧半开 WS 被 `4001` 替换。对端收到 `peer_offline` → `peer_online` 后干净重置 Noise，完成 `IK` 与 `fromRev` 恢复 |
| 替换风暴（持有 `devTok` 的人反复踢人） | 每路由每分钟最多 `10` 次替换，超限拒绝。撤销设备可彻底解决 |
| 事件跳号或 `epochId` 变化 | 客户端 `snapshot` 重建基线，不依赖主机无限缓存 |
| 提交超时 | 同一 `clientRequestId` 重试，主机 24 小时幂等表保证只执行一次 |
| 设备被撤销 | 中继返回 `revoked` 并断开；主机拒绝 `IK`；手机清除该主机记录并提示已被移除 |
| 接受后手机未收到结果 | 设备标记「未完成首次连接」，用户可在桌面端移除 |
| `PUT` 激活失败 | 路由保持 `accepted_pending_activation`，主机重试。设备收到 `route_pending` 后退避 |
| 主机身份被重置 | 手机 `IK` 因 pin 不符失败，提示「电脑身份已变化，请重新配对」，不自动信任 |
| AEAD 解密失败 | 致命。立即销毁会话，关闭 WS，写脱敏审计 |
| 时钟偏差 | 只影响控制 API 的 `X-Pi-Ts`（允许 `±120 s`）。Noise 不依赖时钟 |
| 配对过期或取消 | 删除 `pairing` 记录与内存中的 `S`，手机提示重新扫码 |
| 伪造 `X-Forwarded-For` | 中继只信任回环代理的最右侧值，伪造无效 |

---

## 15. 测试与验收

### 15.1 必测项（P1–P3 自动化）

- **Noise 标准测试向量**：`XXpsk0` 与 `IK` 的官方向量，在 Node 与浏览器（Chromium、WebKit）上全部通过。
- **跨端互通**：Node 与浏览器互相握手、填充、分片；`2^20` 帧边界 `Rekey()` 往返通过。
- **安全负例**：
  - 篡改任一握手字节：握手失败。
  - `pskKey` 错误：握手失败并关闭。
  - 重放 `IK` 消息 1：不得触发 `ready`、踢旧会话、写 `last_seen_at`、拉起防休眠。
  - 未注册或已撤销设备公钥：静默断开，无信息泄露。
  - 主机公钥与 pin 不符：客户端拒绝。
  - 篡改 `prologue`（传输降级）：握手失败。
  - 任一传输帧解密失败：立即关闭并写审计。
  - 远程请求尝试修改权限模式、修改 scope、读取密钥、审批 `shell` 等高危类别：全部拒绝。
- **中继鉴权**：
  - 不存在的路由与错误令牌统一返回 `bad_auth`，不泄露路由是否存在。
  - `revoked` 路由仅对持有有效令牌者返回 `route_revoked`。
  - `PUT` 对 `revoked` 路由返回 `409`；撤销后不能复活。
  - 伪造 XFF：从非回环地址直接连接时，`X-Forwarded-For` 被忽略；经 Caddy 时，限流按最右侧真实 IP 计算。
- **配对与撤销**：二维码与手动码全链路；过期、二次使用、并发第二台 `pair-device` 均拒绝；拒绝后 `pending` 路由清除；撤销后 1 秒内双层断连。
- **孤儿与重放**：`pair.accepted` 丢失后设备标记「未完成首次连接」；`PUT` 失败后主机重启能恢复激活。
- **切网与同步**：Wi-Fi → 5G 半开替换（`4001`）不产生误报解密失败；替换风暴被限流；跳号与 `epochId` 变化触发 `snapshot`，合并无重复、无遗漏（属性测试）；同一 `clientRequestId` 重试只执行一次；多端并发审批 first-decision-wins。
- **字符串清理**：设备名含控制字符、双向排版字符、超长字符串时，显示正确截断，不改变布局，不产生伪造文本。
- **分片与容灾**：`8 MiB` 消息在限速下完整往返；分片空闲超时回收；删库后主机重放恢复；超大 WS 帧关闭连接；帧解析器与 JSON 解析器模糊测试不崩溃，不泄露内部堆栈。
- **CSP**：构建产物中不出现 inline script 与第三方脚本。

### 15.2 性能与安全门禁（P1 结束前必须达标）

- **内存**：`pi-relay` 在 2 核 4 GB 上保持 `1000` 个空闲路由 30 分钟，RSS 增长 `< 200 MB`。
- **吞吐**：`50` 路以 `10 KB/s` 流式转发（约 `4 Mbps`），CPU `< 50%`，`rev` 检测零丢包。
- **延迟**：同城移动网络，单条 `assistant.delta` 端到端 P95 `< 300 ms`。
- **安全**：协议代码由非作者交叉审查。单测断言桌面与中继日志不含令牌与明文。依赖版本锁定，无高危漏洞。

---

## 16. 分阶段实施

```mermaid
flowchart LR
  P1["P1 协议与中继底座 (remote-protocol + pi-relay + 核心测试)"]
  P2["P2 完整会话与弱网同步 (全量 RPC + epochId/rev + 幂等)"]
  P3["P3 审批、桌面 UI 与 PWA (原子审批 + MobileCanvas + PWA)"]
  P4["P4 直连与原生演进 (wss 直连竞速 + 原生局域网 + 分片)"]
  P1 --> P2 --> P3 --> P4
```

- **P1（协议与中继，无正式 UI）**
  - `remote/protocol/`：`XXpsk0` / `IK`、分片、填充、测试向量。
  - `pi-relay`：Go 二进制、Caddy 配置（含 `header_up`）、原始字节验签、路由状态机、`4001` 替换。
  - `remote-control` 核心：`identity`、`store`、`noise-session`、`pairing`、`relay-client`。
  - 最小 RPC：`status.get`、`conversation.list/snapshot/subscribe/submit`。
  - 验收：第 15.1 节协议与安全负例全部通过，第 15.2 节门禁达标。
- **P2（完整会话与弱网同步）**
  - 补全 `create`、`interrupt`、`continue`、`setModel`、`setThinking`、`models.list`、`todos`、`subagents`、`changes`、`keepAwake`。
  - `epochId + rev` 环形缓冲、`60 ms` 合并、24 小时幂等表、「来自设备」标记。
- **P3（审批、桌面 UI、完整 PWA）**
  - `confirmations.cjs` 多端原子决议，接入 `permission-policy.cjs` 风险分级与 `permission.list/respond`。
  - `web/src/features/mobile/` 全部页面，`StudioStatusBar` 胶囊。
  - `mobile-web/` 全部页面、微信引导、CSP / SRI 构建与国内部署。
- **P4（直连与原生）**
  - 用户自带 `wss://` 直连端点，与中继竞速回退。
  - 原生 App 开放局域网直连。中继按 `routeId` 前缀分片。
- **V5（单独立项）**
  - 评估 Web Push best-effort（载荷不含明文，只提示「有待审批」）与厂商推送。不纳入 V1 承诺。

---

## 17. 默认参数速查

| 参数 | 默认值 |
| --- | --- |
| 配对有效期 / 人工确认超时 / 并发 pending 配对 | `300 s` / `60 s` / `1` |
| `pending` 路由过期 | `600 s`（未被 `PUT` 激活即删除） |
| 握手超时 / 应用层 `ping` / 断线判定 | `10 s` / `20 s` / `60 s` |
| 重连退避 | `0.5 s` 起倍增，上限 `30 s`，抖动 `±20%` |
| WS 单帧上限 / 分片载荷 / 逻辑消息上限 | `128 KiB` / `60,000 B` / `8 MiB` |
| 分片空闲超时 / 分片总上限 | `15 s` / `120 s` |
| 填充桶 / REKEY / 定期 `IK` 重连 | `256 B` / 每方向 `2^20` 帧 / `1 小时` |
| 单路由速率 / 替换频率 | `256 KiB/s`（突发 `1 MiB`）/ `10` 次/分钟 |
| 单 IP WS 并发 / 未认证并发 / 认证超时 | `200` / `20` / `10 s` |
| 桌面端失败握手阈值 | `30` 次/分钟 → 暂停路由 `60 s` |
| 单主机最大 active 路由 | `10` |
| 控制 API 限流 / 时间窗偏差 | 主机 `30/min`、IP `60/min`、注册 `20/IP/天` / `±120 s` |
| 事件环形缓冲 / 提交幂等窗 | `2000` 条或 `10 分钟` / `24 小时` |
| 手动码 | `27` 字符（26 数据 + 1 Crockford mod-37 校验） |
| 设备名展示长度 | `32` 字符 |
| 桌面审计保留 / 中继撤销保留 | `90 天` / `30 天` |

---

## 18. 修订记录（相对上一版）

1. **手动码长度统一**：修正上一版「26 位」与「26 + 校验符」矛盾，统一为 27 字符（26 数据字符 + 1 Crockford mod-37 校验符）。
2. **限流 IP 来源修正**：中继只监听回环地址，改为只信任 Caddy，取最右侧 `X-Forwarded-For`，并要求 Caddy 用 `header_up` 覆盖写入。
3. **孤儿设备**：补充「接受后手机未收到结果」的 `pending_first_connect` 状态与手动移除路径。
4. **路由生命周期**：补充 `pending` / `active` / `revoked` 状态机；`pending` 设 `600 s` 过期，`revoked` 为终态且 `PUT` 返回 `409`。
5. **`PUT` 失败恢复**：新增 `accepted_pending_activation` 状态，主机启动与重连时自动重放。
6. **配对消耗规则**：明确 `pairing` 记录在配对通道关闭时即删除，与路由激活解耦。
7. **鉴权校验顺序**：先验令牌、后看状态，避免泄露路由是否存在，且 `route_revoked` 只对持有有效令牌者可见。
8. **替换风暴限流**：补充每路由每分钟最多 `10` 次替换，防止持有 `devTok` 的人反复踢人。
9. **CSP 修正**：`connect-src` 改为 `'self' wss:`，适配自建中继与用户直连端点。
10. **`IK` 去掉时间戳**：消息 1 去除无安全收益的 `ts`，改为携带能力集 `caps`。
11. **字符串清理**：补充设备名等对端元信息字符串的清理规则（不变量 7），防止伪造文本与布局破坏。
12. **`epochId` 语义**：明确为会话 watch 实例级别，所有订阅者共享。
13. **Caddy 日志**：去掉 `remote_ip` 字段，与「不记录客户端 IP」的承诺保持一致。
14. **测试补充**：新增 XFF 伪造、`revoked` 终态、孤儿设备、`PUT` 失败恢复、字符串清理、CSP 静态检查，并修正 `XXpsk0` 在消息 1 即触发 AEAD 校验失败的描述。
