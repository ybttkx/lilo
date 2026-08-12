# Security Review Checklist

> 供内部或第三方安全审计使用的逐项检查清单。所有项目均可回溯至具体程式码。

## 1. 密码学原语

### 1.1 对称加密

- [ ] AES-256-GCM 金钥长度为 256 bit（`dr.js`, `aead.js`）
- [ ] IV 长度为 96 bit（12 bytes）且每次加密独立随机产生（`dr.js:450`, `aead.js:115-120`）
- [ ] 同一金钥下 IV 不重复（依赖 CSPRNG 随机性）
- [ ] GCM authentication tag 正确验证（WebCrypto API 自动处理）
- [ ] 解密失败时不泄漏明文（`dr.js` 安全政策第 1 条）

### 1.2 金钥衍生

- [ ] HKDF-SHA256 正确使用 salt 和 info（`dr.js:67-81`）
- [ ] Root Key 衍生：`hkdfBytes(rk||dhOut, 'dr-rk', 'root', 64)`（`dr.js:84`）
- [ ] Chain Key 衍生：`hkdfBytes(ck, 'dr-ck', 'chain', 64)`（`dr.js:88`）
- [ ] X3DH SK 衍生：`hkdfBytes(DH1||DH2||DH3||DH4, 'x3dh-salt', 'x3dh-root', 64)`
- [ ] Info tag 白名单限制在 `aead.js:33-42` 中的 8 个合法值
- [ ] 不同用途的金钥使用不同 info tag（防止 domain separation failure）

### 1.3 Argon2id

- [ ] 参数：m=64MiB, t=3, p=1（`kdf.js`）
- [ ] Salt 为 16 bytes random（`kdf.js`）
- [ ] 输出用于 AES-256 金钥
- [ ] 低端装置效能可接受

### 1.4 非对称加密

- [x] Ed25519 金钥产生使用 `sodium.crypto_sign_keypair()`（libsodium-wrappers-sumo，经审计）（`prekeys.js`）
- [x] X25519 金钥产生使用 `sodium.crypto_box_keypair()`（libsodium-wrappers-sumo，经审计）（`prekeys.js`）
- [x] Ed25519→X25519 转换使用 `sodium.crypto_sign_ed25519_pk_to_curve25519()` / `crypto_sign_ed25519_sk_to_curve25519()`（libsodium 内建，取代自订 field arithmetic）
- [x] X25519 clamping 由 libsodium 内部处理（~~自订 `ed2curve.js` 手刻 clamping 已移除~~）
- [ ] SPK 签章验证在 X3DH initiator 端执行
- [x] TOFU：首次 X3DH 储存 peer Identity Key，后续侦测 key 变更（`contact-secrets.js:checkAndStorePeerIk`）
- [x] Safety Number：双方可透过 60 位数字指纹带外验证身份（`safety-number.js:computeSafetyNumber`）
- [x] Identity Key 变更时触发 `dr:identity-key-changed` 事件（`dr-session.js`）

## 2. Double Ratchet

### 2.1 X3DH Key Exchange

- [ ] 4 个 DH 操作正确执行（DH1-DH4）（`dr.js:158-238`）
- [ ] DH 结果正确串接（`dh1 || dh2 || dh3 || dh4`）
- [ ] SK 正确衍生（HKDF with 'x3dh-salt', 'x3dh-root'）
- [ ] OPK 正确消耗（使用后从 bundle 移除）
- [ ] Ephemeral key 在 X3DH 完成后丢弃

### 2.2 Ratchet Operations

- [ ] DH ratchet 在收到新 ephemeral key 时正确触发（`dr.js:504+`）
- [ ] ⚠️ **Send-side ratchet 停用** — 确认此为设计决策而非 bug（`dr.js:357-364`）
- [ ] Root Key 和 Chain Key 分离正确
- [ ] Chain Key 在每次讯息后正确推进

### 2.3 Counter 管理

- [ ] Send counter (Ns) 每次发送后递增
- [ ] Receive counter (Nr) 每次接收后递增
- [ ] Previous counter (PN) 在 DH ratchet 时正确记录
- [ ] Counter 包含在 AAD 中

### 2.4 Skipped Keys

- [ ] Skipped keys 正确储存（`dr.js:128-156`）
- [ ] 每 chain 最多 100 keys
- [ ] 使用后立即删除（take-and-delete）
- [ ] 总量上限是否合理（防止记忆体攻击）

### 2.5 AAD

- [ ] AAD 格式：`v:{version};d:{deviceId};c:{counter}`（`dr.js:44-65`）
- [ ] Version、deviceId、counter 正确序列化
- [ ] AAD 在加密和解密时一致
- [ ] 篡改任一栏位导致 GCM 验证失败

## 3. 金钥管理

### 3.1 Master Key

