# Protocol Overview

> 基于 repo 程式码扫描。描述系统各协议的实际实作状态。

## 1. 注册流程

### 1.1 NFC SDM 交换

```
NFC Card (NTAG424 DNA)          Client                      Server
───────────────────             ──────                      ──────
       │ 使用者触碰 NFC          │                           │
       │──── UID + CMAC ───────▶│                           │
       │     + counter           │                           │
       │                         │── POST /auth/sdm/exchange─▶│
       │                         │   { uid, sdmmac,          │
       │                         │     sdmcounter, nonce }   │
       │                         │                           │── CMAC 验证
       │                         │                           │── Counter 检查
       │                         │◀── { session, has_mk,  ───│
       │                         │     wrapped_mk,           │
       │                         │     account_token,        │
       │                         │     account_digest }      │
```

- 来源：`features/sdm.js:27-43`（URL 解析）、`features/login-flow.js:193-241`（exchange）
- `session` 为一次性 token（~60 秒有效）
- `account_digest` 为 UID 的 HMAC 衍生
- SDM 验证在伺服器端完成（`worker.js`）

### 1.2 OPAQUE 注册

```
Client                                              Server
──────                                              ──────
  │── OPAQUE RegistrationRequest ──────────────────▶│
  │   POST /auth/opaque/register-init               │
  │   { account_digest, client_request }             │
  │                                                  │
  │◀── OPAQUE RegistrationResponse ─────────────────│
  │                                                  │
  │── client.registerFinish(response) ──────────────▶│
  │   POST /auth/opaque/register-finish              │
  │   { account_digest, registration_record }        │
  │                                                  │── 储存 registration
  │◀── { ok: true } ───────────────────────────────│     record 至 D1
```

- 来源：`features/opaque.js:38-70`
- 使用 `@cloudflare/opaque-ts@0.7.5`（CDN 载入 + SRI）
- 密码永远不离开客户端

### 1.3 Master Key 建立

```
Client                                              Server
──────                                              ──────
  │ 产生 MK = crypto.getRandomValues(32 bytes)       │
  │                                                  │
  │ KEK = Argon2id(password, random_salt)             │
  │ wrapped_mk = AES-GCM(KEK, IV, MK)               │
  │                                                  │
  │── POST /mk/store ──────────────────────────────▶│
  │   { session, wrapped_mk_blob }                   │── 储存 blob
  │                                                  │
  │◀── { ok: true } ───────────────────────────────│
```

- 来源：`app/crypto/kdf.js:75-89`、`features/login-flow.js:397-420`

### 1.4 Device Key 建立

```
Client                                              Server
──────                                              ──────
  │ 产生 IK = Ed25519 keypair                        │
  │ 产生 SPK = X25519 keypair                        │
  │ SPK_sig = Ed25519.sign(SPK_pub, IK_priv)         │
  │ 产生 50x OPK = X25519 keypairs                   │
  │                                                  │
  │── POST /prekeys/publish ───────────────────────▶│
  │   { ik_pub, spk_pub, spk_sig, opks[] }          │── 储存 prekey bundle
  │                                                  │
  │ wrapped_dev = HKDF(MK) + AES-GCM(device_priv)   │
  │                                                  │
  │── POST /devkeys/store ─────────────────────────▶│
  │   { wrapped_blob }                               │── 储存 encrypted blob
  │                                                  │
  │◀── { ok: true } ───────────────────────────────│
```

- 来源：`features/login-flow.js:459-626`、`shared/crypto/prekeys.js`

## 2. 登入流程

```
1. SDM Exchange (同注册 1.1)
   → 取得 account_token, account_digest, wrapped_mk

2. OPAQUE Login
   Client                                          Server
   ──────                                          ──────
     │── client.authInit(password) ─────────────▶│
     │   POST /auth/opaque/login-init            │
     │   { account_digest, KE1 }                 │
     │                                            │
     │◀── { KE2 } ──────────────────────────────│
     │                                            │
     │── client.authFinish(KE2) ────────────────▶│
     │   POST /auth/opaque/login-finish          │
     │   { account_digest, KE3 }                 │
     │                                            │── 验证 KE3
     │◀── { session_key_b64 } ──────────────────│

3. MK Unwrap
   wrapped_mk → Argon2id(password, salt) → KEK → AES-GCM decrypt → MK

4. Device Key Restore
   POST /devkeys/fetch → wrapped_blob → HKDF(MK) + AES-GCM → device_priv
   → 检查/补充 OPKs → POST /prekeys/publish (if needed)
```

