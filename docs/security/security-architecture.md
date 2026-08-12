# Security Architecture

> 基于 repo 程式码扫描。描述系统整体安全架构，包括加密层、信任边界、资料流。

## 1. 架构总览

```
┌───────────────────────────────────────────────────────────────┐
│                       Client (Browser)                        │
│                                                               │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────────────┐ │
│  │ Crypto Layer │  │  App Logic   │  │   UI / DOM           │ │
│  │             │  │              │  │                      │ │
│  │ • dr.js     │  │ • login-flow │  │ • plaintext render   │ │
│  │ • aead.js   │  │ • store.js   │  │ • media display      │ │
│  │ • ed2curve  │  │ • vault.js   │  │ • call UI            │ │
│  │ • prekeys   │  │ • contacts   │  │                      │ │
│  │ • kdf.js    │  │ • messages   │  │                      │ │
│  └──────┬──────┘  └──────┬───────┘  └──────────────────────┘ │
│         │                │                                     │
│         └────────┬───────┘                                     │
│                  │                                             │
│     ┌────────────┴────────────┐                                │
│     │  WebCrypto API          │                                │
│     │  (AES-GCM, HKDF,       │                                │
│     │   HMAC, SHA-256)        │                                │
│     └─────────────────────────┘                                │
│     ┌────────────────────────┐                                 │
│     │  libsodium-wrappers-   │                                 │
│     │  sumo (Ed25519,        │                                 │
│     │  X25519, ed2curve)     │                                 │
│     └────────────────────────┘                                 │
└───────────────────────┬───────────────────────────────────────┘
                        │ TLS 1.2+
                        │
┌───────────────────────┴───────────────────────────────────────┐
│                 Cloudflare Edge (CDN/Proxy)                    │
│  • TLS 终端                                                    │
│  • Pages (静态资源)                                             │
│  • Workers (API 路由)                                           │
│  • Durable Objects (WebSocket relay)                           │
└───────────────────────┬───────────────────────────────────────┘
                        │
┌───────────────────────┴───────────────────────────────────────┐
│                    Storage Layer                               │
│  ┌──────┐  ┌──────┐  ┌──────┐  ┌───────────────┐             │
│  │  D1  │  │  R2  │  │  KV  │  │ Durable Objects│             │
│  │ (SQL)│  │(Blob)│  │(K/V) │  │ (State/WS)     │             │
│  └──────┘  └──────┘  └──────┘  └───────────────┘             │
└───────────────────────────────────────────────────────────────┘
```

## 2. 加密层架构

### 2.1 密码学函式库

| 函式库 | 用途 | 来源 | 审计状态 |
|--------|------|------|----------|
| WebCrypto API | AES-GCM, HKDF-SHA256, HMAC-SHA256, SHA-256 | 浏览器原生 | N/A（平台 API） |
| libsodium-wrappers-sumo | Ed25519 签章, X25519 DH, Ed25519→X25519 转换 | `libsodium-wrappers-sumo` npm | ✅ 多家安全公司审计（Cure53, Paragon 等） |
| `@nicolo-ribaudo/cheetah-argon2` | Argon2id KDF | CDN + SRI | — |
| `@cloudflare/opaque-ts@0.7.5` | OPAQUE PAKE | CDN + SRI | — |

### 2.2 加密操作矩阵

| 操作 | 演算法 | 金钥大小 | IV/Nonce | AAD | 来源 |
|------|--------|----------|----------|-----|------|
| 讯息加密 | AES-256-GCM | 256 bit | 12 bytes random | `v:1;d:{deviceId};c:{counter}` | `dr.js` |
| MK Wrapping | AES-256-GCM | 256 bit (Argon2id) | 12 bytes random | 无 | `kdf.js` |
| Device Key Wrapping | AES-256-GCM | HKDF(MK) | 12 bytes random | 无 | `aead.js` |
| Media Chunk 加密 | AES-256-GCM | HKDF(MK, 'media/chunk-v1') | 12 bytes random | 无 | `chunked-upload.js` |
| Media Manifest 加密 | AES-256-GCM | HKDF(MK, 'media/manifest-v1') | 12 bytes random | 无 | `chunked-upload.js` |
| Call Frame 加密 | AES-GCM | HKDF(conv_token, direction) | Counter-based | 无 | `key-manager.js` |
| Vault Key Wrapping | AES-256-GCM | HKDF(MK, 'message-key/v1') | 12 bytes random | 无 | `message-key-vault.js` |
| Contact Secrets | AES-256-GCM | HKDF(MK, 'contact-secrets/backup/v1') | 12 bytes random | 无 | `aead.js` |
| Contact Blob 加密 | AES-256-GCM | HKDF(MK, 'contact-storage-v1') | 12 bytes random | `contact-storage-v1` | `contacts.js` |
| Contact Slot ID | HMAC-SHA256 | HKDF(MK, 'contact-slot-v1') | — | — | `contacts.js` |

