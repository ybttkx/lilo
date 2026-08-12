# 商业对话 — 客户端资料模型规格

> 版本：v1.1-draft | 日期：2026-03-16

---

## 一、储存架构

### 1.1 核心原则 — 加密回存伺服器持久化

SENTRY Messenger 的客户端遵循 **「伺服器加密持久化 + 本地注水还原」** 模式：

- **所有持久化资料**都以 MK（Master Key）加密后回存至伺服器（D1）
- **登入时**：从伺服器拉取加密 blob → 用 MK 解密 → 注水到记忆体中
- **登出时**：清除所有本地资料（记忆体 + 任何暂存）
- **同一帐号目前只有一个 deviceId**

```
登入
  │
  ├── OPAQUE 认证 → 取得 MK
  ├── 从伺服器拉取加密的商业对话状态
  │     ├── business_conversations → 加密 meta/policy blob
  │     ├── business_conversation_members → 加密 role blob
  │     └── contact_secrets_backup → 包含 group_seed（加密）
  ├── 用 MK 解密 → 注水到记忆体中
  └── 建立 WS 连线 → 开始接收即时事件

登出
  └── 清除所有本地资料（记忆体归零）
```

### 1.2 不使用 IndexedDB / localStorage / sessionStorage

与旧版群组（使用 localStorage 存 draft）不同：
- **不使用 IndexedDB** 做商业对话持久化
- **不使用 localStorage / sessionStorage**
- 所有状态都是 **记忆体 + 伺服器加密 blob**
- 登出即消失，登入时从伺服器重建

### 1.3 group_seed 的持久化

group_seed 是商业对话的核心密钥，需要可靠持久化：

```
group_seed 持久化路径:
  │
  ├── 方案 A: 包含在 contact_secrets_backup 中
  │     客户端定期将所有 contact secrets（含 group_seeds）
  │     以 MK 加密后上传至伺服器
  │     登入时拉取 → 解密 → 还原所有 group_seeds
  │
  └── 方案 B: 专用的 biz-conv-secrets-backup 端点
        类似 contact_secrets_backup 但专门存放商业对话密钥
        { conversation_id → { group_seed, epoch, sender_chain_state } }
```

> 建议采用方案 A（复用现有 contact_secrets_backup 机制），
> 在 backup payload 中新增 `biz_conv_seeds` 区段。

---

## 二、记忆体资料结构

### 2.1 BizConvStore（记忆体 singleton）

```javascript
// 登入后注水，登出时清除
const BizConvStore = {
  // conversation_id → ConversationState
  conversations: new Map(),

  // 从伺服器加密 backup 还原
  async hydrate(masterKey, encryptedBackup) { ... },

  // 加密后回存伺服器
  async persist(masterKey) { ... },

  // 登出时清除
  clear() {
    this.conversations.clear();
  }
};
```

### 2.2 Conversation State（记忆体）

```javascript
// 存在 BizConvStore.conversations Map 中
// key: conversation_id
const conversationState = {
  conversation_id: 'SHA256-hash',
  owner_account_digest: 'hex',
  status: 'active',                    // active | dissolved

  // === 密钥（记忆体中，不持久化到本地） ===
  seeds: {
    // epoch → group_seed (Uint8Array)
    0: Uint8Array(32),
    1: Uint8Array(32)    // key rotation 后会有多个 epoch
  },
  currentEpoch: 0,

  // 衍生的 CryptoKey（记忆体快取，可从 seed 重新衍生）
  _groupMetaKey: null,   // CryptoKey (AES-GCM)

  // === 解密后的 metadata ===
  meta: {
    name: '商业对话名称',
    description: '描述',
    avatar_b64: null,
    created_by_nickname: 'Alice',
    created_at: 1710000000000
  },

  // === 解密后的 Policy ===
  policy: {
    v: 1,
    allow_member_invite: false,
    allow_member_friendship: true,
    max_members: 50
  },

  // === 成员列表（解密后） ===
  members: [
    {
      account_digest: 'hex',
      status: 'active',
      role: 'owner',
      nickname: 'Alice',
      confirmed_epoch: 0,
      is_friend: false
    }
  ],

  // === Sender Key Chain States ===
  senderChains: {
    // `${epoch}:${device_id}` → ChainState
    '0:my-device-id': {
      chainKey: Uint8Array(32),
      counter: 42,
      skippedKeys: new Map()  // counter → messageKey
    }
  },

  // === UI 状态 ===
  unreadCount: 0,
  lastMessagePreview: null,
  lastSyncTs: 0
};
```

