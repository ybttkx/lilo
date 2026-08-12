# Repository Findings Summary

> 基于完整 repo 扫描的安全发现摘要。所有发现均可回溯至具体程式码位置。

## 1. 扫描范围

| 项目 | 范围 |
|------|------|
| 客户端加密模组 | `web/src/shared/crypto/` (dr.js, aead.js, ed2curve.js, prekeys.js, nacl.js) |
| 客户端 KDF | `web/src/app/crypto/kdf.js` |
| 认证流程 | `web/src/app/features/login-flow.js`, `opaque.js` |
| 讯息金钥 Vault | `web/src/app/features/message-key-vault.js` |
| 媒体加密 | `web/src/app/features/chunked-upload.js`, `chunked-download.js` |
| 通话加密 | `web/src/app/features/calls/key-manager.js`, `media-session.js` |
| 伺服器 API | `data-worker/src/worker.js` |
| WebSocket | `data-worker/src/account-ws.js` |
| 资料库 Schema | `data-worker/migrations/0001-0011` |
| 客户端状态 | `web/src/app/core/store.js` |
| NFC/SDM | `web/src/app/features/sdm.js` |

## 2. 正面发现

### 2.1 架构设计

| 发现 | 位置 | 说明 |
|------|------|------|
| **零知识设计** | 全系统 | 伺服器仅储存密文和公钥，无法读取讯息或媒体内容 |
| **严格无 Fallback 政策** | `dr.js:1-15` | 明确宣告解密失败不 fallback、不降级、不静默恢复 |
| **金钥用途隔离** | `aead.js:33-42` | HKDF info tag 白名单防止金钥跨域使用 |
| **SRI 验证** | HTML | CDN 载入的 OPAQUE 和 Argon2id 使用 SRI hash 验证完整性 |
| **OPAQUE PAKE** | `opaque.js` | 密码永远不离开客户端，伺服器无法推导密码 |

### 2.2 密码学实作

| 发现 | 位置 | 说明 |
|------|------|------|
| **标准演算法选择** | 全系统 | AES-256-GCM、HKDF-SHA256、Ed25519、X25519（底层使用 libsodium-wrappers-sumo，经审计） |
| **Per-message 认证** | `dr.js:44-65` | AAD 包含 version、deviceId、counter |
| **Per-chunk 独立加密** | `chunked-upload.js` | 每个 chunk 使用独立 HKDF salt + IV |
| **方向性通话金钥** | `key-manager.js` | Caller/Callee 使用不同金钥，防止双向重用 |
| **CMK Proof** | `key-manager.js:276-287` | HMAC 验证防止 callId/epoch 窜改 |
| **Stale session 防护** | `account-ws.js:571-591` | 拒绝过期 session，关闭旧连线 |
| **SQL injection 全面防护** | `worker.js` 全部 358 处 | 所有 DB 操作使用 parameterized queries（`?N` 占位符） |
| **严格输入正规化** | `worker.js` | account_digest（64 hex）、conversation_id（8-128 alphanum）、device_id（max 120）等均有验证 |
| **讯息 counter 严格递增** | `worker.js` atomic-send | 伺服器端 `counter <= MAX(previous)` 检查，防止重放 |

### 2.3 资料保护

| 发现 | 位置 | 说明 |
|------|------|------|
| **MK 仅存记忆体** | `store.js:_MK_RAW` | Master Key 不持久化至 storage |
| **Wrapped blob 保护** | `kdf.js` | MK 使用 Argon2id + AES-GCM 加密后才上传伺服器 |
| **Device keys 加密备份** | `login-flow.js` | 私钥使用 MK 衍生金钥加密后储存 |
| **目录路径杂凑** | `chunked-upload.js:60-80` | HMAC 迭代衍生防止伺服器推知档案结构 |

## 3. 安全关切

### 3.1 高优先

