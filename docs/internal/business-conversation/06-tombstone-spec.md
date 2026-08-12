# 商业对话 — Tombstone 规格

> 版本：v1.0-draft | 日期：2026-03-16

---

## 一、Tombstone 概念

Tombstone 是群组对话中的「系统事件标记」，穿插在讯息时间线中。
它记录成员变动、管理操作、好友关系等重要事件。

**核心原则:**
- Tombstone **不可删除**（除非群组解散时全部硬删除）
- Tombstone 的显示内容是**加密**的（用 group_meta_key）
- 伺服器仅知道 tombstone 类型和时间戳，不知道具体描述

---

## 二、Tombstone 类型

| 类型 | 触发事件 | 显示范例 |
|------|---------|---------|
| `member_joined` | 成员加入 | "Bob 已加入对话" |
| `member_left` | 成员离开 | "Carol 已离开对话" |
| `member_removed` | 成员被踢除 | "Eve 已被移出对话" |
| `ownership_transferred` | 群主转移 | "Alice 已将管理权转移给 Bob" |
| `policy_changed` | Policy 修改 | "Alice 已更新对话设定" |
| `friend_added` | 群内互加好友 | "Alice 已经与 Bob 透过群组成为好友" |
| `conversation_dissolved` | 群组解散 | "Alice 已解散此对话"（仅在解散前短暂显示） |

---

## 三、Tombstone 加密 Payload 结构

### 3.1 通用结构

```javascript
const tombstonePayload = {
  v: 1,                          // Payload 版本
  type: 'member_joined',         // 与 tombstone_type 一致
  actor: 'Alice',                // 操作者名称（从加密的 member role blob 取得）
  actor_digest: '3a4f...',       // 操作者 account_digest（用于 UI 渲染 identicon）
  ts: 1710000000000              // 精确时间戳

  // 以下栏位依类型而异...
};
```

### 3.2 各类型 Payload

#### member_joined

```javascript
{
  v: 1,
  type: 'member_joined',
  actor: 'Bob',              // 加入者
  actor_digest: '3a4f...',
  inviter: 'Alice',          // 邀请者（可选）
  inviter_digest: '8b2c...',
  message: 'Bob 已加入对话',
  ts: 1710000000000
}
```

#### member_left

```javascript
{
  v: 1,
  type: 'member_left',
  actor: 'Carol',
  actor_digest: '5d7e...',
  message: 'Carol 已离开对话',
  ts: 1710000000000
}
```

#### member_removed

```javascript
{
  v: 1,
  type: 'member_removed',
  actor: 'Alice',            // 执行踢除的人（owner）
  actor_digest: '8b2c...',
  target: 'Eve',             // 被踢者
  target_digest: '9f1a...',
  message: 'Eve 已被移出对话',
  ts: 1710000000000
}
```

#### ownership_transferred

```javascript
{
  v: 1,
  type: 'ownership_transferred',
  actor: 'Alice',            // 原 owner
  actor_digest: '8b2c...',
  target: 'Bob',             // 新 owner
  target_digest: '3a4f...',
  message: 'Alice 已将管理权转移给 Bob',
  ts: 1710000000000
}
```

#### policy_changed

```javascript
{
  v: 1,
  type: 'policy_changed',
  actor: 'Alice',
  actor_digest: '8b2c...',
  changes: [
    { field: 'allow_member_invite', from: false, to: true }
  ],
  message: 'Alice 已更新对话设定',
  ts: 1710000000000
}
```

#### friend_added

```javascript
{
  v: 1,
  type: 'friend_added',
  actor: 'Alice',
  actor_digest: '8b2c...',
  target: 'Bob',
  target_digest: '3a4f...',
  message: 'Alice 已经与 Bob 透过群组成为好友',
  ts: 1710000000000
}
```

#### conversation_dissolved

```javascript
{
  v: 1,
  type: 'conversation_dissolved',
  actor: 'Alice',
  actor_digest: '8b2c...',
  message: 'Alice 已解散此对话',
  ts: 1710000000000
}
```

---

## 四、Tombstone 加密

### 4.1 加密

