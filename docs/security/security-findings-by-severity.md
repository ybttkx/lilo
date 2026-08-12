# Security Findings — 依严重程度排序

> 汇整自 `security-review-checklist.md`、`security-architecture.md`、`media-and-attachment-security.md`、`security-assumptions-and-out-of-scope.md` 的所有扫描项目。

---

## 🔴 Critical（严重）

| # | 项目 | 来源 | 说明 |
|---|------|------|------|
| ~~C-1~~ | ~~Account token 明文储存~~ | `security-review-checklist.md` §4.3 | ✅ Phase 1 已修复：新增 `account_token_hash` 栏位，双模式验证（hash 优先 + 明文 fallback + 自动回填），新帐号直接写 hash |
| ~~C-2~~ | ~~Debug endpoints 未停用~~ | `security-review-checklist.md` §4.3 | ✅ 已修复：透过 `ENABLE_DEBUG_ENDPOINTS` 环境变数控制，生产环境预设 `false` 回传 404（`wrangler.toml`、`worker.js`） |
| ~~C-3~~ | ~~无 CSRF token 验证~~ | `security-review-checklist.md` §4.3 | ⬇️ 降级为 Low：系统不使用 cookie 认证（token 透过 header 传送），传统 CSRF 不成立 |
| C-4 | Send-side ratchet 停用 | `security-review-checklist.md` §2.2, `security-architecture.md` §10 | `dr.js:357-364` 中 send-side ratchet 更新被注解，`myRatchetPriv`/`myRatchetPub` 不在发送时轮替，削弱前向保密性 |

## 🟠 High（高）

| # | 项目 | 来源 | 状态 | 说明 |
|---|------|------|------|------|
| ~~H-1~~ | ~~自订 JWT 验证（未使用标准函式库）~~ | `security-architecture.md` §10 | ✅ 已修复（H-2 升级） | Phase 1：抽取共用 `jwt.js` 模组。**Phase 2（H-2 升级）**：全面迁移至 `jose` 套件（panva/jose，经审计、零依赖、Web Crypto 原生）。HS256（WS token）使用 `SignJWT` / `jwtVerify`（constant-time 验证 + 严格 `algorithms: ['HS256']`）。RS256（Voucher token）使用 `importSPKI` + `jwtVerify`（严格 `algorithms: ['RS256']` + `exp` 验证 + 30 秒 clockTolerance）。同步修复：P0 `verifyJwtRS256` 未验证 `exp`、P0 未检查 `alg`（演算法混淆风险）、P1 签章字串比对非 constant-time。移除 worker.js 中所有重复的手工 JWT helper。 |
| ~~H-2~~ | ~~Debug 日志输出金钥杂凑~~ | `security-architecture.md` §10 | ✅ 已修复（H-2 强化） | Phase 1：移除 `dr.js` 中所有 `hashPrefix()` 输出。**Phase 2（H-2 强化）**：全面清理 debug 日志安全问题 — (1) `debug-flags.js` 所有开关预设 `false`（不再依赖 `!_PROD`）(2) `dr-session.js` 移除金钥存在状态（hasRk/hasCkS/hasCkR）和计数器值（Ns/Nr）的日志输出 (3) 移除 `navigator.webdriver` 自动启用详细日志（防止 Selenium 环境泄露）(4) `hybrid-flow.js` DEBUG.drVerbose 改为 false (5) `entry-fetch.js` FETCH_LOG_ENABLED 改为 false (6) `worker.js` logMessageKeyVault 仅输出安全栏位 (7) `contacts.js` 移除 MK 状态和联络人资料明文日志 (8) `login-flow.js` deviceId 截断为前 8 字元 (9) `contact-secrets.js` 移除 webdriver 自动启用 |
| ~~H-3~~ | ~~Debug 页面 / SDM 模拟器生产环境可存取~~ | `security-assumptions-and-out-of-scope.md` §6 | ✅ 已修复 | 三层防护：(1) `ENABLE_DEBUG_PAGES` 环境变数 → 生产回传 404 (2) IP 白名单 (3) `__PRODUCTION__` build flag 关闭 debug switches |
| ~~H-4~~ | ~~Error messages 泄漏内部状态~~ | `security-review-checklist.md` §4.3 | ✅ 已修复 | 移除 `Replay` 回应的 `lastCtr` 和 `CounterTooLow` 回应的 `maxCounter`/`details` 栏位 |
| ~~H-5~~ | ~~MK 泄漏影响所有媒体~~ | `media-and-attachment-security.md` §7.2 | ⬇️ 降级为 Low | E2EE 零知识架构固有限制：媒体需支援跨装置历史下载，需持久金钥；MK 泄漏前提需终端入侵或暴力破解 Argon2id |