| 编号 | 发现 | 位置 | 风险 |
|------|------|------|------|
| H-1 | **Send-side ratchet 停用** | `dr.js:357-364` | 发送方 ephemeral key 不在每次发送时轮替，降低前向保密粒度 |
| H-2 | ~~**无 Prekey Bundle 带外验证**~~ | X3DH 流程 | ✅ 已实作：TOFU identity key tracking + Safety Number 带外验证机制（`contact-secrets.js:checkAndStorePeerIk`, `safety-number.js`） |
| ~~H-3~~ | ~~**自订 JWT 验证**~~ | `jwt.js`, `worker.js` | ✅ 已迁移至 `jose` 套件（panva/jose，经安全审计）— HS256 使用 `jwtVerify`（constant-time + `algorithms: ['HS256']`），RS256 使用 `importSPKI`+`jwtVerify`（`algorithms: ['RS256']` + `exp` 验证 + clockTolerance）。修复 P0 `verifyJwtRS256` 未验证 `exp`、P0 alg confusion、P1 非 constant-time 签章比对 |
| H-4 | **Vault 降低前向保密** | `message-key-vault.js` | Message key 持久化，MK 泄漏可解密历史讯息 |
| ~~H-5~~ | ~~**自订 ed2curve 转换**~~ | `ed2curve.js` | ✅ 已修复：自订 field arithmetic（~230 行）已替换为 `libsodium-wrappers-sumo` 内建 `crypto_sign_ed25519_pk_to_curve25519()`（经审计），不再需要独立审计 |
| H-6 | ~~**DR 状态并发竞态条件**~~ | `dr-session.js` | ✅ 已有 mutex：`enqueueDrSessionOp()` 序列化所有 encrypt/decrypt 操作（`dr-session.js:1546`），收发端均使用（`state-live.js:380`） |
| H-7 | **NsTotal 非同步 seeding 竞态** | `dr-session.js:357-453` | seedTransportCounterFromServer() 可能覆盖 drEncryptText() 的递增结果 |
| H-8 | **Account token 明文储存** | `worker.js` accounts 表 | `account_token` 未 hash，DB 泄漏即可存取所有帐号 |
| H-9 | **Rate limiting 非分散式** | `worker.js:317` | 使用 in-memory Map，不同 Cloudflare isolate 各自独立，跨区域无效 |
| H-10 | **Error messages 泄漏内部状态** | `worker.js` 多处 | 回传 "CounterTooLow"（含 maxCounter）、"Replay"、"SessionExpired" 等可用于列举 |

### 3.2 中优先

| 编号 | 发现 | 位置 | 风险 |
|------|------|------|------|
| M-1 | **无 IK/SPK 定期轮替** | `prekeys.js` | 长期使用同一金钥增加泄漏影响范围 |
| M-2 | **Chunk 加密无 AAD** | `chunked-upload.js` | Chunk index 未绑定加密，理论上可替换 |
| M-3 | **AEAD envelope 无 AAD** | `aead.js` | 除 DR 讯息外，其他加密操作不使用 AAD |
| ~~M-4~~ | ~~**Debug 日志输出金钥杂凑**~~ | 多处 | ✅ 已修复：移除所有金钥杂凑/状态/计数器日志、debug flags 全部预设 false、移除 webdriver 自动启用、vault 日志仅安全栏位、敏感 ID 截断 |
| M-5 | **社交图谱部分暴露**（持续缓解中） | `conversation_acl` D1 表 | `conversation_acl` 仍暴露对话参与者（`account_digest`）。**Phase 0-A**：`contacts` 表 `peer_digest` → HMAC `slot_id`。**Phase 0-B**：`role` → NULL（不再泄漏角色语意）、`receiver_device_id` → NULL（单装置冗余）、`contacts.updated_at` 截断至每日精度 |
| M-6 | **讯息大小泄漏** | 全系统 | 无 padding 机制，密文大小反映明文大小 |
| M-7 | **媒体 content_type 在上传请求中明文** | `sign-put-chunked` API | 伺服器在签名请求中可见 content_type 和 total_size |
| M-8 | **Vault wrap_context 明文传送** | `message-key-vault.js:194` | 伺服器可见 msgType、direction 等 metadata |
| M-9 | **Invite Dropbox 硬编码 HKDF salt** | `invite-dropbox.js:6` | 使用固定字串 `'invite-dropbox-salt'` 而非 per-envelope 随机 salt |
| M-10 | **Call key sub-material 使用零 salt** | `key-manager.js:25,307` | `ZERO_SALT = new Uint8Array(32)` 用于 HKDF 衍生子金钥 |
| M-11 | **AAD 未绑定完整 header** | `dr.js:44-65` | AAD 仅含 version+deviceId+counter，未包含 ek_pub_b64 和 pn，header 可被篡改 |
| M-12 | **AEAD 失败时 state rollback** | `dr.js:1112-1145` | 解密失败时回滚 DR state 至快照，可能违反 no-fallback 政策 |
| M-13 | **Call nonce counter 重连时归零** | `key-manager.js:249-254` | Frame counter 仅存记忆体，tab crash 后重连同一通话可能导致 AES-GCM nonce 重用 |
| M-14 | **Delivery intent 存于 localStorage** | `invite-reconciler.js` | 邀请恢复用的 ephemeral key material 存于 localStorage，XSS 可泄漏 |

