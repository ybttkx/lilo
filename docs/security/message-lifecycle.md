# Message Lifecycle Security

> 基于 repo 程式码扫描。追踪一则讯息从发送到接收的完整安全生命周期。

## 1. 发送端生命周期

```
使用者输入明文
    │
    ▼
┌─── Step 1: DR State 查找 ───┐
│ 从 contact-secrets 取得      │
│ per-conversation DR state    │
│ (rk, ckS, Ns, myRatchetKey) │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 2: Chain Key 推进 ──┐
│ KDF_CK(ckS)                 │
│ = HKDF(ckS, 'dr-ck',        │
│         'chain', 64B)        │
│ → message_key (前32B)        │
│ → next_ckS (后32B)          │
│ Ns += 1                     │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 3: 加密 ────────────┐
│ iv = crypto.getRandomValues   │
│       (new Uint8Array(12))    │
│                               │
│ aad = `v:1;d:{deviceId};     │
│        c:{Ns}`                │
│                               │
│ ciphertext = AES-256-GCM(    │
│   message_key, iv,            │
│   plaintext, aad)             │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 4: 封装 ────────────┐
│ envelope = {                  │
│   aead: 'aes-256-gcm',       │
│   header: {                   │
│     dr: 1, v: 1,             │
│     device_id, ek_pub_b64,   │
│     pn: PN, n: Ns            │
│   },                          │
│   iv_b64, ciphertext_b64     │
│ }                             │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 5: 传输 ────────────┐
│ WebSocket:                    │
│ {                             │
│   type: 'secure-message',    │
│   conversationId,             │
│   deviceId,                   │
│   counter: Ns,                │
│   envelope: b64(envelope),    │
│   ts: Date.now(),             │
│   senderAccountDigest         │
│ }                             │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 6: Vault 储存 ──────┐
│ vaultPut({                    │
│   conversationId,             │
│   messageId,                  │
│   senderDeviceId,             │
│   targetDeviceId,             │
│   direction: 'outgoing',     │
│   messageKeyB64,              │
│   headerCounter: Ns           │
│ })                            │
│                               │
│ → HKDF(MK, 'message-key/v1')│
│ → AES-GCM wrap              │
│ → PUT /api/v1/vault/put     │
└──────────────────────────────┘
```

- 来源：`shared/crypto/dr.js:382-502`（drEncryptText）

## 2. 伺服器端处理

```
WebSocket Durable Object
    │
    ├── 验证 sender authenticated
    │
    ├── 写入 D1 messages_secure:
    │     { id, conversation_id, sender_digest, counter,
    │       device_id, envelope, ts, header_counter }
    │
    ├── 查找 conversation_acl:
    │     取得所有参与者 account_digest
    │
    ├── 对每个参与者:
    │     ├── 查找 presence KV
    │     ├── 若在线 → 透过 WebSocket relay 转发
    │     └── 若离线 → 讯息已储存在 D1，待下次上线 catch-up
    │
    └── 回应 sender: { ok: true, messageId }
```

**伺服器可见资料**：
- `conversation_id`、`sender_digest`、`counter`、`ts`、`device_id` — 明文
- `envelope` — 密文（伺服器无法解密）

**伺服器不可见资料**：
- 讯息明文内容
- Message key
- DR state

来源：`data-worker/src/worker.js`、`data-worker/src/account-ws.js`

## 3. 接收端生命周期

```
WebSocket 收到 secure-message
    │
    ▼
┌─── Step 1: 解析 envelope ───┐
│ 解 base64 → JSON            │
│ 提取 header, iv, ciphertext │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 2: DH Ratchet 检查 ─┐
│ if header.ek_pub !=          │
│    state.theirRatchetPub:    │
│                               │
│   保存 skipped keys          │
│   DH = X25519(myRatchetPriv, │
│              their_new_ek)    │
│   (rk, ckR) = KDF_RK(rk, DH)│
│   theirRatchetPub = ek_pub   │
│   Nr = 0                     │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 3: Chain Key 推进 ──┐
│ while Nr < header.n:         │
│   KDF_CK(ckR) →             │
│     skip_key + next_ckR      │
│   储存 skip_key 至 cache     │
│   Nr += 1                    │
│                               │
│ KDF_CK(ckR) →               │
│   message_key + next_ckR     │
│ Nr += 1                      │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 4: 解密 ────────────┐
│ 重建 aad =                   │
│   `v:{v};d:{device_id};     │
│    c:{n}`                    │
│                               │
│ plaintext = AES-256-GCM      │
│   .decrypt(message_key,      │
│            iv, ciphertext,   │
│            aad)              │
│                               │
│ ✗ 失败 → 直接拒绝（无重试） │
│ ✓ 成功 → 继续               │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 5: State 快照 ──────┐
│ 快照 DR state 供 rollback    │
│ (解密前已保存，Lines 576-590)│
│ 成功后更新至新 state         │
└──────────────┬───────────────┘
               │
               ▼
┌─── Step 6: Vault 储存 ──────┐
│ vaultPut({                    │
│   direction: 'incoming',     │
│   messageKeyB64,              │
│   headerCounter               │
│ })                            │
│ + 可选 DR state snapshot     │
└──────────────┬───────────────┘
               │
               ▼
       UI 显示明文
```