### 2.3 HKDF Info Tag 白名单

AEAD 模组限制 info tag 为以下固定清单（防止 tag 混淆攻击）：

- `blob/v1` — 通用 blob 加密
- `media/v1` — 媒体通用
- `profile/v1` — 使用者 profile
- `settings/v1` — 设定
- `snapshot/v1` — 状态快照
- `contact-secrets/backup/v1` — 联络人备份
- `devkeys/v1` — 装置金钥
- `contact/v1` — 联络人

来源：`shared/crypto/aead.js:33-42`

## 3. 身份与认证架构

```
NFC Card (NTAG424 DNA)
        │
        │ UID + CMAC + Counter
        ▼
┌─────────────────┐
│ SDM Exchange    │ ──── 一次性 session token (~60s)
│ (Worker 验证)    │ ──── account_digest (HMAC(UID))
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ OPAQUE PAKE     │ ──── 密码验证（密码不离开客户端）
│ (login/register)│ ──── session_key
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ MK Unwrap       │ ──── Argon2id(password, salt) → KEK
│                 │ ──── AES-GCM.decrypt(KEK, wrapped_mk) → MK
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ Device Keys     │ ──── HKDF(MK) + AES-GCM → unwrap device private keys
│ Restore         │ ──── IK, SPK, OPK privates
└─────────────────┘
```

- 来源：`features/login-flow.js`、`features/opaque.js`、`app/crypto/kdf.js`

## 4. 讯息加密架构

### 4.1 金钥衍生链

```
X3DH (4× DH) ─── HKDF('x3dh-salt', 'x3dh-root', 64B)
                     │
                 Root Key (RK)
                     │
              KDF_RK(RK, DH_output) ─── HKDF(RK||DH, 'dr-rk', 'root', 64B)
                     │                         │
              New Root Key            Chain Key (CK)
                                           │
                                KDF_CK(CK) ─── HKDF(CK, 'dr-ck', 'chain', 64B)
                                       │              │
                                Message Key     Next Chain Key
                                    │
                              AES-256-GCM
                                    │
                              Ciphertext
```

### 4.2 AAD 格式

讯息加密的 AAD（Additional Authenticated Data）为字串格式：

```
v:{version};d:{deviceId};c:{counter}
```

- `version`：目前固定为 `1`
- `deviceId`：发送装置 UUID
- `counter`：目前讯息序号（Ns）
- 来源：`shared/crypto/dr.js:44-65`

### 4.3 严格安全政策

DR 模组在档案开头宣告严格安全政策（`dr.js:1-15`）：

1. 解密失败直接失败，不 fallback
2. Counter mismatch 直接拒绝
3. 不降级协议
4. 不静默恢复
5. 通话重置必须明确

## 5. 媒体安全架构

```
原始档案
    │
    ├── 格式侦测 + 转码（影片 → 720p H.264 fMP4）
    │
    ├── 分 Chunk（5MB / byte-range 或 segment-aligned）
    │
    ├── Per-Chunk:
    │     salt = random(16 bytes)
    │     key = HKDF(MK, salt, 'media/chunk-v1')
    │     iv = random(12 bytes)
    │     encrypted = AES-256-GCM(key, iv, chunk)
    │
    ├── Upload encrypted chunks → R2 (presigned URL)
    │
    ├── Manifest:
    │     { v:3, chunks:[{index, size, cipher_size, iv_b64, salt_b64}],
    │       totalSize, contentType, name, tracks, duration }
    │
    ├── Manifest Encryption:
    │     salt = random(16 bytes)
    │     key = HKDF(MK, salt, 'media/manifest-v1')
    │     iv = random(12 bytes)
    │     manifest_ct = AES-256-GCM(key, iv, manifest_json)
    │
    └── manifest_envelope 作为讯息内容经 DR 加密发送
```

