# 商业对话 — API 端点规格

> 版本：v1.0-draft | 日期：2026-03-16

---

## 一、认证与授权

所有端点都需要帐号认证（同现有的 `resolvePublicAuth` / `resolveAccountAuth`）。

额外的授权层：
- **成员检查**：验证操作者为该商业对话的 active 成员
- **群主检查**：验证操作者为 `owner_account_digest`

```javascript
// 授权中间件（worker.js 中实作）
async function requireBizConvMember(env, conversationId, accountDigest) {
  const row = await env.DB.prepare(
    `SELECT status FROM business_conversation_members
     WHERE conversation_id = ?1 AND account_digest = ?2`
  ).bind(conversationId, accountDigest).first();
  if (!row || row.status !== 'active') {
    throw { status: 403, error: 'NotMember' };
  }
}

async function requireBizConvOwner(env, conversationId, accountDigest) {
  const row = await env.DB.prepare(
    `SELECT owner_account_digest FROM business_conversations
     WHERE conversation_id = ?1 AND status = 'active'`
  ).bind(conversationId).first();
  if (!row || row.owner_account_digest !== accountDigest) {
    throw { status: 403, error: 'NotOwner' };
  }
}
```

---

## 二、商业对话 CRUD

### 2.1 POST /api/v1/biz-conv/create

建立新的商业对话。

**Request:**
```json
{
  "conversation_id": "<SHA-256 derived hash>",
  "encrypted_meta_blob": "{ v, iv_b64, ct_b64 }",
  "encrypted_policy_blob": "{ v, iv_b64, ct_b64 }",
  "members": [
    { "account_digest": "..." },
    { "account_digest": "..." }
  ]
}
```

**处理逻辑:**
1. 验证帐号认证
2. 建立 `business_conversations` 记录（caller 为 owner）
3. 建立 caller 的 `business_conversation_members` 记录（status: active）
4. 建立 `conversation_acl` 记录（caller + 所有成员）
5. 为每位 member 建立 `business_conversation_members` 记录
6. 建立 `member_joined` tombstone（每位成员各一个）

**Response (200):**
```json
{
  "ok": true,
  "conversation_id": "...",
  "key_epoch": 0,
  "members_count": 3
}
```

**Error Responses:**
- 400: conversation_id 或 members 缺失
- 409: conversation_id 已存在

---

### 2.2 GET /api/v1/biz-conv/:convId

取得商业对话资讯（加密 blob）。

**权限:** 成员

**Response (200):**
```json
{
  "ok": true,
  "conversation_id": "...",
  "owner_account_digest": "...",
  "encrypted_meta_blob": "...",
  "encrypted_policy_blob": "...",
  "key_epoch": 0,
  "status": "active",
  "created_at": 1710000000
}
```

---

### 2.3 PUT /api/v1/biz-conv/:convId/meta

更新加密 meta blob（群组名称、描述等）。

**权限:** 群主

**Request:**
```json
{
  "encrypted_meta_blob": "{ v, iv_b64, ct_b64 }"
}
```

**Response (200):**
```json
{ "ok": true }
```

---

### 2.4 PUT /api/v1/biz-conv/:convId/policy

更新加密 Policy blob。

**权限:** 群主

**Request:**
```json
{
  "encrypted_policy_blob": "{ v, iv_b64, ct_b64 }"
}
```

**处理逻辑:**
1. 验证群主身份
2. 更新 `encrypted_policy_blob`
3. 建立 `policy_changed` tombstone
4. 广播 WS 事件 `biz-conv-policy-updated`

**Response (200):**
```json
{ "ok": true }
```

---

### 2.5 POST /api/v1/biz-conv/:convId/dissolve

解散商业对话（硬删除所有资料）。

**权限:** 群主

**处理逻辑:**
1. 验证群主身份
2. 广播 WS 事件 `biz-conv-dissolved`（在删除前，确保成员收到通知）
3. 硬删除（按顺序，遵守 FK 约束）：
   - `messages_secure WHERE conversation_id = ?`
   - `attachments WHERE conversation_id = ?`
   - `business_conversation_tombstones WHERE conversation_id = ?`
   - `business_conversation_members WHERE conversation_id = ?`
   - `conversation_acl WHERE conversation_id = ?`
   - `business_conversations WHERE conversation_id = ?`
4. 清理相关的 `message_key_vault` 记录

**Response (200):**
```json
{ "ok": true, "deleted": true }
```

---

## 三、成员管理

### 3.1 POST /api/v1/biz-conv/:convId/invite

邀请新成员加入。

**权限:** 群主，或 active 成员（依 policy — 伺服器端无法验证 policy 内容，仅检查是否为 active 成员）

**Request:**
```json
{
  "invitee_account_digest": "..."
}
```

**处理逻辑:**
1. 验证操作者为 active 成员
2. 检查被邀请者是否为有效帐号
3. 检查被邀请者是否已是成员（若 status = left/removed，更新为 active）
4. 建立 `business_conversation_members` 记录
5. 建立 `conversation_acl` 记录
6. 建立 `member_joined` tombstone
7. 广播 WS 事件 `biz-conv-member-changed`

**Response (200):**
```json
{
  "ok": true,
  "tombstone_id": "..."
}
```

**Error Responses:**
- 400: invitee_account_digest 缺失
- 403: 操作者非 active 成员
- 409: 被邀请者已是 active 成员

---

### 3.2 POST /api/v1/biz-conv/:convId/remove

踢除成员。

**权限:** 群主

**Request:**
```json
{
  "target_account_digest": "..."
}
```