### 3.3 低优先

| 编号 | 发现 | 位置 | 风险 |
|------|------|------|------|
| L-1 | **localStorage 残留** | `contactSecrets-v2` | 登出后加密快照可能残留 |
| L-2 | **Argon2id 低端装置效能** | `kdf.js` | m=64MiB 可能在低端装置 OOM |
| L-3 | **WebRTC IP 泄漏** | `media-session.js` | P2P 连线可能暴露真实 IP |
| L-4 | **InsertableStreams 相容性** | `key-manager.js` | 不支援的浏览器无法使用通话 E2EE |
| L-5 | **Cloudflare 单点依赖** | 架构 | 服务中断 = 系统不可用 |
| L-6 | **Argon2id t=3 迭代次数偏低** | `kdf.js` | OWASP 建议 t≥4，目前 t=3 |
| L-7 | **Presence 任何人可查询** | `account-ws.js` | 任何帐号可透过 add-watcher 订阅他人上线状态 |
| L-8 | **Debug API endpoints 未停用** | `worker.js` | `/auth/sdm/debug-kit` 和 `/auth/opaque/debug` 在生产环境可存取 |
| L-9 | **无 CSRF token 验证** | `worker.js` | 依赖 same-origin policy，无 Origin header 验证 |
| L-10 | **TURN credentials 长通话不刷新** | `media-session.js` | 预设 TTL 300s，长通话时 credentials 可能过期 |
| L-11 | **群组无 per-device 成员控制** | `groups.js` | 群组仅追踪 accountDigest，无法选择性移除特定装置 |

## 3.4 CI/CD 与部署安全

| 编号 | 发现 | 位置 | 风险 |
|------|------|------|------|
| D-1 | ~~**Secrets 透过 echo 传入 wrangler**~~ | `.github/workflows/deploy.yml:94-105` | ✅ 已修复：改用 env vars + `printf` 传入 stdin（commit `74ddeb4`） |
| D-2 | **SSH 密码认证** | `.github/workflows/deploy.yml:177-179` | 使用密码而非 SSH key，密码储存在 Actions secrets |
| D-3 | **Debug page 在生产环境可存取** | `web/functions/[[path]].ts:2,108-115` | 依 IP 白名单（硬编码 `60.248.6.250`）控制 debug.html 存取 |
| D-4 | **缺少 CSP/HSTS headers** | `web/src/_headers` | 仅设 Cache-Control，无 CSP、HSTS、X-Frame-Options |
| D-5 | **CORS 设定不安全** | `web/functions/[[path]].ts:209-226` | `allow-origin: *` + `allow-credentials: true` 且 allow-headers 为 `*` |
| D-6 | **Source maps 在生产环境启用** | `web/build.mjs:53` | `sourcemap: true` 暴露原始码 |
| ~~D-7~~ | ~~**Debug flags 预设启用**~~ | `web/src/app/ui/mobile/debug-flags.js` | ✅ 已修复：所有 debug 开关预设为 `false`，不再使用 `!_PROD && true` 模式 |
| D-8 | **Build manifest 公开可存取** | `web/build.mjs:346` | `build-manifest.json` 含 git commit、branch、完整档案列表 |
| D-9 | **API proxy 无 rate limiting** | `web/functions/[[path]].ts:156-217` | 所有 `/api/*` 直接 proxy，无速率限制 |
| D-10 | **Wipe script 无安全护栏** | `scripts/wipe-all.sh` | 使用 `--yes` 无确认，无备份，删除所有 D1 和 R2 资料 |
| D-11 | **UAT 与 Production 共用 S3 帐号** | `scripts/setup-environments.sh:210-214` | UAT 使用同一 Cloudflare 帐号和 API token |

