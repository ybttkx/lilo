# Key Management

> 基于 repo 程式码实际扫描。所有金钥类型、用途、储存位置均可回溯至具体档案。

## 金钥种类盘点

### 1. Master Key (MK)

| 属性 | 值 |
|------|-----|
| **用途** | 保护 Device Private Keys 的 KEK（Key Encryption Key） |
| **产生** | `crypto.getRandomValues(new Uint8Array(32))` — 32 bytes 随机 |
| **储存** | 客户端记忆体 (`store.js:_MK_RAW`)，wrapped blob 在伺服器 |
| **保护** | Argon2id (m=64MiB, t=3, p=1) + AES-256-GCM wrapping |
| **生命周期** | 帐号建立时产生，密码变更时重新 wrap |
| **轮替** | 无自动轮替机制 |
| **撤销** | 无明确撤销机制 |
| **程式码** | `app/crypto/kdf.js:75-89`（wrap）、`app/crypto/kdf.js:35-73`（unwrap） |
| **备份** | Wrapped blob 储存在伺服器 `/api/v1/mk/store` |

**Wrapped MK Blob 格式**：
```json
{
  "v": 1,
  "kdf": "argon2id",
  "m": 64,
  "t": 3,
  "p": 1,
  "salt_b64": "<16 bytes base64>",
  "iv_b64": "<12 bytes base64>",
  "ct_b64": "<32 bytes encrypted MK base64>"
}
```

### 2. Identity Key (IK)

| 属性 | 值 |
|------|-----|
| **用途** | X3DH 长期身份金钥，用于签章 SPK |
| **演算法** | Ed25519（签章）/ X25519（DH，via libsodium `crypto_sign_ed25519_pk_to_curve25519` 转换） |
| **产生** | `sodium.crypto_sign_keypair()`（libsodium-wrappers-sumo） |
| **储存** | 私钥：客户端记忆体 + MK-wrapped blob on server |
| **储存** | 公钥：D1 `prekey_bundles.ik_pub` |
| **生命周期** | 装置建立时产生，理论上永久 |
| **轮替** | ⚠️ 无观察到的 IK 轮替机制 |
| **程式码** | `shared/crypto/prekeys.js`（generateInitialBundle） |

### 3. Signed Prekey (SPK)

| 属性 | 值 |
|------|-----|
| **用途** | X3DH 签名预金钥，用于非同步金钥交换 |
| **演算法** | X25519（DH） |
| **产生** | `sodium.crypto_box_keypair()` + IK 签章（libsodium） |
| **签章** | Ed25519 sign(SPK_pub, IK_priv) |
| **储存** | 私钥：客户端记忆体 + MK-wrapped blob |
| **储存** | 公钥 + 签章：D1 `prekey_bundles.spk_pub`, `spk_sig` |
| **轮替** | ⚠️ 无观察到的 SPK 定期轮替机制 |
| **程式码** | `shared/crypto/prekeys.js` |

### 4. One-Time Prekeys (OPKs)

| 属性 | 值 |
|------|-----|
| **用途** | X3DH 一次性预金钥，每次 session 建立消耗一个 |
| **演算法** | X25519（DH） |
| **产生** | `sodium.crypto_box_keypair()`（libsodium），初始 50 个，用完补充 |
| **储存** | 私钥：客户端 MK-wrapped blob（`opk_priv_map`） |
| **储存** | 公钥：D1 `prekey_bundles.opks`（JSON 阵列） |
| **消耗** | 每次 X3DH session 建立消耗一个 OPK |
| **补充** | Login 时检查剩余数量，不足时补充并 republish |
| **程式码** | `shared/crypto/prekeys.js`（generateOpksFrom） |
| **追踪** | `next_opk_id` 单调递增 |

### 5. Double Ratchet State

| 属性 | 值 |
|------|-----|
| **用途** | 维护 per-conversation 的加密状态 |
| **包含** | `rk`（Root Key）、`ckS`（Send Chain Key）、`ckR`（Receive Chain Key）、ratchet keypair、counters |
| **产生** | X3DH 完成后初始化 |
| **储存** | 客户端记忆体 + 持久化快照 |
| **轮替** | 每次 DH ratchet（收到新 ephemeral key 时）自动轮替 |
| **程式码** | `shared/crypto/dr.js`（drEncryptText, drDecryptText） |