**处理逻辑:**
1. 验证群主身份
2. 验证 target 是 active 成员且不是 owner 自己
3. 更新 `business_conversation_members.status = 'removed'`
4. 删除 `conversation_acl` 记录
5. 建立 `member_removed` tombstone
6. 广播 WS 事件 `biz-conv-member-changed`
7. 通知被踢者（WS 特定推送）

**Response (200):**
```json
{
  "ok": true,
  "tombstone_id": "...",
  "requires_key_rotation": true
}
```

---

### 3.3 POST /api/v1/biz-conv/:convId/leave

成员自行离开。

**权限:** active 成员（不能是 owner — owner 必须先转移身份）

**Request:**
```json
{}
```

**处理逻辑:**
1. 验证操作者为 active 成员
2. 验证操作者不是 owner（owner 不能离开）
3. 更新 `business_conversation_members.status = 'left'`
4. 删除 `conversation_acl` 记录
5. 建立 `member_left` tombstone
6. 广播 WS 事件 `biz-conv-member-changed`

**Response (200):**
```json
{
  "ok": true,
  "tombstone_id": "...",
  "requires_key_rotation": true
}
```

**Error Responses:**
- 403: 操作者是 owner（必须先 transfer）

---

### 3.4 POST /api/v1/biz-conv/:convId/transfer

转移群主身份。

**权限:** 群主

**Request:**
```json
{
  "new_owner_account_digest": "..."
}
```

**处理逻辑:**
1. 验证群主身份
2. 验证 new_owner 是 active 成员
3. 更新 `business_conversations.owner_account_digest`
4. 建立 `ownership_transferred` tombstone
5. 广播 WS 事件 `biz-conv-ownership-transferred`

**Response (200):**
```json
{
  "ok": true,
  "tombstone_id": "..."
}
```

---

### 3.5 GET /api/v1/biz-conv/:convId/members

取得成员列表。

**权限:** active 成员

**Response (200):**
```json
{
  "ok": true,
  "members": [
    {
      "account_digest": "...",
      "encrypted_role_blob": "...",
      "status": "active",
      "confirmed_epoch": 0,
      "created_at": 1710000000
    }
  ]
}
```

---

## 四、Key Epoch 管理

### 4.1 POST /api/v1/biz-conv/:convId/epoch

递增 key epoch（触发 key rotation）。

**权限:** 群主

**处理逻辑:**
1. 验证群主身份
2. `key_epoch = key_epoch + 1`
3. 广播 WS 事件 `biz-conv-key-rotated`

**Response (200):**
```json
{
  "ok": true,
  "new_epoch": 1
}
```

### 4.2 POST /api/v1/biz-conv/:convId/epoch/confirm

成员确认已收到新 epoch 的 KDM。

**权限:** active 成员

**Request:**
```json
{
  "epoch": 1
}
```

**处理逻辑:**
1. 验证操作者为 active 成员
2. 更新 `confirmed_epoch = MAX(confirmed_epoch, epoch)`

**Response (200):**
```json
{ "ok": true }
```

### 4.3 GET /api/v1/biz-conv/:convId/epoch

查询当前 epoch 状态。

**权限:** active 成员

**Response (200):**
```json
{
  "ok": true,
  "key_epoch": 1,
  "pending_members": [
    { "account_digest": "...", "confirmed_epoch": 0 }
  ]
}
```

---

## 五、Tombstone 端点

### 5.1 POST /api/v1/biz-conv/:convId/tombstone

新增 tombstone。

**权限:** active 成员

**Request:**
```json
{
  "tombstone_type": "friend_added",
  "encrypted_payload_blob": "{ v, iv_b64, ct_b64 }"
}
```

**Response (200):**
```json
{
  "ok": true,
  "tombstone_id": "...",
  "created_at": 1710000000
}
```

### 5.2 GET /api/v1/biz-conv/:convId/tombstones

取得 tombstone 列表（分页）。

**权限:** active 成员

**Query Params:**
- `since` (optional): 时间戳，取此时间之后的记录
- `limit` (optional): 笔数限制（预设 50，最大 200）

**Response (200):**
```json
{
  "ok": true,
  "tombstones": [
    {
      "id": "...",
      "tombstone_type": "member_joined",
      "encrypted_payload_blob": "...",
      "actor_account_digest": "...",
      "key_epoch": 0,
      "created_at": 1710000000
    }
  ],
  "has_more": false
}
```

---

## 六、列表端点

### 6.1 GET /api/v1/biz-conv/list

列出使用者参与的所有商业对话。

**权限:** 已登入用户

**Response (200):**
```json
{
  "ok": true,
  "conversations": [
    {
      "conversation_id": "...",
      "owner_account_digest": "...",
      "encrypted_meta_blob": "...",
      "key_epoch": 0,
      "status": "active",
      "my_status": "active",
      "my_confirmed_epoch": 0,
      "created_at": 1710000000
    }
  ]
}
```

---

## 七、Worker 路由结构

```javascript
// data-worker/src/worker.js 中新增

async function handleBizConvRoutes(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  // POST /d1/biz-conv/create
  // GET  /d1/biz-conv/get?conversationId=...
  // PUT  /d1/biz-conv/meta
  // PUT  /d1/biz-conv/policy
  // POST /d1/biz-conv/dissolve
  // POST /d1/biz-conv/invite
  // POST /d1/biz-conv/remove
  // POST /d1/biz-conv/leave
  // POST /d1/biz-conv/transfer
  // GET  /d1/biz-conv/members?conversationId=...
  // POST /d1/biz-conv/epoch
  // POST /d1/biz-conv/epoch/confirm
  // GET  /d1/biz-conv/epoch?conversationId=...
  // POST /d1/biz-conv/tombstone
  // GET  /d1/biz-conv/tombstones?conversationId=...
  // GET  /d1/biz-conv/list

  // ... implementation ...
}
```
