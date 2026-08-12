# Threat Model

> 本文件基于 repo 程式码实际扫描结果撰写。所有断言均可回溯至具体档案路径。
> 若某处无法从程式码确认，以「⚠️ 待确认」标示。

## 1. 系统目标

SENTRY Messenger 是一个端对端加密即时通讯系统，目标为：

- 提供讯息内容对伺服器不可见的通讯管道
- 支援文字、媒体、档案的加密传输与储存
- 支援语音/视讯通话的端对端加密
- 提供临时对话（Ephemeral Chat）功能，允许未注册使用者加入限时加密对话
- 确保前向保密（Forward Secrecy）与后向保密（Break-in Recovery）

## 2. 保护资产

| 资产 | 分类 | 说明 |
|------|------|------|
| 讯息明文 | 最高机密 | 文字讯息内容、控制讯息 |
| 媒体明文 | 最高机密 | 图片、影片、档案原始内容 |
| 通话媒体流 | 最高机密 | 语音/视讯原始帧 |
| Master Key (MK) | 最高机密 | 用于保护所有装置金钥，仅存于客户端记忆体 |
| Device Private Keys | 最高机密 | IK 私钥、SPK 私钥、OPK 私钥 |
| Double Ratchet State | 最高机密 | 当前链金钥、根金钥、ratchet 金钥 |
| 使用者密码 | 最高机密 | 用于 OPAQUE 认证和 MK 衍生 |
| Message Keys | 高机密 | 个别讯息的对称加密金钥（Key Vault 储存） |
| 联络人关系 | 机密（已缓解） | 谁与谁有联络。`contacts` 表已透过 Zero-Meta Phase 0-A 隐藏 `peer_digest`（改用 HMAC slot_id）。Phase 0-B 进一步隐藏 `conversation_acl.role`、`receiver_device_id`、截断 `contacts.updated_at` 至每日精度 |
| 讯息 Metadata | 敏感 | 时间戳、大小、传送/接收状态 |
| 帐号识别 | 敏感 | account_digest、device_id |

## 3. 攻击者模型

### 3.1 被动网路观察者

- **能力**：观察所有网路流量（TLS 外层）
- **可见**：连线时间、IP 位址、封包大小模式、连线频率
- **不可见**：TLS 内层所有内容（假设 TLS 1.3 正确实作）
- **缓解**：HTTPS/WSS 强制（`web/src/_headers` 设定 HSTS）

### 3.2 恶意/被入侵的伺服器

- **能力**：完全控制 Cloudflare Worker、D1 资料库、R2 储存、KV 快取
- **可见**：
  - 所有 Metadata（发送者/接收者 digest、时间戳、讯息大小、conversation_id）
  - 加密后的讯息密文（`messages_secure.envelope`）
  - 加密后的媒体 chunks（R2 blobs）
  - Prekey Bundles 公钥部分（`prekey_bundles` 表）
  - 加密后的 Master Key blob（`wrapped_mk` 栏位）
  - 加密后的 Device Key blob（`dev_keys_backup` 表）
  - 加密后的 Message Key Vault（`message_key_vault` 表）
  - WebSocket 信令（call signaling metadata）
  - NFC SDM 验证资料（UID、CMAC、counter）
  - OPAQUE 注册记录（但无法从中推导密码）
- **不可见**（设计意图）：
  - 讯息明文
  - 媒体明文
  - Master Key 明文
  - Device Private Keys
  - 使用者密码（OPAQUE 保护）
  - 通话媒体明文（InsertableStreams E2EE）
- **已知限制**：
  - 伺服器可观察通讯模式（谁与谁、何时、多少）
  - 伺服器可拒绝服务（不转发讯息、不回应 API）
  - 伺服器可替换 Prekey Bundle（中间人攻击）— ✅ 已实作 TOFU（首次信任后侦测 key 变更）+ Safety Number 带外验证
  - 伺服器可重放或重新排序密文（但客户端有 counter 验证）

### 3.3 恶意联络人/对话方

- **能力**：拥有共享的 DR session 金钥
- **可见**：对话内所有讯息明文
- **威胁**：截图、转发、社交工程
- **缓解**：超出系统防护范围（见 Section 5）

