# Trust Boundaries

> 基于 repo 程式码实际扫描。所有断言可回溯至具体档案。

## 边界图

```
┌─────────────────────────────────────────────────────────────────────┐
│                    TRUST ZONE 1: 客户端（完全信任）                    │
│                                                                     │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐  │
│  │  明文资料     │  │  金钥材料     │  │  加密/解密引擎            │  │
│  │              │  │              │  │                          │  │
│  │ • 讯息明文   │  │ • MK (记忆体) │  │ • DR encrypt/decrypt    │  │
│  │ • 媒体明文   │  │ • IK/SPK/OPK │  │ • AEAD (AES-GCM)        │  │
│  │ • 通话媒体   │  │   私钥(记忆体)│  │ • HKDF key derivation   │  │
│  │ • 密码       │  │ • DR state   │  │ • Argon2id (password)   │  │
│  │              │  │ • Message Key│  │ • X3DH initiate/respond │  │
│  │              │  │ • Call E2EE  │  │ • InsertableStreams      │  │
│  │              │  │   key        │  │                          │  │
│  └──────────────┘  └──────────────┘  └──────────────────────────┘  │
│                                                                     │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐  │
│  │  本地储存     │  │  WebRTC      │  │  UI / 浏览器              │  │
│  │              │  │              │  │                          │  │
│  │ • IndexedDB  │  │ • DTLS/SRTP  │  │ • DOM rendering         │  │
│  │ • sessionStor│  │ • ICE 候选   │  │ • Input handling        │  │
│  │ • localStorage│ │ • 媒体轨道   │  │ • File API              │  │
│  └──────────────┘  └──────────────┘  └──────────────────────────┘  │
│                                                                     │
└────────────────────────────┬────────────────────────────────────────┘
                             │
                     ════════╪════════  TRUST BOUNDARY: TLS 传输层
                             │
┌────────────────────────────┴────────────────────────────────────────┐
│              TRUST ZONE 2: 传输层（条件信任）                         │
│                                                                     │
│  • HTTPS/WSS (TLS 1.3)                                             │
│  • Cloudflare Edge Network                                         │
│  • TURN Relay (Cloudflare)                                         │
│  • 假设：TLS 正确实作且未被降级                                       │
│  • 假设：Cloudflare 不主动篡改流量                                    │
└────────────────────────────┬────────────────────────────────────────┘
                             │
                     ════════╪════════  TRUST BOUNDARY: 密文边界
                             │
┌────────────────────────────┴────────────────────────────────────────┐
│              TRUST ZONE 3: 伺服器端（不信任内容）                      │
│                                                                     │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐  │
│  │ Workers API   │  │ Durable Obj  │  │  D1 Database             │  │
│  │              │  │              │  │                          │  │
│  │ • 路由请求   │  │ • WS 连线管理│  │ • accounts (digest)      │  │
│  │ • ACL 检查   │  │ • 讯息转发   │  │ • messages_secure        │  │
│  │ • Counter 验 │  │ • 存活侦测   │  │   (envelope=密文)        │  │
│  │   证         │  │ • 缓冲伫列   │  │ • prekey_bundles (公钥)  │  │
│  │ • SDM 验证   │  │              │  │ • dev_keys_backup(密文)  │  │
│  │ • OPAQUE     │  │              │  │ • message_key_vault      │  │
│  │   server     │  │              │  │   (加密 key blob)        │  │
│  └──────────────┘  └──────────────┘  │ • conversation_acl       │  │
│                                      │ • ephemeral_sessions     │  │
│  ┌──────────────┐  ┌──────────────┐  │ • opaque_registrations   │  │
│  │ R2 Storage   │  │ KV Store     │  └──────────────────────────┘  │
│  │              │  │              │                                 │
│  │ • 加密chunks │  │ • Session    │                                 │
│  │ • 加密媒体   │  │   tokens     │                                 │
│  │ (密文blob)   │  │ • Rate limit │                                 │
│  └──────────────┘  └──────────────┘                                 │
└─────────────────────────────────────────────────────────────────────┘
```

## 各边界资料分类

### 边界 1→2（客户端 → 传输层）

| 资料 | 状态 | 说明 |
|------|------|------|
| 讯息 | 密文 | DR 加密后的 envelope（header + iv + ciphertext） |
| 媒体 | 密文 | Per-chunk AES-256-GCM 加密 blob |
| 通话媒体 | 密文 | InsertableStreams AES-GCM per-frame 加密 |
| Prekey Bundle | 公钥 | 仅公开金钥部分（ik_pub, spk_pub, opks[].pub） |
| 认证令牌 | 明文 | account_token 在 HTTP header 中（TLS 保护） |
| OPAQUE KE 讯息 | 协议保护 | OPAQUE 保护下的金钥交换讯息 |
| SDM 参数 | 明文 | UID、CMAC、counter（TLS 保护） |
| Wrapped MK | 密文 | Argon2id + AES-GCM 保护的 MK blob |

