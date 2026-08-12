# Data Classification

> 基于 repo 程式码和资料库 schema 实际扫描。所有表格可回溯至 migration 档案和程式码。

## 分类定义

| 等级 | 定义 | 保护要求 |
|------|------|----------|
| **C1 — 最高机密** | 泄漏导致加密系统完全失效 | 仅存于客户端记忆体，禁止持久化 |
| **C2 — 高机密** | 泄漏导致部分讯息可被解密 | 加密储存，存取受控 |
| **C3 — 机密** | 泄漏暴露使用者社交图谱 | 加密或存取控制 |
| **C4 — 敏感** | 泄漏暴露使用模式 | 存取控制 |
| **C5 — 公开** | 设计上可公开 | 无特殊要求 |

## 客户端资料

### 记忆体中（In-Memory Only）

| 资料 | 分类 | 变数位置 | 生命周期 |
|------|------|----------|----------|
| Master Key (MK) | C1 | `store.js:_MK_RAW` | Login → Logout/Tab close |
| Device Private (IK priv, SPK priv, OPK priv) | C1 | `store.js:_DEVICE_PRIV` | Login → Logout/Tab close |
| DR State (rk, ckS, ckR, ratchet keys) | C1 | DR session holders | Per-conversation active |
| Message Key (per-message AES key) | C2 | 解密时暂存 | 解密操作完成后销毁 |
| 使用者密码 | C1 | 暂存于 login flow | Login 完成后清除 |
| 解密后讯息明文 | C1 | DOM / 变数 | UI 显示期间 |
| 解密后媒体明文 | C1 | Blob URL / 变数 | UI 显示期间 |
| OPAQUE session key | C1 | 暂存 | OPAQUE 流程完成后丢弃 |
| Call E2EE key | C1 | `key-manager.js` | 通话期间，每 1 分钟轮换 |
| Cached media stream | C4 | `_cachedMediaStream` | 60 秒后释放 |

### sessionStorage

| 资料 | 分类 | Key | 加密？ | 说明 |
|------|------|-----|--------|------|
| Device ID | C4 | `device_id` | 否 | UUID，装置识别 |
| Device Counter | C4 | `deviceCounter:*` | 否 | 讯息序号 |
| Wrapped Device Handoff | C2 | `WRAPPED_DEV_HANDOFF` | 是 (AES-GCM) | 跨 tab 金钥传递 |
| Ephemeral session state | C4 | 各 ephemeral keys | 否 | 临时对话暂存 |
| Pending vault puts | C4 | `pendingVaultPuts` | 否 | 待上传的 vault 项目 |

### localStorage

| 资料 | 分类 | Key | 加密？ | 说明 |
|------|------|-----|--------|------|
| Contact Secrets Snapshot | C2 | `contactSecrets-v2` | 是 (MK 加密) | 联络人金钥快照 |
| Delivery intents | C4 | `deliveryIntents` | 部分 | 讯息传送意图 |

**⚠️ 注意**：localStorage 在浏览器关闭后**不会**被清除。若使用者登出但未明确清除 localStorage，加密的联络人快照仍残留在装置上。

## 伺服器端资料 (D1 Database)

> 来源：`data-worker/migrations/0001_consolidated.sql` 至 `0011_add_pending_key_exchange.sql`

### accounts 表

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `account_digest` | C4 | ✓ 明文 | 帐号 HMAC 摘要（衍生自 NFC UID） |
| `pairing_code` | C4 | ✓ 明文 | 配对码 |
| `brand`, `brand_*` | C5 | ✓ 明文 | 品牌元资料 |
| `created_at` | C4 | ✓ 明文 | 帐号建立时间 |

### opaque_registrations 表

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `registration_record` | C3 | ✓ 但无法推导密码 | OPAQUE 注册记录 |
| `server_id` | C4 | ✓ 明文 | OPAQUE 伺服器 ID |

### prekey_bundles 表

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `ik_pub` | C5 | ✓ 公钥 | Identity Key 公开部分 |
| `spk_pub`, `spk_sig` | C5 | ✓ 公钥+签章 | Signed Prekey 公开部分 |
| `opks` (JSON) | C5 | ✓ 公钥阵列 | One-Time Prekeys 公开部分 |

### dev_keys_backup 表

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `wrapped_blob` | C2 | ✗ 密文 | MK 加密的装置私钥 blob |

### messages_secure 表（Zero-Meta Phase 0-B 后）

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `id` | C4 | ✓ 明文 | 讯息 UUID |
| `conversation_id` | C4 | ✓ 明文 | 对话识别 |
| `sender_digest` | C4 | ✓ 明文 | 发送者摘要 |
| `counter` | C4 | ✓ 明文 | 讯息序号 |
| `envelope` | C1 | ✗ 密文 | DR 加密封包（header + iv + ciphertext） |
| `ts` | C4 | ✓ 明文 | 时间戳 |
| `sender_device_id` | C4 | ✓ 明文 | 发送装置 ID |
| `receiver_device_id` | — | ✗ 一律 NULL | Phase 0-B 后不再写入（单装置架构下冗余） |
| `header_counter` | C4 | ✓ 明文 | DR header 中的 counter |