- [ ] 32 bytes random（`crypto.getRandomValues`）
- [ ] 仅存于客户端记忆体（`store.js:_MK_RAW`）
- [ ] Wrapped blob 格式正确（`kdf.js`）
- [ ] 密码变更时正确重新 wrap

### 3.2 Device Keys

- [ ] IK/SPK/OPK 正确产生
- [ ] 私钥使用 MK 加密储存于伺服器
- [ ] 公钥正确发布至 prekey bundle
- [ ] OPK 补充逻辑正确（登入时检查剩余量）

### 3.3 金钥清除

- [ ] 登出时清除记忆体中金钥
- [ ] ⚠️ JavaScript GC 不保证立即清除
- [ ] sessionStorage 在 tab 关闭时清除
- [x] ~~localStorage `contactSecrets-v2` 登出时是否清除~~ — ✅ 已确认/修复：`secureLogout()` 呼叫 `localStorage.clear()`；`app-ui.js` `onLogout()` 修正为清除所有非 SIM localStorage key

## 4. 伺服器端安全

### 4.1 认证

- [x] ~~JWT 验证正确~~ — ✅ 已迁移至 `jose` 套件（panva/jose，经安全审计）
  - [x] ~~HMAC-SHA256 签章验证~~ — ✅ `jose.jwtVerify` 内部使用 `crypto.subtle.verify` 做 constant-time 比较
  - [x] ~~过期时间检查~~ — ✅ jose 自动验证 `exp`，配置 `clockTolerance: 5`（HS256）/ `30`（RS256）
  - [x] ~~Header 格式验证~~ — ✅ 严格 `algorithms` 白名单（`['HS256']` / `['RS256']`）防止 alg confusion
  - [x] ~~RS256 voucher token exp 验证~~ — ✅ 由 jose 自动处理（原 `verifyJwtRS256` 完全未验证 `exp`，已修复）
- [ ] WebSocket 二次认证（`account-ws.js:232+`）
- [ ] Stale session 拒绝（`account-ws.js:571-591`）
- [ ] NFC SDM CMAC 验证（`worker.js`）

### 4.2 授权

- [ ] 讯息发送需 conversation ACL 验证
- [ ] Prekey bundle 存取控制
- [ ] Media presigned URL 授权
- [ ] Vault 存取限于帐号所有者

### 4.3 输入验证

- [x] WebSocket 讯息大小限制（Signal: 16KB, SDP: 64KB）
- [x] Ephemeral buffer 限制（50 messages, 5 min TTL）
- [x] SQL injection 防护 — 全部 358 处使用 parameterized queries（`?N`）
- [x] 输入正规化：account_digest（64 hex）、conversation_id（8-128 alphanum）等
- [x] 讯息 counter 严格递增（server-side `counter <= MAX(previous)` 检查）
- [x] ~~Account token 明文储存（应 hash 后储存）~~ — ✅ Phase 1 已修复：新增 `account_token_hash` 栏位，验证时优先比对 hash、旧帐号 fallback 明文并自动回填 hash（`worker.js`、`0012_add_account_token_hash.sql`）
- [x] ~~Rate limiting 非分散式~~ — ✅ 已修复：新增 `RateLimiter` Durable Object，全域 IP 限流 + 认证/prekey/讯息/pairing code 分层限流
- [x] ~~Error messages 泄漏状态（"CounterTooLow" 含 maxCounter）~~ — ✅ 已修复：移除 `lastCtr`、`maxCounter`、`details` 等内部状态栏位（`worker.js`）
- [x] ~~Debug endpoints 未停用（`/auth/sdm/debug-kit`, `/auth/opaque/debug`）~~ — ✅ 已修复：透过 `ENABLE_DEBUG_ENDPOINTS` 环境变数控制，生产环境预设 `false`，仅 UAT 启用（`wrangler.toml`、`worker.js`）
- [ ] 无 CSRF token 验证 — ⬇️ 降级为 Low：系统不使用 cookie 认证（token 透过 `x-account-token` header 传送），传统 CSRF 攻击不成立，可选加 `Origin` header 验证作为纵深防御

### 4.4 OPAQUE

- [ ] 使用 `@cloudflare/opaque-ts@0.7.5` with SRI
- [ ] Registration 流程正确（init → finish）
- [ ] Login 流程正确（init → finish → session key）
- [ ] 密码不经网路传输

## 5. 媒体安全

### 5.1 Chunk 加密

- [ ] Per-chunk 独立 HKDF salt + random IV
- [ ] Key = HKDF(MK, salt, 'media/chunk-v1')
- [x] ~~无 AAD（chunk index 未绑定）~~ — ✅ 已修复：所有 AES-GCM 操作加入 info tag 作为 `additionalData`，v2 格式向下相容 v1 legacy
- [ ] Presigned URL 存取控制

### 5.2 Manifest

- [ ] Manifest 加密：HKDF(MK, salt, 'media/manifest-v1')
- [ ] Manifest 包含 chunk metadata（iv, salt, size）
- [ ] Manifest 版本 v3
- [ ] ⚠️ 无独立签章