**DR State 结构**：
```
{
  rk: Uint8Array(32),           // Root Key
  ckS: Uint8Array(32),          // Send Chain Key
  ckR: Uint8Array(32) | null,   // Receive Chain Key
  Ns: number,                    // Send counter
  Nr: number,                    // Receive counter
  PN: number,                    // Previous send counter
  myRatchetPriv: Uint8Array(32), // Current ephemeral private key
  myRatchetPub: Uint8Array(32),  // Current ephemeral public key
  theirRatchetPub: Uint8Array(32) | null, // Peer's ephemeral key
  skippedKeys: Map              // Out-of-order message key cache
}
```

### 6. Message Keys

| 属性 | 值 |
|------|-----|
| **用途** | 个别讯息的对称加密金钥 |
| **演算法** | AES-256-GCM |
| **产生** | KDF_CK: HKDF-SHA256(chain_key) → split 64 bytes → (message_key, next_chain_key) |
| **储存** | Message Key Vault（加密后储存在 D1） |
| **生命周期** | 使用后持久化至 vault 以供历史讯息回放 |
| **程式码** | `shared/crypto/dr.js`（kdfCK） |

### 7. Media Chunk Key

| 属性 | 值 |
|------|-----|
| **用途** | 媒体档案 per-chunk 加密金钥 |
| **演算法** | AES-256-GCM |
| **产生** | HKDF-SHA256(file_key, chunk_index) — ⚠️ 待确认具体衍生逻辑 |
| **储存** | 金钥资讯在 manifest 中（manifest 加密为讯息的一部分） |
| **生命周期** | 上传完成后，金钥保留在 manifest 中 |
| **程式码** | `features/chunked-upload.js` |

### 8. Call E2EE Key

| 属性 | 值 |
|------|-----|
| **用途** | 通话媒体 per-frame 加密金钥 |
| **演算法** | AES-GCM with counter-based nonce |
| **产生** | HKDF from shared DR secret — ⚠️ 待确认具体衍生机制 |
| **储存** | 客户端记忆体 |
| **轮替** | 每 1 分钟自动轮换 |
| **程式码** | `features/calls/key-manager.js` |

### 9. Invite Dropbox Key

| 属性 | 值 |
|------|-----|
| **用途** | 加密联络人邀请资料（invite dropbox envelope） |
| **演算法** | X25519 ECDH → HKDF-SHA256 → AES-256-GCM |
| **产生** | 每次邀请产生 ephemeral X25519 keypair，与 owner 公钥 ECDH |
| **HKDF info tag** | `'contact-init/dropbox/v1'` |
| **IV** | 12 bytes random |
| **金钥验证** | 要求 32 bytes（X25519 标准） |
| **程式码** | `app/crypto/invite-dropbox.js` |

### 10. Contact Backup Key

| 属性 | 值 |
|------|-----|
| **用途** | 加密联络人备份（contact-secrets snapshot） |
| **演算法** | HKDF-SHA256(MK, 'contact-storage-v1') → AES-256-GCM |
| **产生** | 从 Master Key 衍生 |
| **IV** | 12 bytes random per backup |
| **储存格式** | `iv_b64:ct_b64` |
| **程式码** | `features/contact-backup.js:762-778` |

### 11. Contact Slot Key

| 属性 | 值 |
|------|-----|
| **用途** | 计算联络人的不可逆 slot_id，隐藏 peer_digest 不让伺服器知道联络人关系 |
| **演算法** | HMAC-SHA256 |
| **产生** | HKDF-SHA256(MK, 'contact-slot-v1') → 256-bit HMAC key |
| **slot_id 计算** | `HMAC-SHA256(slot_key, peer_digest.toUpperCase())` → base64url |
| **储存** | 仅客户端记忆体（每次使用时从 MK 即时衍生，不持久化） |
| **特性** | 确定性（同一 MK + 同一 peer → 同一 slot_id）；不可逆（伺服器无法从 slot_id 反推 peer_digest） |
| **程式码** | `features/contacts.js`（`deriveContactSlotKey`, `deriveContactSlotId`） |

### 12. Group Shared Key