- 来源：`features/login-flow.js:193-636`

## 3. Session 建立 (X3DH)

```
Alice (initiator)                                   Bob (responder)
─────────────────                                   ───────────────
  │── 取得 Bob 的 Prekey Bundle ────────────────────│
  │   { ik_pub, spk_pub, spk_sig, opk }            │
  │                                                  │
  │ 验证 spk_sig (Ed25519 verify)                    │
  │                                                  │
  │ 生成 ephemeral keypair (ek)                      │
  │                                                  │
  │ DH1 = X25519(IK_priv_A, SPK_pub_B)              │
  │ DH2 = X25519(EK_priv, IK_pub_B)                 │
  │ DH3 = X25519(EK_priv, SPK_pub_B)                │
  │ DH4 = X25519(EK_priv, OPK_pub_B)                │
  │                                                  │
  │ SK = HKDF(DH1 || DH2 || DH3 || DH4)             │
  │ → 初始化 DR state: rk=SK, ckS=..., ckR=null     │
  │                                                  │
  │── 首则讯息 + { ik_pub_A, ek_pub, opk_id } ─────▶│
  │                                                  │
  │                                                  │ DH1 = X25519(SPK_priv_B, IK_pub_A)
  │                                                  │ DH2 = X25519(IK_priv_B, EK_pub)
  │                                                  │ DH3 = X25519(SPK_priv_B, EK_pub)
  │                                                  │ DH4 = X25519(OPK_priv_B, EK_pub)
  │                                                  │
  │                                                  │ SK = HKDF(DH1 || DH2 || DH3 || DH4)
  │                                                  │ → 初始化 DR state
```

- 来源：`shared/crypto/dr.js`（x3dhInitiate, x3dhRespond）

## 4. 讯息收送

### 4.1 讯息加密（发送）

```
plaintext
  │
  ├── 如果需要 DH ratchet:
  │     生成新 ephemeral keypair
  │     DH = X25519(new_ek_priv, their_ratchet_pub)
  │     (rk, ckS) = KDF_RK(rk, DH)
  │
  ├── KDF_CK(ckS) → (message_key, next_ckS)
  │     ckS = next_ckS
  │     Ns += 1
  │
  ├── iv = crypto.getRandomValues(12 bytes)
  │
  ├── aad = buildDrAad({ version, deviceId, counter: Ns })
  │
  └── ciphertext = AES-GCM(message_key, iv, plaintext, aad)

  → { header: { dr:1, v, device_id, ek_pub_b64, pn, n }, iv_b64, ciphertext_b64 }
```

- 来源：`shared/crypto/dr.js` drEncryptText

### 4.2 讯息解密（接收）

```
{ header, iv_b64, ciphertext_b64 }
  │
  ├── 如果 header.ek_pub != state.theirRatchetPub:
  │     DH ratchet（接收侧）
  │     保存 skipped keys
  │
  ├── 如果 header.n < state.Nr:
  │     尝试 skipped key cache
  │     若无 cache → 拒绝（重放或乱序）
  │
  ├── KDF_CK 推进至 header.n
  │     中间 keys 加入 skipped cache
  │
  ├── 重建 aad
  │
  └── plaintext = AES-GCM.decrypt(message_key, iv, ciphertext, aad)

  ✓ 解密成功 → vaultPut(message_key) 供历史回放
  ✗ 解密失败 → 直接失败（无 fallback/retry）
```

- 来源：`shared/crypto/dr.js` drDecryptText

## 5. 附件 / 媒体处理

```
使用者选择档案
  │
  ├── 格式侦测
  │     ├── 影片 → WebCodecs 转码至 720p H.264 fMP4
  │     └── 非影片 → 直接处理
  │
  ├── 分 chunk（⚠️ chunk 大小待确认）
  │
  ├── Per-chunk 加密:
  │     chunk_key = HKDF(file_key, chunk_info_tag)
  │     chunk_iv = random 12 bytes
  │     encrypted_chunk = AES-256-GCM(chunk_key, chunk_iv, chunk_data)
  │
  ├── 上传 encrypted chunks 至 R2
  │     POST /media/upload-chunk (presigned URL)
  │
  ├── 产生 manifest:
  │     { chunks: [{ url, iv, ... }], total_size, ... }
  │
  └── manifest 作为讯息内容经 DR 加密发送
```

