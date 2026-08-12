# 商业对话 — WebSocket 事件规格

> 版本：v1.0-draft | 日期：2026-03-16

---

## 一、事件传递架构

```
发送者客户端
  │
  ├── HTTP API (管理操作)
  │     └── Worker 处理 → 写入 DB → 广播 WS 事件
  │
  └── WebSocket (即时讯息)
        └── AccountWebSocket DO → 路由至对话成员 → 各成员 WS 连线
```

### 1.1 广播机制

商业对话的 WS 广播需要查询成员列表：

```javascript
async function broadcastBizConvEvent(env, conversationId, event, excludeDigest = null) {
  // 1. 查询所有 active 成员
  const members = await env.DB.prepare(
    `SELECT account_digest FROM business_conversation_members
     WHERE conversation_id = ?1 AND status = 'active'`
  ).bind(conversationId).all();

  // 2. 对每位成员推送 WS 事件（排除 excludeDigest）
  for (const member of members.results || []) {
    if (member.account_digest === excludeDigest) continue;
    await pushToAccountWS(env, member.account_digest, event);
  }
}
```

---

## 二、事件类型定义

### 2.1 biz-conv-message — 群组讯息

```json
{
  "type": "biz-conv-message",
  "conversation_id": "SHA-256-hash",
  "message_id": "uuid",
  "sender_account_digest": "hex",
  "sender_device_id": "uuid",
  "epoch": 0,
  "counter": 42,
  "iv_b64": "base64url(12 bytes)",
  "ciphertext_b64": "base64url(encrypted)",
  "ts": 1710000000000
}
```

**触发时机:** 成员发送群组讯息
**接收者:** 所有 active 成员（排除发送者）
**客户端处理:** 用 Sender Key 解密 → 显示在对话中

---

### 2.2 biz-conv-member-changed — 成员变动

```json
{
  "type": "biz-conv-member-changed",
  "conversation_id": "SHA-256-hash",
  "action": "joined",
  "account_digest": "hex",
  "actor_account_digest": "hex",
  "tombstone_id": "uuid",
  "ts": 1710000000000
}
```

**action 值:**
- `joined` — 新成员加入
- `left` — 成员自行离开
- `removed` — 成员被踢除

**触发时机:** invite / leave / remove API 呼叫后
**接收者:** 所有 active 成员
**客户端处理:**
- `joined`: 更新本地成员列表，显示 tombstone
- `left` / `removed`: 更新本地成员列表，显示 tombstone，owner 触发 key rotation

---

### 2.3 biz-conv-policy-updated — Policy 更新

```json
{
  "type": "biz-conv-policy-updated",
  "conversation_id": "SHA-256-hash",
  "tombstone_id": "uuid",
  "ts": 1710000000000
}
```

**触发时机:** PUT /policy API 呼叫后
**接收者:** 所有 active 成员（排除 owner）
**客户端处理:** GET /api/v1/biz-conv/:convId 重新取得加密 policy blob → 解密 → 更新本地 Policy

---

### 2.4 biz-conv-ownership-transferred — 群主转移

```json
{
  "type": "biz-conv-ownership-transferred",
  "conversation_id": "SHA-256-hash",
  "previous_owner_account_digest": "hex",
  "new_owner_account_digest": "hex",
  "tombstone_id": "uuid",
  "ts": 1710000000000
}
```

**触发时机:** POST /transfer API 呼叫后
**接收者:** 所有 active 成员
**客户端处理:** 更新本地的 owner 资讯，显示 tombstone

---

### 2.5 biz-conv-dissolved — 群组解散

```json
{
  "type": "biz-conv-dissolved",
  "conversation_id": "SHA-256-hash",
  "ts": 1710000000000
}
```

**触发时机:** POST /dissolve API 呼叫后（在硬删除之前发送）
**接收者:** 所有 active 成员（排除 owner）
**客户端处理:**
1. 显示「群组已解散」通知
2. 清除本地该对话的所有资料（messages, seeds, chain states）
3. 从对话列表中移除

---

### 2.6 biz-conv-key-rotated — 密钥轮换

```json
{
  "type": "biz-conv-key-rotated",
  "conversation_id": "SHA-256-hash",
  "new_epoch": 1,
  "ts": 1710000000000
}
```

**触发时机:** POST /epoch API 呼叫后
**接收者:** 所有 active 成员（排除 owner）
**客户端处理:**
1. 检查是否已收到对应 epoch 的 KDM（透过 DR session）
2. 如果尚未收到 KDM，等待（KDM 透过 pairwise DR session 独立传输）
3. 收到 KDM 后，confirm epoch