## 4. 待确认事项

以下事项在程式码扫描中无法完全确认，需作者或进一步分析：

| 编号 | 事项 | 相关档案 |
|------|------|----------|
| Q-1 | Send-side ratchet 停用是设计决策还是 bug？ | `dr.js:357-364` |
| Q-2 | `message_key_b64` 是否在 DR envelope 传输中包含？ | `dr.js` envelope 格式 |
| Q-3 | 头像图片是否经过加密？ | 上传流程 |
| Q-4 | CSP headers 如何设定？ | `worker.js` |
| Q-5 | HTTP API 是否有 rate limiting？ | `worker.js` |
| Q-6 | DR header 是否在密文外（明文可见）？ | `dr.js` envelope |
| Q-7 | Contact secrets backup 的加密金钥如何衍生？ | `contact-secrets.js` |
| Q-8 | Call key epoch 轮换的触发机制？ | `key-manager.js` |
| Q-9 | 群组讯息是否为 N 个 pairwise DR session？ | 群组加密模型 |
| Q-10 | Cloudflare 日志是否记录 API request body？ | 基础设施 |

## 5. 与 Signal Protocol 的差异

| 方面 | Signal Protocol | SENTRY 实作 | 影响 |
|------|-----------------|-------------|------|
| 实作 | libsignal（C/Rust） | 自订 JavaScript + libsodium（经审计） | 协议逻辑仍需独立审计，但底层密码学原语已使用经审计函式库 |
| Safety Number | ✓ 提供 | ✓ 已实作（TOFU + 60 位数字指纹） | 带外验证可防御 MITM |
| SPK 轮替 | 1-7 天 | ✗ 不轮替 | 增加金钥泄漏影响 |
| Sealed Sender | ✓ 提供 | ✗ 未实作 | 伺服器可见发送者 |
| Message padding | ✓ 固定大小 | ✗ 无 padding | 讯息大小可推知 |
| Key Vault | ✗ 无 | ✓ 有 | SENTRY 牺牲部分前向保密换取历史回放 |
| Send ratchet | ✓ 启用 | ⚠️ 停用 | 降低前向保密粒度 |
| PAKE 认证 | ✗ 使用 PIN/密码 | ✓ OPAQUE | SENTRY 更强的密码认证 |
| NFC 身份 | ✗ 电话号码 | ✓ NTAG424 DNA | SENTRY 独特的实体身份绑定 |

## 6. 总体评估

**安全设计品质**：良好。系统遵循密码学最佳实践，使用标准演算法，金钥管理架构合理。

**主要风险**：
1. 自订密码学实作需要第三方审计（DR、X3DH 协议逻辑）；底层原语（Ed25519、X25519、ed2curve 转换）已迁移至经审计的 libsodium
2. Send-side ratchet 停用降低前向保密
3. Vault 设计是有意的安全取舍（历史回放 vs 前向保密）
4. ~~无带外金钥验证~~ ✅ 已实作 TOFU + Safety Number（残余风险：首次连线仍信任伺服器）
5. ~~自订 JWT 验证~~ ✅ 已迁移至 jose 套件（经安全审计）

**建议优先行动**：

立即（1 周内）：
1. 轮换 deploy.yml 中暴露的所有密钥
2. SSH 改用 key-based 认证
3. 移除硬编码 debug IP，实作角色控制
4. 停用生产环境 debug logging（`debug-flags.js` 中 replay/drVerbose 设为 false）
5. 停用生产环境 source maps
6. 加入 CSP、HSTS 等安全 headers
7. 修正 CORS 设定

短期（1 个月内）：
8. 文件化 send-side ratchet 停用的设计理由
9. ~~考虑实作 Safety Number / Key Fingerprint~~ ✅ 已实作（`safety-number.js`, `contact-secrets.js:checkAndStorePeerIk`）
10. 安排核心密码学模组的第三方审计
11. 考虑为媒体 chunk 加入 AAD（chunk index binding）
12. 加入 API rate limiting
13. 分离 UAT 和 Production 的 S3/R2 存取