## 🟡 Medium（中）

| # | 项目 | 来源 | 说明 |
|---|------|------|------|
| ~~M-1~~ | ~~Rate limiting 非分散式~~ | `security-review-checklist.md` §4.3 | ✅ 已修复：新增 `RateLimiter` Durable Object，提供跨 isolate 分散式限流；全域 IP 限流 (120/min) + 认证端点 (10/min) + prekey (20/min) + 讯息发送 (60/min) + pairing code (3/30s) |
| ~~M-2~~ | ~~Media chunk 加密无 AAD~~ | `security-review-checklist.md` §5.1, `media-and-attachment-security.md` §7.2 | ⬇️ 降级为 Low：攻击前提需同时拥有 MK + R2 存取权，chunk 重排仅影响单一媒体完整性，不泄漏新资料 |
| ~~M-3~~ | ~~Manifest 无独立签章~~ | `security-review-checklist.md` §5.2, `security-architecture.md` §10 | ⬇️ 降级为 Low：GCM auth tag 已提供完整性与认证保证，额外签章需三重前提（MK 泄漏 + R2 存取 + DR 突破）才有价值 |
| ~~M-4~~ | ~~AEAD 操作普遍缺少 AAD~~ | `security-architecture.md` §10 | ✅ 已修复：所有 AES-GCM 操作加入 `additionalData`（info tag / 用途标识），新资料使用 `v:2` 格式标记，解密时依版本判断是否验证 AAD（向下相容 v1 legacy） |
| ~~M-5~~ | ~~IV 重用风险~~ | `security-architecture.md` §10 | ⬇️ 降级为 Low：大部分操作使用 per-object HKDF salt 衍生独立金钥，IV 碰撞不影响安全性（不同 key）；少数固定 salt 操作（contact-share、contact-blob）碰撞机率 < 10⁻²⁰ |
| ~~M-6~~ | ~~Invite Dropbox 硬编码 salt~~ | `security-architecture.md` §10 | ✅ 已修复：改为每次 seal 产生 16-byte random salt，存入 envelope `salt_b64`；旧 envelope 向下相容（fallback 旧 salt） |
| ~~M-7~~ | ~~Call key 使用零 salt~~ | `security-architecture.md` §10 | ✅ 已修复：CMK 512-bit 输出拆分为 key (256-bit) + subSalt (256-bit)，子金钥衍生使用 subSalt 取代零 salt |
| ~~M-8~~ | ~~Epoch 轮换机制待确认~~ | `security-review-checklist.md` §6.2 | ✅ 已修复：caller 每 1 分钟自动递增 epoch 并重新衍生金钥（`key-manager.js`），透过 `call-rekey` 信号传送新 envelope 给 peer；`createEncryptionTransform` 动态侦测 epoch 变更并即时切换加密金钥 |
| ~~M-9~~ | ~~InsertableStreams 不支援时的 fallback~~ | `security-review-checklist.md` §6.2 | ✅ 已修复：本地或对端不支援 InsertableStreams 时拒绝建立通话（`failCall`），不允许静默降级为未加密通话 |
| ~~M-10~~ | ~~CSP headers 设定待确认~~ | `security-review-checklist.md` §9 | ✅ Phase 1 已修复：新增 CSP header，白名单限制 script-src (`'self'` + `'wasm-unsafe-eval'` + 3 CDN + `blob:`)、禁止 frame/object、加入 `X-Frame-Options: DENY` 等安全 headers；Phase 2 待移除 `'unsafe-inline'` |
| ~~M-11~~ | ~~CORS 设定待确认~~ | `security-review-checklist.md` §9 | ✅ 已修复：Pages Function 从 origin reflection 改为白名单比对（`CORS_ALLOWED_ORIGINS`）；Data Worker 设定 `CORS_ORIGINS` 环境变数限制允许的 origin；明确列举 allow-headers 取代 `*` |
| ~~M-12~~ | ~~HTTP API rate limiting 待确认~~ | `security-review-checklist.md` §9 | ✅ 已修复：与 M-1 共同处理，全域 IP 限流覆盖所有 API 端点 |

## 🟢 Low（低）