### 2.3 Sender Chain State

```javascript
const chainState = {
  chainKey: Uint8Array(32),      // 当前 chain key
  counter: 42,                   // 已发送/接收到的最新 counter

  // 跳过的 message keys（用于乱序讯息解密）
  // 最多保留 100 个，超过则丢弃最旧的
  skippedKeys: new Map([
    // [counter, messageKey]
    [38, Uint8Array(32)],
    [40, Uint8Array(32)]
  ])
};
```

---

## 三、伺服器端加密 Backup 结构

### 3.1 商业对话密钥 Backup

扩展现有的 contact_secrets_backup 机制：

```javascript
// 回存至伺服器的加密 payload（以 MK 加密）
const bizConvBackupPayload = {
  v: 1,
  conversations: {
    'conv-id-1': {
      seeds: {
        0: 'base64url(group_seed_epoch_0)',
        1: 'base64url(group_seed_epoch_1)'
      },
      current_epoch: 1,
      sender_chains: {
        '1:my-device-id': {
          chain_key_b64: 'base64url(chain_key)',
          counter: 42
          // skipped_keys 不回存（体积太大且短期有效）
        }
      }
    }
  },
  updated_at: 1710000000000
};

// 加密并上传
const encrypted = await wrapWithMK_JSON(bizConvBackupPayload, masterKey, 'biz-conv-backup/v1');
await uploadBizConvBackup(encrypted);
```

### 3.2 Backup 触发时机

```javascript
// 以下事件触发 backup：
// 1. 建立/加入商业对话（收到 KDM）
// 2. Key Rotation（收到新 epoch seed）
// 3. 定期备份（例如每 5 分钟，如有变更）
// 4. 应用程式进入背景前

async function triggerBizConvBackup() {
  if (!bizConvBackupDirty) return;
  const payload = buildBizConvBackupPayload();
  const encrypted = await wrapWithMK_JSON(payload, masterKey, 'biz-conv-backup/v1');
  await uploadBizConvBackup(encrypted);
  bizConvBackupDirty = false;
}
```

### 3.3 登入还原流程

```javascript
async function hydrateOnLogin(masterKey) {
  // 1. 拉取加密的商业对话 backup
  const encryptedBackup = await fetchBizConvBackup();
  if (!encryptedBackup) return; // 无商业对话资料

  // 2. 解密
  const backup = await unwrapWithMK_JSON(encryptedBackup, masterKey);

  // 3. 注水到记忆体
  for (const [convId, convData] of Object.entries(backup.conversations)) {
    const state = createConversationState(convId);

    // 还原 seeds
    for (const [epoch, seedB64] of Object.entries(convData.seeds)) {
      state.seeds[Number(epoch)] = b64UrlToBytes(seedB64);
    }
    state.currentEpoch = convData.current_epoch;

    // 衍生 groupMetaKey
    const currentSeed = state.seeds[state.currentEpoch];
    state._groupMetaKey = await deriveGroupMetaKey(currentSeed);

    // 还原 sender chain states
    for (const [key, chain] of Object.entries(convData.sender_chains || {})) {
      state.senderChains[key] = {
        chainKey: b64UrlToBytes(chain.chain_key_b64),
        counter: chain.counter,
        skippedKeys: new Map()
      };
    }

    BizConvStore.conversations.set(convId, state);
  }

  // 4. 从伺服器拉取加密 meta/policy blob 并解密
  for (const [convId, state] of BizConvStore.conversations) {
    const convInfo = await apiBizConvGet(convId);
    if (convInfo.status === 'dissolved') {
      BizConvStore.conversations.delete(convId);
      continue;
    }
    state.owner_account_digest = convInfo.owner_account_digest;
    state.status = convInfo.status;
    state.meta = await decryptMetaBlob(state._groupMetaKey, convInfo.encrypted_meta_blob);
    state.policy = await decryptPolicy(state._groupMetaKey, convInfo.encrypted_policy_blob);

    // 拉取成员列表
    const { members } = await apiBizConvMembers(convId);
    state.members = members.map(m => ({
      account_digest: m.account_digest,
      status: m.status,
      confirmed_epoch: m.confirmed_epoch,
      ...decryptRoleBlob(state._groupMetaKey, m.encrypted_role_blob)
    }));
  }
}
```

---

## 四、对话列表整合

### 4.1 conversation-updates.js 扩展

现有的对话列表仅支援 1-to-1。商业对话需要整合：