```javascript
async function encryptTombstone(groupMetaKey, epoch, payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const aad = new TextEncoder().encode(`sentry/biz-conv/tombstone/v1/${epoch}`);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    groupMetaKey,
    plaintext
  );
  return {
    v: 1,
    epoch,
    iv_b64: bytesToB64Url(iv),
    ct_b64: bytesToB64Url(new Uint8Array(ct))
  };
}
```

### 4.2 解密

```javascript
async function decryptTombstone(groupMetaKey, encryptedBlob) {
  const { epoch, iv_b64, ct_b64 } = JSON.parse(encryptedBlob);
  const iv = b64UrlToBytes(iv_b64);
  const ct = b64UrlToBytes(ct_b64);
  const aad = new TextEncoder().encode(`sentry/biz-conv/tombstone/v1/${epoch}`);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    groupMetaKey,
    ct
  );
  return JSON.parse(new TextDecoder().decode(plain));
}
```

> 注意：Tombstone 解密需要对应 epoch 的 group_meta_key。
> 客户端必须保留历史 epoch 的 seed 才能解密较旧的 tombstone。

---

## 五、Tombstone 在时间线中的渲染

### 5.1 时间线整合

Tombstone 与讯息混合排序在同一时间线中，按 `created_at` 排序：

```
┌─────────────────────────────────────────┐
│  [10:00] Alice: 大家好！                  │
│  [10:01] Bob: 你好！                      │
│                                           │
│  ─── Carol 已加入对话 ───                  │  ← tombstone
│                                           │
│  [10:05] Carol: 谢谢邀请                   │
│  [10:10] Alice: 欢迎！                     │
│                                           │
│  ─── Alice 已经与 Bob 透过群组成为好友 ───  │  ← tombstone
│                                           │
│  [10:15] Bob: 收到                         │
└─────────────────────────────────────────┘
```

### 5.2 UI 渲染规则

```javascript
function renderTombstone(tombstone) {
  // Tombstone 以居中、浅灰背景的系统讯息样式渲染
  return {
    type: 'system',
    text: tombstone.message,
    timestamp: tombstone.ts,
    style: 'tombstone'
  };
}
```

### 5.3 semantic.js 整合

新增 tombstone 到 message type 分类：

```javascript
// USER_MESSAGE_TYPES 扩展
'biz-conv-tombstone'  // 显示在时间线中的系统事件
```

---

## 六、Tombstone 生命周期

```
建立 Tombstone
  │
  ├── Server 建立记录 (POST /tombstone)
  │     ├── 储存至 business_conversation_tombstones
  │     └── 广播 WS 事件（member-changed / policy-updated 等）
  │
  ├── 客户端接收 WS 事件
  │     ├── 取得 tombstone_id
  │     ├── 解密 encrypted_payload_blob
  │     └── 插入本地时间线
  │
  └── 群组解散时硬删除
        └── DELETE FROM business_conversation_tombstones WHERE conversation_id = ?
```

---

## 七、离线成员同步

离线成员重新上线时：

```javascript
async function syncTombstones(conversationId, lastSeenTs) {
  // 1. 拉取 lastSeenTs 之后的所有 tombstone
  const { tombstones } = await apiBizConvTombstones(conversationId, { since: lastSeenTs });

  // 2. 逐一解密并处理
  for (const ts of tombstones) {
    const payload = await decryptTombstone(groupMetaKey, ts.encrypted_payload_blob);

    // 3. 更新本地状态
    switch (payload.type) {
      case 'member_joined':
        await addLocalMember(conversationId, payload);
        break;
      case 'member_left':
      case 'member_removed':
        await removeLocalMember(conversationId, payload);
        break;
      case 'ownership_transferred':
        await updateLocalOwner(conversationId, payload);
        break;
      case 'policy_changed':
        // Policy 会在 GET /biz-conv/:id 时重新取得
        break;
      case 'friend_added':
        // 仅显示，不需额外处理
        break;
    }

    // 4. 插入本地时间线
    await insertTombstoneInTimeline(conversationId, ts.id, payload);
  }
}
```
