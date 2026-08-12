# SENTRY Messenger — 商业对话 (Business Conversation) 架构设计

> 版本：v1.0-draft
> 日期：2026-03-16
> 取代：旧版群组功能（已全部移除）

---

## 一、设计原则

### 1.1 零信任伺服器

伺服器仅作为密文路由与 ACL 闸道，**不得知晓任何对话 metadata**：

| 资料 | 伺服器可见 | 伺服器不可见 |
|------|-----------|-------------|
| conversation_id | SHA-256 衍生 hash | 原始 shared secret |
| 群组名称 | encrypted blob | 明文名称 |
| Policy | encrypted blob | Policy 内容 |
| 成员角色 | encrypted blob | 角色语义（owner/member） |
| 讯息内容 | ciphertext | 明文 |
| Tombstone 内容 | encrypted blob | 事件描述 |

### 1.2 加密优先

- 所有 metadata（群组名称、Policy、成员暱称、tombstone）皆以 **group_meta_key** 加密存放
- `group_meta_key` 由 group secret 衍生，仅成员持有
- 成员异动时执行 **key rotation**

### 1.3 最小资料面

- 伺服器端不储存任何可逆推群组语义的栏位
- 角色、踢人、邀请权限等全部在 encrypted policy blob 中
- 即使 DB 全部外泄，攻击者只能看到 opaque blobs + conversation_id hashes

---

## 二、密钥体系

```
group_seed (32 bytes, random)
  │
  ├─ HKDF(info="sentry/biz-conv/meta-key/v1")
  │   └─ group_meta_key (256-bit AES-GCM)
  │       ├─ 加密群组名称
  │       ├─ 加密 Policy blob
  │       ├─ 加密 Tombstone 内容
  │       └─ 加密成员角色 blob
  │
  ├─ HKDF(info="sentry/biz-conv/sender-key/v1/{epoch}")
  │   └─ sender_chain_key (per-epoch)
  │       └─ 各成员的 Sender Key chain（讯息加密）
  │
  └─ HKDF(info="sentry/conv-token/{deviceId}")
      └─ conversation_token → SHA-256 → conversation_id
          └─ 伺服器端路由识别
```

### 2.1 Key Rotation（密钥轮换）

触发条件：
- 成员被踢除
- 成员自行离开
- 群主主动触发

轮换流程：
1. 群主（或具权限者）产生新的 `group_seed_epoch_N+1`
2. 透过每位剩余成员的 **pairwise DR session** 个别分发新 seed
3. 新 seed 衍生新的 `group_meta_key` 和 `sender_chain_key`
4. 旧 epoch 的 key 保留在客户端用于解密历史讯息
5. 伺服器端仅知道 epoch 递增

```
Key Distribution Message (KDM):
{
  "type": "biz-conv-key-rotation",
  "epoch": 2,
  "group_conv_id": "...",
  "encrypted_seed": "<per-recipient DR encrypted new group_seed>"
}
```

### 2.2 Sender Key Protocol

群组讯息使用 **Sender Key** 模型（类似 Signal 的 Group Session）：

```
发送者 Alice:
  1. sender_chain_key[epoch] = HKDF(group_seed, info="sentry/biz-conv/sender-key/v1/{epoch}/{alice_device_id}")
  2. message_key[n] = HKDF(sender_chain_key, info="msg/{n}")
  3. sender_chain_key = HKDF(sender_chain_key, info="chain-advance")
  4. ciphertext = AES-256-GCM(message_key[n], iv, plaintext, aad)
  5. envelope = { epoch, sender_device_id, counter: n, iv_b64, ct_b64 }
```

所有群组成员持有相同 `group_seed`，可独立衍生每位成员的 sender_chain_key。

---

## 三、资料库 Schema（伺服器端 D1）

### 3.1 business_conversations（取代 groups）

```sql
CREATE TABLE IF NOT EXISTS business_conversations (
  -- 由 group_seed 衍生的 conversation_id（SHA-256 hash，伺服器不知道 seed）
  conversation_id TEXT PRIMARY KEY,

  -- 群主的 account_digest（仅用于 ACL 判断，不泄漏群组语义）
  owner_account_digest TEXT NOT NULL,

  -- 加密的群组 metadata blob（名称、描述、avatar 等，用 group_meta_key 加密）
  encrypted_meta_blob TEXT,

  -- 加密的 Policy blob（用 group_meta_key 加密）
  encrypted_policy_blob TEXT,

  -- 当前密钥 epoch（仅数字，不泄漏语义）
  key_epoch INTEGER NOT NULL DEFAULT 0,

  -- 状态：active / dissolved
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'dissolved')),

  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),

  FOREIGN KEY (owner_account_digest)
    REFERENCES accounts(account_digest) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_biz_conv_owner
  ON business_conversations(owner_account_digest);
CREATE INDEX IF NOT EXISTS idx_biz_conv_status
  ON business_conversations(status);
```