- 目录路径透过 HMAC-SHA256 迭代衍生（防止伺服器推知档案结构）
- 来源：`features/chunked-upload.js`、`features/chunked-download.js`

## 6. 通话安全架构

```
Conversation Token (from contact secrets)
        │
        HKDF('call-master-key:{callId}:{epoch}', random_salt, 512bit)
        │
    Call Master Key (CMK)
        │
        ├── HMAC-SHA256(CMK, '{callId}:{epoch}') → cmkProof（防窜改）
        │
        ├── HKDF(CMK, 'call-audio-tx:caller', 256bit) → audioTxKey
        ├── HKDF(CMK, 'call-audio-tx:callee', 256bit) → audioRxKey
        ├── HKDF(CMK, 'call-video-tx:caller', 256bit) → videoTxKey
        ├── HKDF(CMK, 'call-video-tx:callee', 256bit) → videoRxKey
        │
        ├── HKDF(CMK, 'call-audio-nonce:caller', 96bit) → audioTxNonce
        ├── HKDF(CMK, 'call-video-nonce:caller', 96bit) → videoTxNonce
        └── ...
```

- Caller / Callee 方向性金钥（防止双向金钥重用）
- cmkProof 在解密前验证（防窜改 callId/epoch）
- Epoch 参数支援通话中金钥轮换
- 来源：`features/calls/key-manager.js`

## 7. WebSocket 安全架构

### 7.1 认证流程

JWT 签发与验证使用 `jose` 套件（panva/jose，经安全审计）：
- 签发：`jose.SignJWT` + HS256
- 验证：`jose.jwtVerify` + 严格 `algorithms: ['HS256']` + `clockTolerance: 5` + `requiredClaims: ['accountDigest', 'exp']`

```
Client                          Worker                      Durable Object
──────                          ──────                      ──────────────
  │── GET /api/v1/ws/token ───▶│                              │
  │◀── { jwt } ────────────────│  (jose.SignJWT HS256)        │
  │                             │                              │
  │── WebSocket upgrade ───────▶│── jose.jwtVerify ──────────▶│
  │   (jwt in query/header)     │   set x-account-digest      │
  │                             │   set x-device-id            │
  │                             │   set x-session-ts           │
  │                             │                              │
  │◀══ WS connected ══════════════════════════════════════════│
  │                             │                              │
  │── { type: 'auth', token } ═══════════════════════════════▶│
  │                             │          jose.jwtVerify JWT  │
  │                             │        store authenticated=true
  │◀══ { type: 'auth-ok' } ══════════════════════════════════│
```

### 7.2 安全限制

| 限制 | 值 | 来源 |
|------|-----|------|
| Signal JSON 大小上限 | 16 KB | `account-ws.js:23` |
| SDP JSON 大小上限 | 64 KB | `account-ws.js:25` |
| Signal 字串大小上限 | 4,096 bytes | `account-ws.js:27` |
| Ephemeral 缓冲上限 | 50 messages/conversation | `account-ws.js:29` |
| Ephemeral 缓冲 TTL | 5 minutes | `account-ws.js:31` |
| Presence TTL | 120 seconds | `account-ws.js` |

### 7.3 Stale Session 防护

- WebSocket 连线记录 `sessionTs`（来自 JWT）
- 重新认证时比对 sessionTs，拒绝过期 session
- 同装置重连时关闭旧连线
- 来源：`account-ws.js:559-591`

## 8. Message Key Vault 架构

```
DR 解密完成
    │
    ├── message_key + context（conversationId, messageId, direction, counter...）
    │
    ├── Wrap:
    │     key = HKDF(MK, salt, 'message-key/v1')
    │     blob = AES-256-GCM(key, iv, JSON{mk_b64, context})
    │
    ├── PUT /api/v1/vault/put
    │     { conversation_id, header_counter, encrypted_key_blob }
    │     + 可选 DR state snapshot（原子附带）
    │
    └── 本地 LRU cache（400 entries）
```