```javascript
// 对话列表项目结构（扩展）
const conversationThread = {
  // 共通栏位
  conversationId: 'SHA256-hash',
  type: 'biz-conv',               // 新增：'dm' | 'biz-conv'
  lastMessage: { preview: '...', ts: 1710000000000 },
  unreadCount: 3,
  updatedAt: 1710000000000,

  // 商业对话特有栏位
  bizConv: {
    name: '商业对话名称',
    memberCount: 5,
    isOwner: false,
    status: 'active'
  },

  // 1-to-1 特有栏位（null for biz-conv）
  peerKey: null,
  peerNickname: null
};
```

### 4.2 排序规则

商业对话与 1-to-1 对话混合排序，按最后讯息时间降序：

```javascript
function sortConversationThreads(threads) {
  return threads.sort((a, b) => {
    const tsA = a.lastMessage?.ts || a.updatedAt || 0;
    const tsB = b.lastMessage?.ts || b.updatedAt || 0;
    return tsB - tsA;
  });
}
```

---

## 五、Timeline Store 扩展

### 5.1 timeline-store.js 整合

```javascript
// 现有 USER_MESSAGE_TYPES 扩展
const USER_MESSAGE_TYPES = new Set([
  'TEXT', 'MEDIA', 'CALL_LOG', 'PLACEHOLDER', 'SYSTEM',
  'CONVERSATION_DELETED', 'CONTACT_SHARE',
  // 新增
  'BIZ_CONV_TEXT',
  'BIZ_CONV_MEDIA',
  'BIZ_CONV_TOMBSTONE'
]);
```

### 5.2 Tombstone 在 Timeline 中的表示

```javascript
const tombstoneTimelineEntry = {
  id: 'tombstone-uuid',
  conversationId: 'SHA256-hash',
  type: 'BIZ_CONV_TOMBSTONE',
  content: {
    tombstone_type: 'friend_added',
    message: 'Alice 已经与 Bob 透过群组成为好友'
  },
  ts: 1710000000000,
  isSystem: true
};
```

---

## 六、Messages Flow 整合

### 6.1 messages-flow/hybrid-flow.js 扩展

```javascript
// 讯息接收决策树
function classifyIncomingMessage(envelope) {
  if (envelope.type === 'biz-conv-message') {
    return 'BIZ_CONV';          // 走 Sender Key 解密路径
  }
  if (envelope.type === 'secure-message') {
    return 'DM';                // 走 DR 解密路径
  }
  // ...
}
```

### 6.2 发送流程

```javascript
async function processBizConvOutboxItem(item) {
  const { conversationId, plaintext } = item;

  // 1. 取得记忆体中的 session state
  const state = BizConvStore.conversations.get(conversationId);
  if (!state) throw new Error('No active session');

  // 2. Sender Key 加密
  const myChainKey = `${state.currentEpoch}:${myDeviceId}`;
  const chain = state.senderChains[myChainKey];
  const envelope = await encryptBizConvMessage(
    state.seeds[state.currentEpoch],
    state.currentEpoch,
    myDeviceId,
    chain.counter,
    plaintext
  );

  // 3. 更新 chain state
  chain.counter++;

  // 4. 透过 WS 发送
  ws.send(JSON.stringify({
    type: 'biz-conv-message',
    conversation_id: conversationId,
    message_id: crypto.randomUUID(),
    ...envelope
  }));

  // 5. 标记需要 backup
  bizConvBackupDirty = true;
}
```

---

## 七、清除策略

### 7.1 登出时

```javascript
async function cleanupOnLogout() {
  // 清除记忆体中的所有商业对话状态
  BizConvStore.clear();

  // 所有密钥（group_seed, meta_key, chain_key）随记忆体清除
  // 下次登入时从伺服器加密 backup 重建
}
```

### 7.2 成员离开/被踢时

```javascript
async function cleanupAfterLeave(conversationId) {
  // 1. 从记忆体移除该对话的所有密钥
  BizConvStore.conversations.delete(conversationId);

  // 2. 更新伺服器端 backup（移除该对话的 seed 资料）
  bizConvBackupDirty = true;
  await triggerBizConvBackup();

  // 3. UI 上隐藏对话（但不删除伺服器端的对话记录）
}
```

### 7.3 群组解散时

```javascript
async function cleanupAfterDissolve(conversationId) {
  // 1. 从记忆体完全移除
  BizConvStore.conversations.delete(conversationId);

  // 2. 更新伺服器端 backup
  bizConvBackupDirty = true;
  await triggerBizConvBackup();

  // 3. 伺服器已硬删除所有资料（由 owner 的 dissolve API 触发）
  // 4. UI 上移除对话
}
```