### 3.2 business_conversation_members（取代 group_members）

```sql
CREATE TABLE IF NOT EXISTS business_conversation_members (
  conversation_id TEXT NOT NULL,
  account_digest TEXT NOT NULL,

  -- 加密的角色 blob（用 group_meta_key 加密，内含 role 等资讯）
  -- 伺服器不知道此人是 owner/admin/member
  encrypted_role_blob TEXT,

  -- 成员状态（伺服器可见，用于 ACL 过滤）
  -- active: 正常成员
  -- left: 自行离开
  -- removed: 被踢除
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'left', 'removed')),

  -- 该成员最后确认的 key epoch（用于判断是否需要补发 key）
  confirmed_epoch INTEGER NOT NULL DEFAULT 0,

  -- 邀请者（可选，用于追踪谁邀请了谁）
  inviter_account_digest TEXT,

  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),

  PRIMARY KEY (conversation_id, account_digest),
  FOREIGN KEY (conversation_id)
    REFERENCES business_conversations(conversation_id) ON DELETE CASCADE,
  FOREIGN KEY (account_digest)
    REFERENCES accounts(account_digest) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_biz_conv_members_account
  ON business_conversation_members(account_digest);
CREATE INDEX IF NOT EXISTS idx_biz_conv_members_status
  ON business_conversation_members(conversation_id, status);
```

### 3.3 business_conversation_tombstones

```sql
CREATE TABLE IF NOT EXISTS business_conversation_tombstones (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,

  -- Tombstone 类型（伺服器可见，用于排序/筛选）
  -- member_joined, member_left, member_removed, ownership_transferred,
  -- policy_changed, friend_added, conversation_dissolved
  tombstone_type TEXT NOT NULL,

  -- 加密的事件描述（用 group_meta_key 加密）
  -- 内含「AAA 已经与 BBB 透过群组成为好友」等可读文字
  encrypted_payload_blob TEXT NOT NULL,

  -- 关联的 account_digest（用于 ACL 查询）
  actor_account_digest TEXT,

  -- 事件时的 key epoch
  key_epoch INTEGER NOT NULL DEFAULT 0,

  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),

  FOREIGN KEY (conversation_id)
    REFERENCES business_conversations(conversation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_biz_conv_tombstones_conv
  ON business_conversation_tombstones(conversation_id, created_at DESC);
```

### 3.4 conversation_acl 复用

现有的 `conversation_acl` 表可直接复用，群组的 conversation_id 会被加入 ACL：

```sql
-- 既有表，不需修改
-- conversation_acl (conversation_id, account_digest, device_id, role, ...)
```

### 3.5 旧表移除

以下表在新 migration 中 **DROP**：
- `groups`
- `group_members`
- `group_invites`

---

## 四、Policy 系统

### 4.1 Policy 结构（客户端明文，伺服器端加密存放）

```javascript
// Policy 由群主设定，用 group_meta_key 加密后存入 encrypted_policy_blob
const policy = {
  v: 1,                          // Policy 版本
  allow_member_invite: false,    // 成员是否可邀请他人加入
  allow_member_friendship: true, // 成员间是否可互加好友
  max_members: 50,               // 最大成员数
  // 未来扩展栏位...
};
```

### 4.2 Policy 变更流程

```
群主修改 Policy
  │
  ├─ 客户端: 用 group_meta_key 加密新 Policy blob
  │
  ├─ POST /api/v1/biz-conv/:convId/policy
  │   { encrypted_policy_blob }
  │
  ├─ 伺服器: 验证操作者为 owner_account_digest → 更新 blob
  │
  ├─ 广播 WebSocket 事件: { type: "biz-conv-policy-updated", conversation_id }
  │
  └─ 各成员收到后下载新 blob → 用 group_meta_key 解密 → 更新本地 Policy
```

### 4.3 Policy 校验

