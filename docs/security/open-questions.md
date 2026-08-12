# Open Questions

> 在 repo 程式码扫描过程中发现的未解决问题。需要作者确认或进一步分析。

## 1. 密码学设计问题

### Q-1: Send-side ratchet 停用原因

**位置**：`shared/crypto/dr.js:357-364`

**观察**：Send-side ratchet 更新程式码被注解掉，`myRatchetPriv`/`myRatchetPub` 不在发送时轮替。同时 `NsTotal` 累计也被停用（Lines 337-342），注解提到「send-side ratcheting is disabled」。

**问题**：
1. 这是设计决策还是暂时停用？
2. 若为设计决策，理由为何？
3. 对前向保密的具体影响是否已评估？
4. 接收方是否仍会触发 DH ratchet？（是的，根据程式码 `dr.js:504+`）

**安全影响**：若发送方不轮替 ephemeral key，则该方向的所有讯息使用同一 chain key 序列，泄漏任一 chain key 可推导后续所有讯息。

---

### Q-2: message_key_b64 在 DR packet 中的用途

**位置**：`shared/crypto/dr.js` envelope 格式

**观察**：DR encrypted packet 格式中包含 `message_key_b64` 栏位。根据程式码分析，此栏位用于 Message Key Vault 储存（解密后的 message key 存入 vault 供历史回放），但需确认在 WebSocket 传输时是否被包含在 envelope 中。

**问题**：
1. `message_key_b64` 在透过 WebSocket 传输前是否被移除？
2. 若包含在 wire format 中，接收方可直接使用此 key 解密而不需 DR state，将严重破坏安全性
3. 需确认 drEncryptText 的返回值在传输前是否有栏位过滤

---

### Q-3: DR Header 可见性

**位置**：`shared/crypto/dr.js` envelope

**观察**：DR encrypted packet 的 `header` 栏位（dr, v, device_id, ek_pub_b64, pn, n）似乎在密文外。

**问题**：
1. Header 是否以明文形式随 envelope 传输？
2. 若是，伺服器可见 ephemeral public key 和 counter
3. Header 资讯是否构成有意义的 metadata 泄漏？
4. `ek_pub_b64` 在 header 中明文暴露是否为 DR 协议的标准行为？（是的，Signal 协议中 header 也是明文）

---

### Q-4: Skipped Keys 总量上限

**位置**：`shared/crypto/dr.js:128-156`

**观察**：每条 chain 最多 100 个 skipped keys，但似乎没有跨 chain 的总量上限。

**问题**：
1. 是否有全域 skipped keys 数量上限？
2. 恶意 peer 是否可透过大量 DH ratchet + 大 gap 消耗记忆体？
3. 建议上限是多少？

---

## 2. 伺服器安全问题

### Q-5: CSP Headers 设定

**位置**：`data-worker/src/worker.js`

**问题**：
1. Content Security Policy 如何设定？
2. 是否限制 script-src、connect-src？
3. 是否使用 `strict-dynamic` 或 nonce-based CSP？

---

### Q-6: HTTP API Rate Limiting

**位置**：`data-worker/src/worker.js`

**观察**：WebSocket 层有讯息大小限制，但 HTTP API 的 rate limiting 未明确观察到。

**问题**：
1. 是否有 per-IP 或 per-account rate limiting？
2. 暴力破解 SDM exchange 或 OPAQUE login 的防护措施？
3. Cloudflare 层是否提供 WAF/rate limiting？

---

### Q-7: Cloudflare 日志内容

**位置**：基础设施层

**问题**：
1. Cloudflare Workers/Pages 预设记录哪些资讯？
2. API request body 是否被记录？
3. 若记录，encrypted envelope 和 wrapped blobs 是否出现在日志中？
4. 日志保留期间为多长？

---

### Q-8: 自订 JWT 验证的完整性

**位置**：`data-worker/src/account-ws.js:141-180`

**观察**：JWT 验证使用自订 HMAC-SHA256 实作，而非标准函式库。

**问题**：
1. 是否有 timing-safe comparison？
2. 是否处理所有 edge case（empty token, malformed base64, etc.）？
3. 考虑使用标准 JWT 函式库替代？

---

## 3. 金钥管理问题

### Q-9: Contact Secrets 加密金钥衍生

**位置**：`features/contact-secrets.js`、localStorage `contactSecrets-v2`

**问题**：
1. Contact secrets snapshot 使用哪个金钥加密？
2. 金钥如何衍生？（info tag 为 `'contact-secrets/backup/v1'`，但 salt 来源？）
3. 登出时是否清除 localStorage？