### 3.4 本地攻击者（物理存取）

- **能力**：存取使用者装置
- **可见**：
  - 若 App 开启且 MK 已解锁：所有记忆体中金钥、所有联络人资料、所有可解密讯息
  - 若 App 关闭：sessionStorage 中的 device_id、localStorage 中加密的联络人快照
- **缓解**：
  - Auto-logout on background（`settings.js` `autoLogoutOnBackground`）
  - sessionStorage 在浏览器关闭后清除
  - 敏感金钥仅存于记忆体（`store.js` `_MK_RAW`, `_DEVICE_PRIV`）

### 3.5 XSS / 客户端注入攻击者

- **能力**：在应用页面执行任意 JavaScript
- **可见**：记忆体中所有金钥和明文资料
- **缓解**：
  - Content-Security-Policy headers（`web/src/_headers`）
  - HTML escaping（`escapeHtml()` in ephemeral-ui.js）
  - ⚠️ 待确认：CSP 的具体限制严格程度

## 4. 明确防护范围

| 威胁 | 是否防护 | 机制 | 程式码位置 |
|------|----------|------|-----------|
| 讯息内容被伺服器读取 | ✓ | X3DH + Double Ratchet E2EE | `shared/crypto/dr.js` |
| 媒体被伺服器读取 | ✓ | Per-chunk AES-256-GCM | `features/chunked-upload.js` |
| 通话被伺服器监听 | ✓ | InsertableStreams AES-GCM | `features/calls/key-manager.js` |
| 密码泄漏至伺服器 | ✓ | OPAQUE PAKE | `features/opaque.js` |
| 历史讯息因金钥泄漏受损 | ✓ | Forward Secrecy (DR ratchet) | `shared/crypto/dr.js` |
| 讯息重放攻击 | ✓ | Per-conversation monotonic counter | `shared/crypto/dr.js`, `worker.js` |
| NFC 标签伪造 | ✓ | NTAG424 SDM CMAC 验证 | `worker.js` (server-side) |
| MK 离线暴力破解 | 部分 | Argon2id (m=64MiB, t=3, p=1) | `app/crypto/kdf.js` |

## 5. 明确不防护范围

| 威胁 | 原因 |
|------|------|
| 终端已被植入恶意软体 | 无法在已受损环境中保护金钥 |
| 萤幕录影/截图 | 无 DRM，浏览器无法阻止 |
| 社交工程 | 非技术问题 |
| 使用者自愿泄漏金钥 | 非技术问题 |
| 伺服器拒绝服务 | E2EE 系统无法防止伺服器不转发讯息 |
| Traffic Analysis | 讯息时间/大小模式可被观察，系统未实作 padding 或 cover traffic |
| 伺服器替换 Prekey Bundle (MITM) | ✅ 已实作 TOFU + Safety Number 验证机制 |

## 6. 各元件信任假设

| 元件 | 信任等级 | 假设 |
|------|----------|------|
| 客户端浏览器 | 完全信任 | 假设执行环境未被篡改 |
| JavaScript 执行环境 | 完全信任 | 假设 `crypto.getRandomValues()` 和 Web Crypto API 安全 |
| Cloudflare Pages | 信任传递 | 假设静态资产未被篡改（依赖 Cloudflare 完整性） |
| Cloudflare Workers | 不信任内容 | Worker 无法解密讯息；可观察 metadata |
| D1 Database | 不信任内容 | 仅储存密文和 metadata |
| R2 Storage | 不信任内容 | 仅储存加密 chunks |
| KV Store | 不信任内容 | Session tokens、暂存资料 |
| TURN Relay | 不信任内容 | 仅转发加密媒体流（InsertableStreams） |
| NFC 硬体 (NTAG424) | 信任硬体 | 假设 NXP 安全元件未被破解 |
| TweetNaCl.js | 信任函式库 | `nacl-fast.min.js` 作为 Ed25519/X25519 实作 |
| OPAQUE (opaque-ts) | 信任函式库 | Cloudflare 维护的 OPAQUE 实作 |
| Argon2 (argon2-browser) | 信任函式库 | WASM 实作的 Argon2id |

## 7. 主要攻击面