Policy 的执行分为两层：
- **伺服器端**：仅做 ACL 检查（是否为成员、是否为 owner）
- **客户端**：解密 Policy 后做完整校验（是否允许邀请、是否允许互加好友等）

> 设计取舍：伺服器无法校验 Policy 内容（因为是加密的），所以恶意客户端理论上可以绕过 Policy。
> 但这符合 zero-trust 原则——伺服器不参与业务逻辑判断，只做身份验证和路由。
> 未来可考虑「Policy hash commitment」方案来增加可验证性。

---

## 五、核心操作流程

### 5.1 建立商业对话

```
群主 (Alice)                                Server                        成员 (Bob, Carol)
────────────                                ──────                        ─────────────────
  │ 产生 group_seed (32 bytes)                │                               │
  │ 衍生 group_meta_key                       │                               │
  │ 衍生 conversation_id                      │                               │
  │ 加密 meta_blob (名称等)                    │                               │
  │ 加密 policy_blob                          │                               │
  │                                           │                               │
  │── POST /api/v1/biz-conv/create ─────────▶│                               │
  │   { conversation_id,                      │                               │
  │     encrypted_meta_blob,                  │── 建立 business_conversations  │
  │     encrypted_policy_blob,                │── 建立 owner member record    │
  │     members: [bob_digest, carol_digest] } │── 建立 member records         │
  │                                           │── 建立 conversation_acl       │
  │◀── { ok: true } ─────────────────────────│                               │
  │                                           │                               │
  │── 透过 Bob 的 DR session 发送 ──────────▶ │ ─── WS push ───────────────▶ │
  │   KDM { group_seed, epoch: 0,             │                               │ Bob 解密 KDM
  │         conversation_id, meta }           │                               │ 衍生 group_meta_key
  │                                           │                               │ 解密 meta + policy
  │── 透过 Carol 的 DR session 发送 ─────────▶│ ─── WS push ───────────────▶ │
  │   KDM { group_seed, epoch: 0,             │                               │ Carol 同上
  │         conversation_id, meta }           │                               │
```

### 5.2 群主身份转移

```
Alice (current owner)                       Server                        Bob (new owner)
─────────────────────                       ──────                        ────────────────
  │── POST /api/v1/biz-conv/:id/transfer ──▶│                               │
  │   { new_owner: bob_digest }              │                               │
  │                                          │── 验证 Alice 是 owner         │
  │                                          │── 更新 owner_account_digest   │
  │                                          │── 建立 tombstone              │
  │◀── { ok: true } ────────────────────────│                               │
  │                                          │                               │
  │── 透过群组通道发送加密 tombstone ─────────▶│ ─── WS 广播 ───────────────▶│
  │   { type: "ownership_transferred",       │                               │
  │     from: "Alice", to: "Bob" }           │                               │
  │                                          │                               │
  │── 透过 Bob DR session 发送新 Policy ─────▶│                               │
  │   (Bob 现在可修改 Policy)                 │                               │
```

### 5.3 邀请成员

```
根据 Policy.allow_member_invite 决定谁可以邀请：

if allow_member_invite == true:
  任何 active 成员都可以邀请
else:
  仅 owner 可以邀请

邀请者 (Alice)                              Server                        被邀请者 (Dave)
──────────────                              ──────                        ───────────────
  │── POST /api/v1/biz-conv/:id/invite ────▶│                               │
  │   { invitee: dave_digest }               │                               │
  │                                          │── 验证 Alice 是 active 成员   │
  │                                          │── 建立 Dave member record     │
  │                                          │── 建立 Dave ACL               │
  │◀── { ok: true } ────────────────────────│                               │
  │                                          │                               │
  │── 透过 Dave 的 DR session 发送 KDM ─────▶│ ─── WS push ──────────────▶  │
  │   { group_seed, epoch, conv_id, meta }   │                               │ 解密 KDM
  │                                          │                               │ 加入对话
  │── 群组 tombstone: "Dave 已加入" ─────────▶│ ─── WS 广播 ──────────────▶  │
```

### 5.4 踢除成员