| # | 项目 | 来源 | 说明 |
|---|------|------|------|
| L-1 | JavaScript GC 不保证立即清除金钥 | `security-review-checklist.md` §3.3 | 记忆体中金钥可能在 GC 周期内残留 |
| ~~L-2~~ | ~~`localStorage` contactSecrets-v2 登出时是否清除~~ | `security-review-checklist.md` §3.3 | ✅ 已确认/修复：`secureLogout()` 已有 `localStorage.clear()`；`app-ui.js` 的 `onLogout()` 修正为清除所有非 SIM localStorage key（原仅清除 `env_v1:*`） |
| L-3 | 社交图谱可见（持续缓解中） | `security-review-checklist.md` §7 | `conversation_acl` 明文储存，伺服器可见对话参与者。**Phase 0-A**：`contacts` 表 `peer_digest` → HMAC `slot_id`。**Phase 0-B**：`role` 不再写入明文（NULL）、`receiver_device_id` 停止写入、`contacts.updated_at` 截断至每日精度。**Phase 0-C**：`push_subscriptions.user_agent` 改为短标签，移除装置指纹 |
| L-4 | 通讯时间可见 | `security-review-checklist.md` §7 | Timestamp 明文，伺服器可见通讯时间 |
| L-5 | 讯息大小可推知 | `security-review-checklist.md` §7 | 无 padding 机制，讯息密文大小可推知明文长度 |
| L-6 | 在线状态可推知 | `security-review-checklist.md` §7 | WebSocket/presence 机制暴露使用者在线状态 |
| L-7 | P2P 连线可能暴露 IP | `security-review-checklist.md` §6.3 | ICE candidate 类型未限制为 relay only |
| L-8 | Chunk 大小泄漏明文大小 | `media-and-attachment-security.md` §7.2 | GCM overhead 固定 16 bytes，密文大小可推知明文 |
| L-9 | 上传时序可推知通讯行为 | `media-and-attachment-security.md` §7.2 | R2 写入时间与讯息时间可关联 |
| ~~L-10~~ | ~~头像加密待确认~~ | `media-and-attachment-security.md` §7.2 | ✅ 已确认：头像使用 AES-256-GCM + HKDF(MK, random_salt) 加密后上传 R2（`.enc`），下载后解密为 `blob:` URL 显示，与一般媒体相同加密流程 |
| L-11 | Cloudflare 日志是否记录 API request body | `security-review-checklist.md` §11 | 第三方基础设施可能保留请求内容 |
| ~~L-12~~ | ~~Debug 日志生产环境是否停用~~ | `security-review-checklist.md` §9 | ✅ 已修复：`__PRODUCTION__` build flag 在生产环境关闭所有 debug switches |
| L-14 | 无 CSRF token 验证（由 C-3 降级） | `security-review-checklist.md` §4.3 | 系统不使用 cookie 认证，传统 CSRF 不成立；可选加 `Origin` header 验证作为纵深防御 |
| L-15 | MK 泄漏影响所有媒体（由 H-5 降级） | `media-and-attachment-security.md` §7.2 | E2EE 架构固有限制：媒体需持久金钥支援历史下载，MK 泄漏前提需终端入侵或暴力破解 Argon2id |
| L-13 | D1/R2 资料残留无 TTL 清理 | `security-review-checklist.md` §11 | 讯息和媒体无自动清理机制 |
| ~~L-16~~ | ~~Media chunk 加密无 AAD（由 M-2 降级）~~ | `security-review-checklist.md` §5.1 | ✅ 已由 M-4 修复：所有 AES-GCM 操作已加入 AAD（info tag 作为 `additionalData`），v2 格式向下相容 v1 legacy |
| L-17 | Manifest 无独立签章（由 M-3 降级） | `security-review-checklist.md` §5.2 | GCM auth tag 已提供完整性保证，额外签章需三重前提才有实际价值 |
| L-18 | IV 重用风险（由 M-5 降级） | `security-architecture.md` §10 | per-object HKDF salt 确保每次加密独立金钥，(key, IV) pair 不重复；固定 salt 操作碰撞机率 < 10⁻²⁰ |

---

## 统计摘要

| 严重程度 | 总数 | 已修复 | 降级 | 待处理 |
|----------|------|--------|------|--------|
| 🔴 Critical | 4 | 2 | 1 (→Low) | 1 |
| 🟠 High | 5 | 5 | 1 (→Low) | 0 |
| 🟡 Medium | 12 | 9 | 3 (→Low) | 0 |
| 🟢 Low | 13+5 | 4 | — | 14 |
| **总计** | **36** | **20** | **5** | **13** |

## 已通过项目（已修复/确认安全）

以下为 checklist 中已确认通过的项目：