| 属性 | 值 |
|------|-----|
| **用途** | 群组讯息加密（所有成员共用同一金钥） |
| **产生** | `crypto.getRandomValues(32 bytes)` → `deriveConversationContextFromSecret()` |
| **分发** | 建立群组时分发给所有成员 |
| **特性** | 所有成员持有相同金钥，无 per-device 区分 |
| **程式码** | `features/groups.js:67-100` |

## 金钥传递方式

```
                    Password
                       │
                   Argon2id
                       │
                      KEK ──────── wrap/unwrap ──── MK (Master Key)
                                                     │
                                            HKDF + AES-GCM
                                                     │
                                              Device Private
                                              ┌──────┴──────┐
                                              │              │
                                          IK (Ed25519)   SPK (X25519)
                                              │              │
                                         Sign(SPK)     X3DH DH
                                              │              │
                                              └──────┬───────┘
                                                     │
                                                   X3DH
                                                     │
                                          ┌──── Root Key ────┐
                                          │                   │
                                    Send Chain Key      Receive Chain Key
                                          │                   │
                                    KDF_CK                KDF_CK
                                          │                   │
                                    Message Key          Message Key
                                          │                   │
                                    AES-GCM              AES-GCM
                                    Encrypt              Decrypt
```

## 金钥储存位置总览

| 金钥 | 客户端记忆体 | sessionStorage | localStorage | 伺服器 D1 | 伺服器 R2 |
|------|-------------|---------------|-------------|-----------|-----------|
| MK (明文) | ✓ | ✗ | ✗ | ✗ | ✗ |
| MK (wrapped) | ✓ | ✗ | ✗ | ✓ | ✗ |
| IK private | ✓ | ✗ | ✗ | ✗ (in wrapped blob) | ✗ |
| IK public | ✓ | ✗ | ✗ | ✓ | ✗ |
| SPK private | ✓ | ✗ | ✗ | ✗ (in wrapped blob) | ✗ |
| SPK public | ✓ | ✗ | ✗ | ✓ | ✗ |
| OPK privates | ✓ | ✗ | ✗ | ✗ (in wrapped blob) | ✗ |
| OPK publics | ✗ | ✗ | ✗ | ✓ | ✗ |
| DR state | ✓ | ✗ | ✗ (contact-secrets) | ✗ | ✗ |
| Message keys | 暂存 | ✗ | ✗ | ✓ (vault, encrypted) | ✗ |
| Call keys | ✓ | ✗ | ✗ | ✗ | ✗ |
| Media keys | 暂存 | ✗ | ✗ | ✗ (in encrypted manifest) | ✗ |
| Contact slot key | ✓ (即时衍生) | ✗ | ✗ | ✗ | ✗ |

## 装置更换影响

| 场景 | 影响 | 恢复机制 |
|------|------|----------|
| 同装置重新登入 | MK unwrap → device keys restore → DR state 从 contact-secrets 恢复 | 正常流程 |
| 新装置（有备份） | 从伺服器取得 wrapped blob → unwrap with password | Contact secrets backup restore |
| 新装置（无备份） | 生成新 IK/SPK/OPKs → 所有现有 DR session 需重建 | 对方需重新建立 session |
| 密码变更 | MK 不变，重新 wrap MK with 新密码衍生的 KEK | 所有既有金钥保持不变 |
| NFC 卡遗失 | ⚠️ 无法登入（SDM 认证失败） | ⚠️ 无自助恢复机制 |

## 待确认与未完整实作

1. ⚠️ **IK 轮替**：目前无观察到的 IK 定期轮替机制。Signal 协议建议定期轮替
2. ⚠️ **SPK 轮替**：目前无观察到的 SPK 定期轮替机制。Signal 协议建议每 1-7 天轮替
3. ⚠️ **Skipped Key 限制**：DR skipped message key cache 的最大容量需确认
4. ⚠️ **Message Key Vault 加密方式**：vault 中的 `encrypted_key_blob` 使用何种金钥加密需确认
5. ⚠️ **Contact Secrets 加密**：localStorage 中的联络人快照的加密金钥衍生方式需确认
6. ⚠️ **Call Key 衍生**：通话金钥如何从 DR shared secret 衍生需确认
7. ⚠️ **Multi-device DR session sync**：目前假设单装置，多装置场景下 DR state 不同步
