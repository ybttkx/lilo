# Known Limitations

> 基于 repo 程式码扫描，诚实列出目前已知限制和尚未完整实作的安全性质。

## 1. 密码学限制

### 1.1 ~~无 Prekey Bundle 带外验证~~ ✅ 已实作

- **现状**：已实作 TOFU（Trust-on-First-Use）和 Safety Number 带外验证
  - TOFU：首次 X3DH 时储存 peer Identity Key，后续 handshake 侦测 key 变更（`contact-secrets.js:checkAndStorePeerIk`）
  - Safety Number：60 位数字指纹供使用者带外比对（`safety-number.js:computeSafetyNumber`）
  - Key 变更时触发 `dr:identity-key-changed` 事件通知 UI
- **残余风险**：首次连线仍信任伺服器（TOFU 固有限制），使用者需主动比对 Safety Number 才能完全排除 MITM
- **位置**：`dr-session.js`（ensureDrSession, bootstrapDrFromGuestBundle）、`contact-secrets.js`、`safety-number.js`

### 1.2 IK/SPK 无定期轮替

- **现状**：Identity Key 和 Signed Prekey 在装置建立后不会自动轮替
- **Signal 建议**：SPK 应每 1-7 天轮替
- **风险**：长期使用同一 SPK 增加金钥泄漏的影响范围
- **位置**：`shared/crypto/prekeys.js`

### 1.3 Message Key Vault 降低前向保密效果

- **现状**：解密后的 message key 储存在伺服器端 vault（加密保护），用于历史讯息回放
- **影响**：若 vault 加密金钥泄漏，历史讯息可被解密；纯 DR 的前向保密被 vault 机制部分抵消
- **设计取舍**：牺牲部分前向保密以支援历史讯息回放功能
- **位置**：`features/message-key-vault.js`

### 1.4 JavaScript 密码学的固有限制

- **Side-channel**：JavaScript 执行受 JIT 编译器影响，timing attack 难以完全防护
- **记忆体管理**：无法确保金钥材料在使用后被安全擦除（GC 不保证立即清除）
- **随机数**：依赖浏览器 `crypto.getRandomValues()` 实作品质

## 2. 协议限制

### 2.1 单装置假设

- **现状**：系统假设每个帐号在同一时间只使用一个装置（`docs/messages-flow-spec.md:15-17`）
- **影响**：多装置场景下 DR state 不同步，可能导致讯息解密失败
- **位置**：`docs/messages-flow-spec.md`

### 2.2 B Route (Live Decrypt) 预设关闭

- **现状**：messages-flow 的 live decrypt 路径（B route）已实作但预设关闭（`USE_MESSAGES_FLOW_LIVE=false`）
- **影响**：离线 catch-up 和 gap-fill 机制可能使用 legacy 逻辑
- **位置**：`features/messages-flow/live/coordinator.js`

### 2.3 Counter Gap 处理

- **现状**：侦测到 counter gap 时的具体行为需进一步确认
- **风险**：若 gap 处理不当，可能导致讯息遗失或重复
- **位置**：`features/messages-flow/gap-queue.js`

## 3. 平台限制

### 3.1 浏览器安全限制

- **记忆体保护**：浏览器无法提供 `mlock()` 或安全记忆体区域
- **Tab 隔离**：同源 tab 共享 localStorage，跨 tab 攻击面
- **Developer Console**：记忆体中金钥可透过 DevTools 读取
- **扩充套件**：恶意浏览器扩充套件可读取页面 DOM 和记忆体

### 3.2 Argon2id 在低端装置的效能

- **现状**：m=64MiB 可能在低端行动装置导致 OOM 或极慢的登入体验
- **位置**：`app/crypto/kdf.js`

### 3.3 WebRTC 相容性

- **现状**：InsertableStreams（Encoded Transform）不被所有浏览器支援
- **影响**：部分浏览器可能无法使用通话 E2EE
- **位置**：`features/calls/key-manager.js`

## 4. 架构限制

### 4.1 Cloudflare 依赖

- **现状**：系统完全依赖 Cloudflare 基础设施（Pages, Workers, D1, R2, KV, Durable Objects）
- **风险**：Cloudflare 服务中断 = 系统不可用；Cloudflare 作为 metadata 可见方
- **不可迁移性**：Durable Objects 是 Cloudflare 专有 API

### 4.2 无离线讯息支援（超出暂存）

- **现状**：使用者离线时，讯息由伺服器暂存。但长时间离线后的 catch-up 机制依赖 B route（目前预设关闭）
- **位置**：`features/messages-flow/live/`

### 4.3 帐号恢复

- **现状**：无自助密码恢复机制。NFC 卡遗失 + 忘记密码 = 帐号永久锁定
- **设计取舍**：零知识设计的固有代价

## 5. README 与实际可能的差异

| README 宣称 | 实际状况 | 说明 |
|-------------|----------|------|
| 「前向保密 + 后向保密」 | 部分正确 | Message Key Vault 降低了部分前向保密效果 |
| 「零知识架构」 | 大致正确 | 伺服器仍可见大量 metadata（社交图谱、时间、大小） |
| 「抗重放攻击」 | 正确 | Counter 验证在客户端和伺服器端实作 |
| 「无 Fallback 政策」 | 正确 | DR 实作中明确宣告，程式码可验证 |
| 「InsertableStreams E2EE」 | 正确但有限制 | 不支援 InsertableStreams 的浏览器无法使用 |
| 「金钥每 1 分钟自动轮换」（通话） | ✅ 确认 | `key-manager.js` 的 `startRotationTimer` → `rotateEpoch` |

## 6. 需要未来第三方审查的区域

1. **Double Ratchet 实作** — `shared/crypto/dr.js` — 自订实作，非使用已审计函式库
2. **X3DH 实作** — `shared/crypto/dr.js` — 同上
3. ~~**Ed25519 ↔ X25519 转换**~~ — ✅ `shared/crypto/ed2curve.js` — 已从自订 field arithmetic 替换为 `libsodium-wrappers-sumo` 内建 `crypto_sign_ed25519_pk_to_curve25519()`（经审计），不再需要独立审计
4. **AEAD 封装** — `shared/crypto/aead.js` — 自订封装层
5. **Per-chunk 加密** — `features/chunked-upload.js` — 自订 chunk 加密流程
6. **Call E2EE** — `features/calls/key-manager.js` — 自订 InsertableStreams 加密
7. **Message Key Vault 加密** — `features/message-key-vault.js` — 加密方式需审计
8. **OPAQUE 整合** — `features/opaque.js` — 与 opaque-ts 的整合逻辑
9. **Invite Dropbox 加密** — `app/crypto/invite-dropbox.js` — 邀请加密机制
10. ~~**JWT 验证**~~ — ✅ 已迁移至 `jose` 套件（经安全审计），不再需要独立审计