- ✅ TOFU：首次 X3DH 储存 peer Identity Key，后续侦测 key 变更（`contact-secrets.js`）
- ✅ Safety Number：双方可透过 60 位数字指纹带外验证身份（`safety-number.js`）
- ✅ Identity Key 变更时触发 `dr:identity-key-changed` 事件（`dr-session.js`）
- ✅ WebSocket 讯息大小限制（Signal: 16KB, SDP: 64KB）
- ✅ Ephemeral buffer 限制（50 messages, 5 min TTL）
- ✅ SQL injection 防护 — 全部 358 处使用 parameterized queries
- ✅ 输入正规化：account_digest、conversation_id 等
- ✅ 讯息 counter 严格递增（server-side 检查）
- ✅ GitHub Actions secrets 不透过 echo 传入
- ✅ DR 状态并发已有 `enqueueDrSessionOp()` 序列化机制
- ✅ **C-1**：Account token hash 储存（Phase 1：双模式验证 + 自动回填）
- ✅ **C-2**：Debug endpoints 透过 `ENABLE_DEBUG_ENDPOINTS` 环境变数控制，生产环境回传 404
- ✅ **H-1**：JWT 验证全面迁移至 `jose` 套件 — HS256 使用 `SignJWT`/`jwtVerify`（constant-time + 严格 alg 白名单），RS256 使用 `importSPKI`+`jwtVerify`（含 `exp` 验证 + alg confusion 防护）。移除所有手工 JWT helper
- ✅ **H-2**：全面清理 debug 日志安全问题 — `debug-flags.js` 所有开关预设 false、`dr-session.js` 移除金钥状态/计数器日志、移除 `navigator.webdriver` 自动启用、`worker.js` vault 日志仅输出安全栏位、`contacts.js`/`login-flow.js` 敏感资料截断/移除
- ✅ **H-3**：Debug 页面三层防护（env gate + IP 白名单 + `__PRODUCTION__` build flag）
- ✅ **H-4**：移除错误回应中的内部状态栏位（`lastCtr`、`maxCounter`）
- ✅ **M-6**：Invite Dropbox 改用 per-envelope 16-byte random salt（向下相容旧 envelope）
- ✅ **M-7**：Call key 子金钥衍生改用 CMK 拆分的 subSalt 取代零 salt
- ✅ **M-9**：不支援 InsertableStreams 时拒绝通话，防止静默降级为未加密通话
- ✅ **M-1/M-12**：新增 `RateLimiter` Durable Object 分散式限流，覆盖全域 IP、认证、prekey、讯息发送、pairing code
- ✅ **M-10**：Phase 1 CSP — 白名单 script-src（含 `'wasm-unsafe-eval'` 支援 Argon2 WASM）、禁止 frame/object、加入安全 headers（X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy）
- ✅ **M-4**：所有 AES-GCM 操作加入 AAD — `aead.js`（info tag）、`invite-dropbox.js`、`context.js`、`contact-share.js`、`kdf.js`（`sentry/mk-wrap`）、`contacts.js`（`contact-storage-v1`）；v2 格式向下相容 v1 legacy
- ✅ **M-8**：Epoch 轮换实作 — caller 每 1 分钟自动递增 epoch 重新衍生金钥，透过 `call-rekey` 信号同步 peer，`InsertableStreams` transform 动态切换加密金钥
- ✅ **M-11**：CORS 白名单限制 — Pages Function 改用 `CORS_ALLOWED_ORIGINS` 白名单取代 origin reflection；Data Worker 启用 `CORS_ORIGINS` 环境变数；明确列举 allow-headers
- ✅ **L-2**：登出时清除所有 localStorage — `secureLogout()` 已有 `localStorage.clear()`，`app-ui.js` `onLogout()` 修正为清除所有非 SIM key
- ✅ **L-10**：头像已确认使用 AES-256-GCM + HKDF(MK, random_salt) 加密上传，与一般媒体相同加密流程
- ✅ **L-12**：Debug flags 在生产环境建置时强制关闭
- ✅ **L-16**：Media chunk AAD 已由 M-4 统一修复（所有 AES-GCM 加入 info tag 作为 additionalData）
- ✅ **密码学原语函式库**：TweetNaCl + 手刻 ed2curve（~230 行 curve25519 有限域算术）已全面替换为 `libsodium-wrappers-sumo`（经 Cure53、Paragon Initiative 等多家安全公司审计）。Ed25519→X25519 转换改用 libsodium 内建 `crypto_sign_ed25519_pk_to_curve25519()`，`libs/nacl-fast.min.js` 已删除