```
群主 (Alice)                                Server                        被踢者 (Eve)
────────────                                ──────                        ─────────────
  │── POST /api/v1/biz-conv/:id/remove ────▶│                               │
  │   { target: eve_digest }                 │                               │
  │                                          │── 验证 Alice 是 owner         │
  │                                          │── 更新 Eve status = removed   │
  │                                          │── 移除 Eve ACL                │
  │                                          │── 建立 tombstone              │
  │◀── { ok: true } ────────────────────────│                               │
  │                                          │── WS 通知 Eve: removed ─────▶│
  │                                          │                               │ Eve 清除本地对话资料
  │                                          │                               │
  │── Key Rotation (epoch N+1) ─────────────│                               │
  │   透过每位剩余成员 DR session 发送新 seed │                               │
  │── 群组 tombstone: "Eve 已被移除" ────────▶│ ─── WS 广播 ──────────────▶  │
```

### 5.5 成员离开

```
成员 (Bob)                                  Server
──────────                                  ──────
  │── POST /api/v1/biz-conv/:id/leave ────▶│
  │                                         │── 验证 Bob 是 active 成员
  │                                         │── 验证 Bob 不是 owner（owner 不能离开，必须先转移）
  │                                         │── 更新 Bob status = left
  │                                         │── 移除 Bob ACL
  │                                         │── 建立 tombstone
  │◀── { ok: true } ───────────────────────│
  │                                         │── WS 广播 tombstone ─────────▶ 其他成员
  │ 清除本地对话资料                          │
  │                                         │── 通知 owner 执行 Key Rotation
```

> 注意：成员只能「离开」，**不能删除群组对话**。对话记录在离开后由客户端从 UI 中隐藏，但不会从伺服器删除（其他成员仍可看到）。

### 5.6 群主解散群组

```
群主 (Alice)                                Server
────────────                                ──────
  │── POST /api/v1/biz-conv/:id/dissolve ─▶│
  │                                         │── 验证 Alice 是 owner
  │                                         │── WS 广播: conversation_dissolved
  │                                         │── 硬删除:
  │                                         │     DELETE FROM messages_secure WHERE conversation_id = ?
  │                                         │     DELETE FROM attachments WHERE conversation_id = ?
  │                                         │     DELETE FROM business_conversation_tombstones WHERE conversation_id = ?
  │                                         │     DELETE FROM business_conversation_members WHERE conversation_id = ?
  │                                         │     DELETE FROM conversation_acl WHERE conversation_id = ?
  │                                         │     DELETE FROM business_conversations WHERE conversation_id = ?
  │◀── { ok: true } ───────────────────────│
  │                                         │
  │ 清除本地所有相关资料                      │ 所有成员收到 WS 通知后清除本地资料
```

### 5.7 群内互加好友

```
前提：Policy.allow_member_friendship == true

成员 A                                      Server / 群组通道                成员 B
──────                                      ───────────────                 ──────
  │── 透过群组通道发送好友请求 ────────────────▶│                               │
  │   (加密讯息: friend_request)               │── WS 转发 ──────────────────▶│
  │                                            │                              │ 解密，显示好友请求
  │                                            │◀── 接受（加密回应）───────────│
  │◀── WS 转发 ───────────────────────────────│                              │
  │                                            │                              │
  │ 双方开始一般的 invite-dropbox 好友建立流程    │                              │
  │ (X3DH → DR session → 新的 1-to-1 对话)     │                              │
  │                                            │                              │
  │── 群组 tombstone ─────────────────────────▶│── WS 广播 ─────────────────▶│
  │   "A 已经与 B 透过群组成为好友"              │                              │
```

---

## 六、API 端点设计

### 6.1 商业对话 CRUD

| Method | Path | 权限 | 说明 |
|--------|------|------|------|
| POST | `/api/v1/biz-conv/create` | 已登入用户 | 建立商业对话 |
| GET | `/api/v1/biz-conv/:convId` | 成员 | 取得对话资讯（加密 blob） |
| PUT | `/api/v1/biz-conv/:convId/meta` | owner | 更新加密 meta blob |
| PUT | `/api/v1/biz-conv/:convId/policy` | owner | 更新加密 policy blob |
| POST | `/api/v1/biz-conv/:convId/dissolve` | owner | 解散（硬删除） |

### 6.2 成员管理

| Method | Path | 权限 | 说明 |
|--------|------|------|------|
| POST | `/api/v1/biz-conv/:convId/invite` | owner 或成员（依 policy） | 邀请成员 |
| POST | `/api/v1/biz-conv/:convId/remove` | owner | 踢除成员 |
| POST | `/api/v1/biz-conv/:convId/leave` | 成员（非 owner） | 离开群组 |
| POST | `/api/v1/biz-conv/:convId/transfer` | owner | 转移群主 |
| GET | `/api/v1/biz-conv/:convId/members` | 成员 | 取得成员列表 |