### message_key_vault 表

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `conversation_id` | C4 | ✓ 明文 | 对话识别 |
| `header_counter` | C4 | ✓ 明文 | 对应的讯息 counter |
| `encrypted_key_blob` | C2 | ✗ 密文 | 加密的讯息金钥 |

### contacts 表（Zero-Meta Phase 0-A/0-B 后）

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `owner_digest` | C4 | ✓ 明文 | 拥有者帐号摘要 |
| `slot_id` | C5 | ✓ 不可逆 hash | `HMAC-SHA256(slot_key, peer_digest)` — 伺服器无法反推 |
| `peer_digest` | — | ✗ 新格式为 NULL | 旧格式残留，迁移后自动清除 |
| `encrypted_blob` | C2 | ✗ 密文 | AES-256-GCM(contact_storage_key) 加密的联络人资料 |
| `is_blocked` | — | ✗ 新格式固定 0 | 实际值在加密 blob 内（伺服器不可见） |
| `updated_at` | C5 | ✓ 每日精度 | Phase 0-B 后截断至天（`/86400*86400`），伺服器仅见日期不见精确时间 |

### conversation_acl 表（Zero-Meta Phase 0-B 后）

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `conversation_id` | C4 | ✓ 明文 | 对话 ID |
| `account_digest` | C4 | ✓ 明文 | 参与者摘要 |
| `role` | — | ✗ 一律 NULL | Phase 0-B 后不再写入明文角色 |

### ephemeral_invites / ephemeral_sessions 表

| 栏位 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| `token` | C3 | ✓ 明文 | 一次性邀请 token |
| `prekey_bundle_json` | C5 | ✓ 公钥 | Owner 的 Prekey Bundle |
| `guest_digest` | C4 | ✓ 明文 | Guest 临时摘要 |
| `expires_at` | C4 | ✓ 明文 | 过期时间 |
| `pending_key_exchange_json` | C5 | ✓ 公钥 | Guest 的公开金钥 bundle |

## R2 Storage (Object Storage)

| 资料 | 分类 | 伺服器可否读取 | 说明 |
|------|------|---------------|------|
| 媒体 chunks | C1 (密文保护) | ✗ 密文 | Per-chunk AES-256-GCM 加密 |
| 头像图片 | C4 | ✗ 密文 | ✅ 已确认：头像使用 AES-256-GCM + HKDF(MK, random_salt) 加密上传（`.enc`） |
| Chunk metadata | C4 | ✓ 明文 | R2 key（路径结构可能泄漏 account/conversation 关联） |

## 资料存留风险

| 位置 | 风险 | 建议 |
|------|------|------|
| D1 `messages_secure` | 密文持久储存，若未来加密被破解可解密 | 设定 TTL 或定期清理 |
| D1 `message_key_vault` | 加密的金钥持久储存 | 同上 |
| R2 media chunks | 加密 chunks 持久储存 | 同上 |
| localStorage `contactSecrets-v2` | 登出后残留 | 登出时明确清除 |
| sessionStorage | 浏览器崩溃时可能残留 | 依赖浏览器清理 |
| D1 `opaque_registrations` | OPAQUE 记录持久储存 | 低风险（OPAQUE 设计可公开） |
| Server logs (Cloudflare) | ⚠️ 待确认：是否记录 API request body | 应仅记录路由和状态码 |

## 伺服器理论上不应看见但需确认的资料

| 资料 | 宣称 | 需确认 |
|------|------|--------|
| 讯息明文 | 不可见 | ✓ 已确认（envelope 为密文） |
| 媒体明文 | 不可见 | ✓ 已确认（per-chunk 加密） |
| 密码 | 不可见 | ✓ 已确认（OPAQUE 保护） |
| Master Key | 不可见 | ✓ 已确认（wrapped blob，Argon2id 保护） |
| Device Private Keys | 不可见 | ✓ 已确认（wrapped blob，MK 保护） |
| 头像图片 | ⚠️ 待确认 | 需检查上传流程是否加密 |
| 群组成员列表 | 可见 | ✓ `conversation_acl` 表为明文 |
| 联络人列表 | ✅ 已缓解 | `contacts` 表已透过 Zero-Meta 0-A 隐藏 `peer_digest`（改用不可逆 slot_id）。`invite_dropbox` 表仍可推知邀请关系 |
| 通话时长 | 可见 | WebSocket signaling timestamps 可推算 |
| 讯息是否已读 | 可见 | ⚠️ 需确认 receipt 机制 |