### 边界 2→3（传输层 → 伺服器）

与上述相同 — TLS 终止于 Cloudflare Edge，Worker 可见 TLS 内层。

**关键观察**：Cloudflare Workers 运行在 Cloudflare 的隔离沙箱中。Worker 程式码是专案自有的，但 Cloudflare 作为基础设施提供者理论上可存取 Worker 记忆体。此为对 Cloudflare 的信任依赖。

## 各区域可见/不可见资料

### 伺服器可见

| 资料 | 可见位置 | 来源 |
|------|----------|------|
| `account_digest` | HTTP headers, D1 | `web/src/app/api/account.js` |
| `device_id` | HTTP headers, D1 | `web/src/app/core/store.js` |
| `conversation_id` | API payload, D1 | Message routing |
| `counter` (message序号) | `messages_secure.counter` | Server-side validation |
| `timestamp` | `messages_secure.ts` | Message metadata |
| `envelope` (密文) | `messages_secure.envelope` | 加密后的 DR 封包 |
| `media_chunks` (密文) | R2 | 加密后的 chunk blob |
| `prekey_bundle` (公钥) | D1 `prekey_bundles` | X3DH 公开部分 |
| `wrapped_mk` (密文) | API response | Argon2id 保护的 MK blob |
| `opaque_registration` | D1 | OPAQUE 注册记录 |
| NFC UID + CMAC | API request | SDM 交换 |
| WebSocket 连线元资料 | Durable Objects | 连线/断线时间、IP |
| Call signaling | WebSocket relay | offer/answer/ICE candidates |
| Ephemeral session metadata | D1 | session_id, expires_at, guest_digest |

| `contacts.slot_id` | C5 | ✓ 不可逆 hash | HMAC(slot_key, peer_digest)，伺服器无法反推 peer_digest |
| `contacts.encrypted_blob` | C2 | ✗ 密文 | 联络人资料含 peer_digest, is_blocked, 暱称等 |

### 伺服器不可见（设计意图）

| 资料 | 保护机制 | 程式码位置 |
|------|----------|-----------|
| 讯息明文 | DR E2EE | `shared/crypto/dr.js` |
| 媒体明文 | Per-chunk AES-256-GCM | `features/chunked-upload.js` |
| 通话音视讯 | InsertableStreams | `features/calls/key-manager.js` |
| Master Key | 仅客户端记忆体 | `app/core/store.js` _MK_RAW |
| Device Private Keys | 仅客户端记忆体 | `app/core/store.js` _DEVICE_PRIV |
| 使用者密码 | OPAQUE PAKE | `features/opaque.js` |
| DR State | 仅客户端 | `features/dr-session.js` |

## 提升权限风险点

### 1. XSS → 完全金钥存取

- **路径**：若攻击者可在应用页面执行 JavaScript，可读取记忆体中的 `_MK_RAW`、`_DEVICE_PRIV`、所有 DR state
- **影响**：完全破解 E2EE
- **缓解**：CSP headers（`web/src/_headers`）、HTML escaping
- **风险等级**：高
- **位置**：`web/src/app/core/store.js:29-30`（变数定义）

### 2. 伺服器 → Prekey MITM

- **路径**：伺服器替换使用者的 Prekey Bundle，将自己插入为中间人
- **影响**：可解密后续所有讯息
- **缓解**：⚠️ 目前无缓解机制
- **风险等级**：中（需要主动攻击，非被动）
- **位置**：`features/login-flow.js`（prekey publish）、`data-worker/src/worker.js`（prekey fetch）

### 3. Wrapped MK 离线破解

- **路径**：取得 `wrapped_mk` blob（伺服器可见），尝试暴力破解密码
- **影响**：若密码弱，可取得 MK → 解密 device keys → 解密 vault keys → 解密讯息
- **缓解**：Argon2id (m=64MiB, t=3, p=1)
- **风险等级**：中（取决于密码强度）
- **位置**：`web/src/app/crypto/kdf.js`

### 4. Session Token 窃取

- **路径**：XSS 窃取 `x-account-token` header → 冒充使用者呼叫 API
- **影响**：可以使用者身份操作（但无法解密讯息，因为无 MK）
- **缓解**：应改用 httpOnly cookie（⚠️ 目前未实作）
- **风险等级**：中
- **位置**：`web/src/app/core/http.js`、`web/src/app/api/account.js`