### 6.3 Tombstone

| Method | Path | 权限 | 说明 |
|--------|------|------|------|
| POST | `/api/v1/biz-conv/:convId/tombstone` | 成员 | 新增 tombstone |
| GET | `/api/v1/biz-conv/:convId/tombstones` | 成员 | 取得 tombstone 列表 |

### 6.4 Key Epoch

| Method | Path | 权限 | 说明 |
|--------|------|------|------|
| POST | `/api/v1/biz-conv/:convId/epoch` | owner | 递增 epoch |
| GET | `/api/v1/biz-conv/:convId/epoch` | 成员 | 查询当前 epoch |

---

## 七、WebSocket 事件

```javascript
// 群组相关 WS 事件类型
const BIZ_CONV_WS_EVENTS = {
  // 群组讯息（Sender Key 加密）
  'biz-conv-message': {
    conversation_id: String,
    sender_account_digest: String,
    sender_device_id: String,
    epoch: Number,
    counter: Number,
    iv_b64: String,
    ciphertext_b64: String,
    ts: Number
  },

  // 成员变动通知
  'biz-conv-member-changed': {
    conversation_id: String,
    action: 'joined' | 'left' | 'removed',
    account_digest: String,
    tombstone_id: String
  },

  // Policy 更新通知
  'biz-conv-policy-updated': {
    conversation_id: String,
    epoch: Number
  },

  // 群主转移通知
  'biz-conv-ownership-transferred': {
    conversation_id: String,
    new_owner_account_digest: String,
    tombstone_id: String
  },

  // 群组解散通知
  'biz-conv-dissolved': {
    conversation_id: String
  },

  // Key Rotation 通知（提醒成员检查新的 KDM）
  'biz-conv-key-rotated': {
    conversation_id: String,
    new_epoch: Number
  }
};
```

---

## 八、Tombstone 类型定义

```javascript
const TOMBSTONE_TYPES = {
  MEMBER_JOINED: 'member_joined',
  MEMBER_LEFT: 'member_left',
  MEMBER_REMOVED: 'member_removed',
  OWNERSHIP_TRANSFERRED: 'ownership_transferred',
  POLICY_CHANGED: 'policy_changed',
  FRIEND_ADDED: 'friend_added',         // "{A} 已经与 {B} 透过群组成为好友"
  CONVERSATION_DISSOLVED: 'conversation_dissolved'
};

// Tombstone encrypted payload 结构
const tombstonePayload = {
  v: 1,
  type: 'friend_added',
  actor: 'Alice',           // 操作者暱称（加密，仅成员可见）
  target: 'Bob',            // 目标暱称（加密，仅成员可见）
  message: 'Alice 已经与 Bob 透过群组成为好友',  // 人类可读描述
  ts: 1710000000000
};
```

---

## 九、客户端资料模型

### 9.1 本地储存（IndexedDB）

```javascript
// 商业对话本地快取
const BizConversationStore = {
  // conversation_id → { group_seed, epoch, meta, policy, members, ... }
  conversations: IndexedDB('biz-conversations'),

  // Sender Key chain states
  senderKeys: IndexedDB('biz-conv-sender-keys'),

  // 历史 epoch seeds（用于解密历史讯息）
  epochSeeds: IndexedDB('biz-conv-epoch-seeds')
};
```

### 9.2 敏感资料保护

- `group_seed` 和 `group_meta_key` 以使用者 MK 加密后存入 IndexedDB
- 不使用 localStorage/sessionStorage 存放任何群组密钥
- 密钥仅在记忆体中解密使用，用完即丢

---

## 十、讯息流整合

### 10.1 发送群组讯息

```javascript
async function sendBizConvMessage(conversationId, plaintext) {
  // 1. 从本地取得 group_seed 和 epoch
  const { groupSeed, epoch } = await BizConversationStore.get(conversationId);

  // 2. 衍生 sender chain key
  const senderChainKey = await deriveSenderChainKey(groupSeed, epoch, myDeviceId);

  // 3. 推进 chain，取得 message key
  const { messageKey, counter, newChainKey } = advanceSenderChain(senderChainKey);

  // 4. AES-256-GCM 加密
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = buildBizConvAad({ epoch, deviceId: myDeviceId, counter });
  const ciphertext = await aeadEncrypt(messageKey, iv, plaintext, aad);

  // 5. 透过 WS 或 HTTP 发送
  await send({
    type: 'biz-conv-message',
    conversation_id: conversationId,
    epoch, counter,
    sender_device_id: myDeviceId,
    iv_b64: bytesToB64Url(iv),
    ciphertext_b64: bytesToB64Url(ciphertext)
  });

  // 6. 更新本地 chain state
  await BizConversationStore.updateSenderChain(conversationId, newChainKey, counter);
}
```