- 来源：`features/chunked-upload.js`、`features/chunked-download.js`

## 6. WebRTC 通话

```
Caller                     Signaling (WebSocket)              Callee
──────                     ─────────────────────              ──────
  │── call-invite ─────────────────────────────────────────▶│
  │◀──────────────────────────────────────── call-accept ───│
  │                                                          │
  │── SDP offer + ICE ─────────────────────────────────────▶│
  │◀───────────────────────────────── SDP answer + ICE ─────│
  │                                                          │
  │◀═══════════════════ DTLS/SRTP ════════════════════════▶│
  │                                                          │
  │    InsertableStreams E2EE:                                │
  │    frame → AES-GCM(call_key, counter_nonce, frame) →    │
  │    encrypted frame via SRTP                              │
  │                                                          │
  │    Key rotation: every 1 minute                          │
  │    Nonce: counter-based (防重放)                          │
```

- 来源：`features/calls/media-session.js`、`features/calls/key-manager.js`

## 7. 版本控制与相容性

### 7.1 DR Envelope Version

- **目前版本**：`v: 1`（`header.v` 栏位）
- **AAD 包含版本**：`buildDrAad({ version })` — version mismatch 导致解密失败
- 来源：`shared/crypto/dr.js`

### 7.2 Wrapped MK Blob Version

- **目前版本**：`v: 1`
- **格式**：`{ v:1, kdf:'argon2id', m, t, p, salt_b64, iv_b64, ct_b64 }`
- 来源：`app/crypto/kdf.js`

### 7.3 Message Key Vault

- ⚠️ vault entry 格式版本待确认

### 7.4 媒体 Manifest

- **目前版本**：v3（README 中提及）
- ⚠️ manifest 具体结构待从 chunked-upload.js 确认

## 8. 自订协议 / Envelope 格式

### 8.1 DR Encrypted Packet

```json
{
  "aead": "aes-256-gcm",
  "header": {
    "dr": 1,
    "v": 1,
    "device_id": "uuid",
    "ek_pub_b64": "base64(ephemeral_public_key)",
    "pn": 0,
    "n": 42
  },
  "iv_b64": "base64(12_bytes)",
  "ciphertext_b64": "base64(encrypted_data)",
  "message_key_b64": "base64(32_bytes)"
}
```

- `dr: 1` — Double Ratchet 版本
- `v: 1` — AAD version
- `pn` — Previous send counter
- `n` — Current send counter
- `message_key_b64` — ⚠️ 待确认：是否在传输中包含或仅用于 vault

### 8.2 WebSocket Message Envelope

```json
{
  "type": "secure-message",
  "conversationId": "uuid",
  "deviceId": "uuid",
  "counter": 42,
  "envelope": "base64(DR_encrypted_packet)",
  "ts": 1710000000000,
  "senderAccountDigest": "hex"
}
```

### 8.3 Ephemeral Message Envelope

```json
{
  "type": "ephemeral-message",
  "conversationId": "uuid",
  "header": { "counter": 1, "deviceId": "eph-xxx", "version": 1 },
  "iv_b64": "base64",
  "ciphertext_b64": "base64",
  "ts": 1710000000000
}
```

## 9. 协议缺口

1. ⚠️ 缺乏正式协议规格文件（目前仅有实作，无独立 spec）
2. ⚠️ 自订 DR 实作未经第三方审计
3. ⚠️ AAD 结构的确切二进位格式需要明确文件化
4. ⚠️ 媒体 manifest 格式需要正式文件化
5. ⚠️ Key Vault 加密方式需要正式文件化
6. ⚠️ 群组讯息加密模型（是否为 N 个 pairwise DR session）需确认
7. ✅ ~~密码学原语使用未审计函式库（TweetNaCl + 手刻 ed2curve）~~ — 已替换为 `libsodium-wrappers-sumo`（经多家安全公司审计），Ed25519→X25519 转换改用 libsodium 内建函式