---

### 2.7 biz-conv-removed-notification — 被踢通知（定向推送）

```json
{
  "type": "biz-conv-removed-notification",
  "conversation_id": "SHA-256-hash",
  "reason": "removed",
  "ts": 1710000000000
}
```

**触发时机:** 成员被踢除时
**接收者:** 仅被踢者
**客户端处理:**
1. 显示「你已被移出群组」通知
2. 清除本地该对话的所有密钥资料
3. 保留已解密的历史讯息（可选）或完全清除（视 UX 决策）

---

## 三、讯息路由

### 3.1 群组讯息路由（AccountWebSocket 扩展）

```javascript
// account-ws.js 中新增群组讯息处理

case 'biz-conv-message': {
  const { conversation_id } = msg;

  // 1. 验证发送者是否为 active 成员
  const membership = await env.DB.prepare(
    `SELECT status FROM business_conversation_members
     WHERE conversation_id = ?1 AND account_digest = ?2`
  ).bind(conversation_id, senderAccountDigest).first();

  if (!membership || membership.status !== 'active') {
    ws.send(JSON.stringify({ type: 'error', error: 'not_member' }));
    break;
  }

  // 2. 储存密文至 messages_secure
  await env.DB.prepare(
    `INSERT INTO messages_secure (id, conversation_id, sender_account_digest,
       sender_device_id, receiver_account_digest, receiver_device_id,
       header_json, ciphertext_b64, counter, created_at)
     VALUES (?1, ?2, ?3, ?4, '', '', ?5, ?6, ?7, ?8)`
  ).bind(
    msg.message_id, conversation_id, senderAccountDigest,
    msg.sender_device_id,
    JSON.stringify({ epoch: msg.epoch, counter: msg.counter, sender_device_id: msg.sender_device_id }),
    msg.ciphertext_b64, msg.counter, Date.now()
  ).run();

  // 3. 广播至其他 active 成员
  await broadcastBizConvEvent(env, conversation_id, {
    type: 'biz-conv-message',
    message_id: msg.message_id,
    conversation_id,
    sender_account_digest: senderAccountDigest,
    sender_device_id: msg.sender_device_id,
    epoch: msg.epoch,
    counter: msg.counter,
    iv_b64: msg.iv_b64,
    ciphertext_b64: msg.ciphertext_b64,
    ts: Date.now()
  }, senderAccountDigest);

  break;
}
```

---

## 四、客户端 WS 整合

### 4.1 ws-integration.js 扩展

```javascript
// 新增商业对话事件处理
function handleBizConvWSEvent(event) {
  switch (event.type) {
    case 'biz-conv-message':
      return handleIncomingBizConvMessage(event);
    case 'biz-conv-member-changed':
      return handleBizConvMemberChanged(event);
    case 'biz-conv-policy-updated':
      return handleBizConvPolicyUpdated(event);
    case 'biz-conv-ownership-transferred':
      return handleBizConvOwnershipTransferred(event);
    case 'biz-conv-dissolved':
      return handleBizConvDissolved(event);
    case 'biz-conv-key-rotated':
      return handleBizConvKeyRotated(event);
    case 'biz-conv-removed-notification':
      return handleBizConvRemovedNotification(event);
  }
}
```

---

## 五、离线讯息处理

离线成员在重新上线后需要：

1. **拉取未读群组讯息**：透过 HTTP API 取得 `messages_secure` 中的历史记录
2. **拉取未处理的 tombstone**：GET /tombstones?since=lastSeen
3. **检查 key epoch**：若 `confirmed_epoch < key_epoch`，等待 KDM 或请求群主重发
4. **处理成员变动**：根据 tombstone 更新本地成员列表

```javascript
async function syncBizConvOnReconnect(conversationId) {
  // 1. 取得当前对话状态
  const conv = await apiBizConvGet(conversationId);
  if (conv.status === 'dissolved') {
    await cleanupLocalBizConv(conversationId);
    return;
  }

  // 2. 同步 tombstones
  const lastTs = await getLastTombstoneTs(conversationId);
  const tombstones = await apiBizConvTombstones(conversationId, { since: lastTs });
  for (const ts of tombstones) {
    await processTombstone(ts);
  }

  // 3. 检查 key epoch
  if (conv.key_epoch > localEpoch) {
    // 等待 KDM 到达（会透过 DR session 的离线讯息机制送达）
    await waitForKDM(conversationId, conv.key_epoch);
  }

  // 4. 拉取未读讯息
  await fetchMissedBizConvMessages(conversationId);
}
```