### 10.2 接收群组讯息

```javascript
async function receiveBizConvMessage(envelope) {
  const { conversation_id, epoch, counter, sender_device_id, iv_b64, ciphertext_b64 } = envelope;

  // 1. 取得对应 epoch 的 group_seed
  const groupSeed = await BizConversationStore.getEpochSeed(conversation_id, epoch);

  // 2. 衍生发送者的 sender chain key
  const senderChainKey = await deriveSenderChainKey(groupSeed, epoch, sender_device_id);

  // 3. 推进至目标 counter，取得 message key
  const messageKey = await advanceToCounter(senderChainKey, counter);

  // 4. AES-256-GCM 解密
  const aad = buildBizConvAad({ epoch, deviceId: sender_device_id, counter });
  const plaintext = await aeadDecrypt(messageKey, b64UrlToBytes(iv_b64), b64UrlToBytes(ciphertext_b64), aad);

  return plaintext;
}
```

---

## 十一、实作阶段规划

### Phase 1 — 基础架构（本次）

1. 移除旧群组程式码（DB schema 中的 groups/group_members/group_invites、worker endpoints、前端 API/feature/UI）
2. 建立新 DB migration（business_conversations、business_conversation_members、business_conversation_tombstones）
3. 建立 worker 端 CRUD endpoints（含 ACL 验证）
4. 建立前端 API wrapper

### Phase 2 — 加密通讯

5. 实作 group_seed 衍生和 group_meta_key 加密
6. 实作 Sender Key 协议（加解密）
7. 实作 Key Distribution Message（透过 pairwise DR session）
8. 实作 Key Rotation 机制
9. 整合至 messages-flow pipeline

### Phase 3 — 群组管理

10. 实作 Policy 系统
11. 实作群主转移
12. 实作成员邀请/踢除/离开
13. 实作 Tombstone 系统

### Phase 4 — 好友功能

14. 实作群内互加好友流程
15. 实作 Policy 控制（allow_member_friendship）
16. 整合 invite-dropbox 好友流程

### Phase 5 — UI

17. 建立商业对话建立 UI
18. 建立商业对话聊天 UI
19. 整合至对话列表
20. Tombstone 显示

---

## 十二、安全考量

### 12.1 威胁模型

| 攻击者 | 可得到什么 | 无法得到什么 |
|--------|-----------|-------------|
| 入侵伺服器 DB | 加密 blob、conversation_id hash、成员 account_digest | 群组名称、Policy、讯息明文、成员角色 |
| 窃听网路 | TLS 密文 | 任何明文 |
| 被踢成员 | 踢除前的历史讯息（持有旧 epoch key） | 踢除后的新讯息（新 epoch key 未分发） |
| 恶意客户端 | 可绕过 Policy（客户端执行） | 无法冒充其他成员（DR session 绑定身份） |

### 12.2 已知限制

1. **伺服器可见成员 account_digest**：这是 ACL 必需，无法避免。攻击者可知道「谁在同一个 conversation_id 里」，但不知道那是什么群组。
2. **Policy 仅客户端执行**：恶意客户端可以忽略 Policy 限制。未来可透过 Policy hash commitment 改善。
3. **被踢成员的前向安全**：被踢者仍持有旧 epoch 的 key，可解密踢除前的历史讯息。这是 Sender Key 协议的固有限制。
4. **owner 单点风险**：目前 owner 是唯一可执行管理操作的角色。未来可扩展为 admin 角色。

### 12.3 与现有 1-to-1 加密的差异

| | 1-to-1 (DR) | 商业对话 (Sender Key) |
|--|---|---|
| 前向安全 | 每条讯息 | 每次 Key Rotation |
| 密钥分发 | X3DH（一次性） | KDM via DR（每次 rotation） |
| 成员异动 | N/A | Key Rotation |
| 讯息加密 | Per-recipient DR | 共享 Sender Key chain |
| 效能 | O(1) per message | O(1) per message, O(N) per rotation |