**历史讯息回放**：
1. 优先使用伺服器 listSecureMessages 附带的 wrapped key（避免额外 API round-trip）
2. 其次查找本地 LRU cache
3. 最后 fallback 至 API GET /api/v1/vault/get

**自我修复**：解封失败时自动删除损坏的 vault entry（`message-key-vault.js:547-562`）

来源：`features/message-key-vault.js`

## 9. 安全设计原则

基于程式码观察到的设计原则：

1. **零知识伺服器**：伺服器仅储存密文和公钥，无法读取讯息内容
2. **无 Fallback**：加密失败直接失败，不降级或静默恢复
3. **金钥隔离**：每个用途使用独立的 HKDF info tag，防止金钥混淆
4. **前向保密**：DR 链式金钥衍生，过去的金钥无法推导未来金钥
5. **最小化记忆体留存**：金钥尽可能仅存于记忆体，不持久化
6. **原子操作**：vault put 可原子附带 DR state snapshot
7. **计数器保护**：AAD 包含 counter，防止讯息重排和重放

## 10. 架构弱点

1. ⚠️ **Send-side ratchet 停用**：`dr.js:357-364` 中 send-side ratchet 更新被注解，`myRatchetPriv`/`myRatchetPub` 不在发送时轮替
2. ✅ ~~自订 JWT 验证~~ — **已迁移至 `jose` 套件**（panva/jose，经安全审计、零依赖、Web Crypto 原生）。HS256（WS token）使用 `jose.SignJWT`/`jwtVerify`（constant-time 签章验证 + 严格 `algorithms: ['HS256']`）。RS256（Voucher token）使用 `jose.importSPKI`+`jwtVerify`（严格 `algorithms: ['RS256']` 防止 alg confusion + `exp` 验证 + 30 秒 clockTolerance）。worker.js 中重复的手工 JWT helper（`WS_JWT_HEADER_B64`, `hmacSha256Sign`, `base64url`, `pemToArrayBuffer`, `base64UrlDecode`）已全部移除
3. ✅ ~~AEAD 无 AAD~~ — 已修复：所有 AES-GCM 操作加入 info tag / 用途标识作为 `additionalData`，新资料使用 v2 格式，解密时依版本向下相容 v1 legacy
4. ⚠️ **IV 重用风险**：12-byte random IV 依赖随机不重复（HKDF salt 分散风险，但无明确追踪）
5. ⚠️ **Manifest 无独立签章**：manifest 加密但无额外的完整性验证（依赖 GCM 的 authentication tag）
6. ✅ ~~Debug 日志输出金钥杂凑~~ — **已全面修复**：Phase 1 移除 `dr.js` 中 `hashPrefix()` 输出。Phase 2 全面清理：`debug-flags.js` 所有开关预设 false、`dr-session.js` 移除金钥状态/计数器值日志、移除 `navigator.webdriver` 自动启用、`worker.js` vault 日志仅输出安全栏位、`contacts.js` 移除敏感资料明文日志、`login-flow.js` deviceId 截断
7. ✅ ~~DR 状态并发无 mutex~~ — 已有 `enqueueDrSessionOp()` 序列化机制（`dr-session.js:1546`），所有 encrypt/decrypt 操作均透过 queue 串行化
8. ✅ ~~Invite Dropbox 硬编码 salt~~ — 已修复：改为每次 `sealInviteEnvelope` 产生 16-byte random salt，存入 `sealed.salt_b64`；解封时读取，旧 envelope 向下相容 fallback
9. ✅ ~~Call key 零 salt~~ — 已修复：`deriveMasterKey` 512-bit 输出拆分为 key (前 256-bit) + subSalt (后 256-bit)，`deriveSubMaterial` 使用 subSalt 取代 `ZERO_SALT`
10. ✅ ~~TweetNaCl + 自订 ed2curve~~ — **已替换为 `libsodium-wrappers-sumo`**（经 Cure53、Paragon Initiative 等多家安全公司审计）。`nacl.js` 改为 import libsodium，`ed2curve.js` 从 ~230 行手刻 curve25519 有限域算术改为呼叫 `crypto_sign_ed25519_pk_to_curve25519()` / `crypto_sign_ed25519_sk_to_curve25519()`（libsodium 内建），`libs/nacl-fast.min.js` 已删除