---

### Q-10: Message Key Vault 加密细节

**位置**：`features/message-key-vault.js:306-312`

**观察**：Vault 使用 info tag `'message-key/v1'` 和 MK 衍生金钥加密。

**问题**：
1. Vault entry 的 salt 如何产生？（每次 wrap 独立随机？）
2. 是否有 vault entry 的过期/清理机制？
3. Vault 总大小是否有上限？

---

### Q-11: Call Key Epoch 轮换

**位置**：`features/calls/key-manager.js`

**观察**：Epoch 参数支援通话中金钥轮换，但具体触发机制未观察到。

**问题**：
1. Epoch 轮换的触发条件是什么？（时间间隔？手动？事件驱动？）
2. README 提到「每 1 分钟轮换」，但程式码中的具体实作位置？
3. Epoch 变更时，旧金钥如何处理？

---

## 4. 协议问题

### Q-12: 群组讯息加密模型

**问题**：
1. 群组讯息是否使用 N 个 pairwise DR session（每个成员独立 session）？
2. 或使用 sender key 机制（一个 sender key 加密，分发给所有成员）？
3. 群组成员变更时，金钥如何更新？

---

### Q-13: 头像加密

**问题**：
1. 使用者头像上传时是否经过加密？
2. 头像储存在 R2 的哪个路径？
3. 头像是否为公开资料（任何人可存取）还是需要认证？

---

### Q-14: Receipt / Read Status

**问题**：
1. 是否有已读回执机制？
2. 若有，是否加密？
3. 伺服器是否可推知讯息已读状态？

---

### Q-15: 装置更换时的 DR Session 处理

**问题**：
1. 使用者更换装置后，旧的 DR session 如何处理？
2. 对方是否会收到 session 重建通知？
3. 是否有机制防止旧装置持续使用旧 DR state？

---

## 5. 并发安全问题

### Q-18: DR 状态并发 mutex ✅ 已解答

**位置**：`dr-session.js:1546`（enqueueDrSessionOp）

**结论**：外部 mutex **已存在**。`enqueueDrSessionOp()` 是一个 queue-based 序列化机制，所有 encrypt/decrypt 操作均透过它串行化：
- 发送端：`sendDrPlaintext`（line 1774）、`sendDrMedia`（line 2979）
- 接收端：`state-live.js:380`（decryptIncomingSingle）

**残余问题**：`seedTransportCounterFromServer()` 是否也使用此 mutex 需确认（H-7 相关）。

---

## 6. 测试与品质问题

### Q-16: 密码学模组测试覆盖率

**问题**：
1. `shared/crypto/dr.js` 的单元测试覆盖率？
2. 是否有已知测试向量（test vectors）？
3. 是否有 fuzz testing？
4. 边界案例测试（max counter, empty message, 最大 gap 等）？

---

### Q-17: Debug 日志生产环境控制

**位置**：`shared/crypto/dr.js:213-235, 305-330, 368-378, 423-485`

**观察**：DR 模组在多处输出金钥的 hash 值和详细 debug 资讯。

**问题**：
1. 生产环境是否停用这些 debug 日志？
2. 是否有环境变数或 build flag 控制？
3. 若未停用，金钥 hash 值是否构成安全风险？

---

## 优先顺序建议

| 优先 | 问题 | 理由 |
|------|------|------|
| 🔴 高 | Q-1 (Send ratchet) | 直接影响前向保密设计 |
| 🔴 高 | Q-2 (message_key 传输) | 若在 wire 中传输将完全破坏加密 |
| 🔴 高 | Q-8 (JWT 验证) | 认证逻辑正确性 |
| 🟡 中 | Q-4 (Skipped keys 上限) | 潜在 DoS 向量 |
| 🟡 中 | Q-5 (CSP) | XSS 防护 |
| 🟡 中 | Q-6 (Rate limiting) | 暴力破解防护 |
| 🟡 中 | Q-10 (Vault 加密) | Vault 安全性 |
| 🟡 中 | Q-11 (Call epoch) | 通话金钥轮换 |
| 🟢 低 | Q-12 (群组模型) | 架构理解 |
| 🟢 低 | Q-13 (头像) | 低风险 metadata |
| 🟢 低 | Q-14 (Receipt) | Metadata 暴露 |
| ✅ | Q-18 (DR mutex) | 已解答：`enqueueDrSessionOp()` 序列化机制已存在 |
| 🔴 高 | NEW: Account token 应否 hash | DB 泄漏风险 |