- 来源：`shared/crypto/dr.js:504-800+`（drDecryptText）

## 4. Skipped Keys 管理

### 4.1 为什么需要 Skipped Keys

讯息可能乱序到达（例如 n=5 在 n=3 之前到达）。DR 协议需要推进 chain key 到正确位置，中间的 message key 必须保存以便稍后解密。

### 4.2 实作细节

```
Skipped Keys Store:
  Map<chainId, Map<messageIndex, keyB64>>

  chainId = 由 ratchet public key 衍生
  messageIndex = header.n
  keyB64 = base64(message_key)

  最大容量: 100 keys per chain
  使用后: 立即删除（take-and-delete）
```

- 来源：`shared/crypto/dr.js:128-156`

### 4.3 安全考量

- 若 message index gap 过大（>100），中间的 keys 可能被丢弃
- 已使用的 skipped key 立即删除，防止重放
- ⚠️ 总体 skipped key 数量上限需确认（可能成为记忆体攻击向量）

## 5. 离线讯息处理

### 5.1 接收方离线

```
1. 发送方发送讯息 → 伺服器写入 D1
2. 接收方上线 → catch-up:
   GET /api/v1/messages/list?conversation_id=...&after_counter=...
3. 伺服器回传遗漏讯息（含 envelope）
4. 客户端依序解密
```

### 5.2 Gap Detection

- 客户端追踪每个 conversation 的 `lastSeenCounter`
- 侦测到 gap 时触发 gap-fill 请求
- 来源：`features/messages-flow/gap-queue.js`

### 5.3 B Route (Live Decrypt)

- 进阶的 live decrypt 路径已实作但预设关闭（`USE_MESSAGES_FLOW_LIVE=false`）
- 来源：`features/messages-flow/live/coordinator.js`

## 6. 历史讯息回放

### 6.1 回放流程

```
使用者卷动至旧讯息
    │
    ▼
GET /api/v1/messages/list (含 includeKeys=true)
    │
    ▼
伺服器回传 messages + wrapped_keys
    │
    ▼
┌─── 金钥取得优先顺序 ────────┐
│ 1. 伺服器附带的 wrapped key │
│    → HKDF(MK) + AES-GCM    │
│    → message_key             │
│                               │
│ 2. 本地 LRU cache（400）    │
│                               │
│ 3. API GET /vault/get       │
│    (可由 networkFallback     │
│     flag 关闭)               │
└──────────────┬───────────────┘
               │
               ▼
AES-256-GCM.decrypt(message_key, iv, ciphertext, aad)
    │
    ▼
显示明文
```

- 来源：`features/message-key-vault.js:315-640`

### 6.2 Vault 自我修复

- 解封失败时自动删除损坏的 vault entry
- 记录修复动作至 forensics log
- 来源：`features/message-key-vault.js:547-562`

## 7. 临时讯息生命周期

临时对话的讯息使用不同的加密路径：

```
Guest / Owner
    │
    ├── Ephemeral X3DH session（一次性金钥交换）
    │
    ├── DR Encrypt/Decrypt（同一般讯息）
    │
    ├── 伺服器暂存：
    │     Durable Object 记忆体（最多 50 则，5 分钟 TTL）
    │     ⚠️ 不写入 D1 messages_secure
    │
    ├── Session 到期 → 自动销毁
    │     → 伺服器清除所有暂存
    │     → 客户端清除 sessionStorage
    │
    └── 无 Message Key Vault（历史不可回放）
```

- 来源：`data-worker/src/account-ws.js`（ephemeral buffer）、`app/ui/ephemeral-ui.js`

## 8. 安全性质摘要

| 性质 | 状态 | 说明 |
|------|------|------|
| 端对端加密 | ✓ | 伺服器仅见密文 |
| 前向保密 | 部分 | DR 提供，但 vault 降低效果 |
| 后向保密 | ✓ | DH ratchet 更新后，旧金钥无法推导新金钥 |
| 抗重放 | ✓ | Counter + AAD 验证 |
| 抗重排序 | ✓ | Counter 在 AAD 中，篡改 counter 导致 GCM 验证失败 |
| 抗降级 | ✓ | 严格安全政策，无 fallback |
| 可否认性 | 部分 | DR 设计提供，但 vault 保留 message key 可能影响 |
| 乱序容忍 | ✓ | Skipped keys cache（最多 100/chain） |

## 9. 已知问题

1. ⚠️ **Send-side ratchet 停用**：`dr.js:357-364` 中 send-side ratchet 更新被注解掉，表示发送方的 ephemeral key 不在每次发送时轮替，降低了前向保密的粒度
2. ⚠️ **Skipped keys 无总数上限**：可能被恶意 peer 利用产生大量 skipped keys 消耗记忆体
3. ⚠️ **Vault 降低前向保密**：message key 储存在 vault 中，若 MK 泄漏则历史讯息可被解密
4. ⚠️ **B Route 预设关闭**：live decrypt 路径关闭可能导致离线后 catch-up 使用 legacy 逻辑
5. ⚠️ **Debug 日志含金钥杂凑**：`dr.js` 多处输出金钥 hash 值，生产环境应审查是否停用