### 7.1 API 端点

- **位置**：`data-worker/src/worker.js`
- **风险**：未认证端点、参数注入、ACL bypass
- **观察**：
  - 大部分端点要求 `account_token` + `account_digest` 认证
  - Ephemeral consume 端点无需认证（设计如此）
  - Counter 验证在伺服器端强制执行
  - ⚠️ 需确认所有端点的输入验证完整性

### 7.2 WebSocket 讯息中继

- **位置**：`data-worker/src/account-ws.js`
- **风险**：讯息伪造、未授权订阅、跨 session 讯息泄漏
- **观察**：
  - WS 连线需 JWT token 认证
  - 讯息路由基于 conversation ACL
  - Ephemeral 讯息缓冲（最多 50 则，5 分钟 TTL）

### 7.3 密码学实作

- **位置**：`web/src/shared/crypto/dr.js`
- **风险**：协议降级、nonce 重用、金钥泄漏
- **观察**：
  - 严格无 fallback 政策（程式码开头明确宣告）
  - Counter 单调递增检查
  - Skipped message key cache（限制大小）
  - ⚠️ 需确认 skipped key cache 的最大容量限制

### 7.4 媒体上传/下载

- **位置**：`web/src/app/features/chunked-upload.js`, `chunked-download.js`
- **风险**：未加密 metadata、chunk 重排攻击、记忆体耗尽
- **观察**：
  - Per-chunk 独立金钥（HKDF 衍生）
  - Manifest 包含 chunk 顺序和金钥资讯
  - ⚠️ 需确认 manifest 本身是否加密

### 7.5 临时对话

- **位置**：`web/src/app/ui/ephemeral-ui.js`
- **风险**：Token 猜测、session 劫持、金钥交换失败
- **观察**：
  - 32 字元 nano ID token（高熵）
  - 原子消费（`UPDATE WHERE consumed_at IS NULL`）
  - 金钥交换 WS + HTTP 双路径 fallback
  - 所有状态在 session 结束时清除

## 8. 已观察到的风险与待确认事项

### 高优先级

1. ~~**无 Prekey Bundle 带外验证**~~：✅ 已实作 TOFU identity key tracking（`contact-secrets.js:checkAndStorePeerIk`）和 Safety Number 带外验证（`safety-number.js:computeSafetyNumber`）。Identity key 变更时触发 `dr:identity-key-changed` 事件。
   - 位置：`dr-session.js`（ensureDrSession, bootstrapDrFromGuestBundle）
   - 状态：已缓解（使用者可透过 Safety Number 带外比对确认无 MITM）

2. **Message Key Vault 伺服器端储存**：加密的讯息金钥储存在伺服器 D1 资料库。若加密金钥泄漏，历史讯息可被解密。
   - 位置：`web/src/app/features/message-key-vault.js`
   - 影响：部分降低前向保密效果

3. **Custom Headers 认证（非 httpOnly Cookie）**：`x-account-token` 和 `x-account-digest` 透过自订 header 传送，XSS 攻击可窃取。
   - 位置：`web/src/app/core/http.js`, `web/src/app/api/account.js`
   - 影响：XSS 攻击可窃取认证令牌

### 中优先级

4. **Argon2id 参数可能对行动装置过重**：m=64MiB 在低端装置可能导致 OOM。
   - 位置：`web/src/app/crypto/kdf.js`

5. **WebSocket Token 未系结装置指纹**：WS token 可被窃取并在其他装置使用。
   - 位置：`data-worker/src/worker.js` JWT 签发逻辑

6. **console.log 在生产环境可能泄漏敏感资讯**：大量 `console.log` 记录 E2EE 状态。
   - 位置：`web/src/app/ui/ephemeral-ui.js` 等多处

### 待确认

7. ⚠️ CSP headers 的具体限制是否足够严格
8. ⚠️ Skipped message key cache 的最大容量
9. ⚠️ Manifest 是否包含在 E2EE envelope 内
10. ⚠️ TURN 凭证的生命周期与轮换机制
11. ⚠️ 群组讯息的加密模型（是否为 pairwise DR session）
12. ⚠️ contact-secrets 的加密方式与完整性验证