## 6. 通话安全

### 6.1 Key Derivation

- [ ] CMK = HKDF(conv_token, 'call-master-key:{callId}:{epoch}', random_salt)
- [ ] cmkProof = HMAC(CMK, '{callId}:{epoch}')
- [ ] 方向性金钥（caller/callee 分离）
- [ ] Per-media-type 金钥（audio/video 分离）

### 6.2 Frame Encryption

- [ ] Counter-based nonce（防重放）
- [ ] InsertableStreams 正确设定
- [x] ~~Epoch 轮换机制待确认~~ — ✅ 已修复：caller 每 `rotateIntervalMs`（预设 1 分钟）自动递增 epoch（`key-manager.js`），透过 `call-rekey` 信号同步 peer（`signaling.js`）
- [x] ~~InsertableStreams 不支援时的 fallback 行为~~ — ✅ 已修复：本地或对端不支援时 `failCall` 拒绝通话，不允许静默降级为未加密（`media-session.js`）

### 6.3 WebRTC

- [ ] ICE candidate 类型（是否限制为 relay only）
- [ ] TURN 认证
- [ ] DTLS/SRTP 底层加密
- [ ] ⚠️ P2P 连线可能暴露 IP

## 7. Metadata 保护

- [ ] 讯息内容加密 ✓
- [ ] 媒体内容加密 ✓
- [ ] ⚠️ 社交图谱可见（`conversation_acl` 明文）
- [ ] ⚠️ 通讯时间可见（timestamp 明文）
- [ ] ⚠️ 讯息大小可推知（无 padding）
- [ ] ⚠️ 在线状态可推知（WebSocket/presence）

## 8. 临时对话安全

- [ ] 一次性 token 正确消耗（atomic）
- [ ] Guest 临时身份（不关联常驻帐号）
- [ ] Session 到期自动销毁
- [ ] 暂存讯息不写入 D1
- [ ] ⚠️ 暂存讯息在 DO 记忆体中（最多 50 则, 5 分钟 TTL）

## 9. 环境安全

- [ ] SRI 验证所有 CDN 载入（OPAQUE、Argon2id）
- [x] ~~CSP headers 设定待确认~~ — ✅ Phase 1 已修复：`_headers` 新增 CSP（白名单 CDN + `'unsafe-inline'`）、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy`
- [x] ~~CORS 设定待确认~~ — ✅ 已修复：Pages Function 改用 `CORS_ALLOWED_ORIGINS` 白名单（`[[path]].ts`）；Data Worker 启用 `CORS_ORIGINS` 环境变数（`wrangler.toml`）；明确列举 allow-headers 取代 `*`
- [x] ~~HTTP API rate limiting 待确认~~ — ✅ 已修复：与 M-1 共同处理，`RateLimiter` DO 全域 IP 限流覆盖所有端点
- [ ] TLS 1.2+ 强制（Cloudflare 处理）
- [x] ~~Debug 日志是否在生产环境停用~~ — ✅ 已修复（强化）：`debug-flags.js` 所有开关预设 `false`（不再依赖 `__PRODUCTION__` 判断），`dr-session.js` 移除金钥状态/计数器敏感日志，移除 `navigator.webdriver` 自动启用，`worker.js` vault 日志仅安全栏位，`entry-fetch.js` FETCH_LOG_ENABLED 预设 false

## 10. 部署与 CI/CD 安全

- [x] GitHub Actions secrets 不透过 `echo` 传入指令（`deploy.yml:94-105`）— 已改用 env vars + printf
- [ ] SSH 使用 key-based 认证而非密码（`deploy.yml:177-179`）
- [ ] Debug page 不在生产环境可存取（`[[path]].ts:108-115`）
- [ ] Debug flags 在生产环境停用（`debug-flags.js`）
- [ ] Source maps 在生产环境停用（`build.mjs:53`）
- [ ] `build-manifest.json` 不公开可存取（`build.mjs:346`）
- [ ] CSP header 设定限制 script-src（`_headers`）
- [ ] HSTS header 启用（`_headers`）
- [x] ~~CORS 设定不使用 `allow-origin: *`~~ — ✅ 已修复：白名单比对取代 origin reflection（`[[path]].ts`、`wrangler.toml`）
- [ ] API proxy 有 rate limiting（`[[path]].ts:156-217`）
- [ ] UAT 与 Production 使用不同 API token（`setup-environments.sh`）
- [ ] Wipe script 需要明确确认（`wipe-all.sh`）

## 11. 资料残留

- [ ] D1 讯息 TTL/清理机制
- [ ] R2 媒体 TTL/清理机制
- [ ] localStorage 登出时清除
- [ ] sessionStorage 依赖浏览器清理
- [ ] ⚠️ Cloudflare 日志是否记录 API request body
