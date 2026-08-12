# 商业对话 — 密钥体系与加密协议规格

> 版本：v1.0-draft | 日期：2026-03-16

---

## 一、密钥层级总览

```
group_seed (32 bytes, crypto.getRandomValues)
  │
  ├── group_meta_key ── HKDF-SHA256(group_seed, salt=0^32, info="sentry/biz-conv/meta-key/v1")
  │     │
  │     ├── 加密 meta blob (群组名称、描述、avatar)
  │     ├── 加密 policy blob
  │     ├── 加密 tombstone payload
  │     └── 加密 member role blob
  │
  ├── sender_chain_key[device] ── HKDF-SHA256(group_seed, salt=0^32,
  │     │                            info="sentry/biz-conv/sender-key/v1/{epoch}/{device_id}")
  │     │
  │     └── message_key[n] ── HKDF-SHA256(sender_chain_key[n-1],
  │           │                  salt=0^32, info="sentry/biz-conv/msg-key/v1")
  │           └── AES-256-GCM 加密讯息
  │
  └── conversation_token ── HKDF-SHA256(group_seed, salt=0^32,
        │                      info="sentry/conv-token/{deviceId}")
        └── SHA-256 → conversation_id (伺服器端路由识别)
```

---

## 二、group_seed 管理

### 2.1 产生

```javascript
const groupSeed = crypto.getRandomValues(new Uint8Array(32));
```

- 每个 epoch 对应一个独立的 group_seed
- epoch 0 的 seed 由群主在建群时产生
- epoch N+1 的 seed 在 key rotation 时由群主（或具权限者）重新产生

### 2.2 分发方式 — Key Distribution Message (KDM)

group_seed **不得** 明文传输或存放于伺服器。分发透过每位成员的 pairwise DR session：

```javascript
// KDM 结构（明文，透过 DR session 加密后传输）
const kdm = {
  v: 1,
  msg_type: 'biz-conv-kdm',
  conversation_id: '<hash>',
  epoch: 0,
  group_seed_b64: bytesToB64Url(groupSeed),
  meta: {
    name: '商业对话名称',  // 冗余，方便接收者立即显示
    created_by: 'Alice'
  },
  ts: Date.now()
};

// 透过 DR session 加密发送给每位成员
for (const member of members) {
  const drSession = await loadDRSession(member.peerKey);
  const encrypted = await drEncryptText(drSession, JSON.stringify(kdm));
  await sendViaDR(member, encrypted);
}
```

### 2.3 持久化（伺服器加密 Backup）

group_seed **不存放在本地**（登出时清除所有本地资料）。
持久化透过现有的 contact_secrets_backup 机制扩展：

```javascript
// 触发 backup：在收到 KDM 或 key rotation 后
// 将所有 group_seeds 打包进 backup payload
const backupPayload = {
  v: 1,
  // ... 现有的 contact secrets ...
  biz_conv_seeds: {
    'conv-id-1': {
      seeds: { 0: bytesToB64Url(groupSeed_epoch0) },
      current_epoch: 0,
      sender_chains: { ... }
    }
  }
};

// 以 MK 加密后上传伺服器
const encrypted = await wrapWithMK_JSON(backupPayload, masterKeyBytes, 'biz-conv-backup/v1');
await uploadBizConvBackup(encrypted);

// 登入时：从伺服器拉取 → MK 解密 → 注水到记忆体
```

> 注意：必须在 `ALLOWED_ENVELOPE_INFO_TAGS` 中新增 `biz-conv-backup/v1`
>
> 登出时记忆体中的 group_seed 会被清除，下次登入从伺服器 backup 还原。
> 同一帐号目前只有一个 deviceId，所以不需要跨装置同步。

---

## 三、group_meta_key 规格

### 3.1 衍生

```javascript
async function deriveGroupMetaKey(groupSeed) {
  const baseKey = await crypto.subtle.importKey(
    'raw', groupSeed, 'HKDF', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode('sentry/biz-conv/meta-key/v1')
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}
```

### 3.2 加密 Meta Blob

```javascript
async function encryptMetaBlob(metaKey, meta) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(meta));
  const aad = new TextEncoder().encode('sentry/biz-conv/meta/v1');
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    metaKey,
    plaintext
  );
  return {
    v: 1,
    iv_b64: bytesToB64Url(iv),
    ct_b64: bytesToB64Url(new Uint8Array(ciphertext))
  };
}
```

### 3.3 Meta Blob 明文结构

```javascript
const metaPlaintext = {
  v: 1,
  name: '我的商业群组',
  description: '可选的群组描述',
  avatar_b64: null,         // 可选的群组头像（base64 encoded small image）
  created_by_nickname: 'Alice',
  created_at: 1710000000000
};
```

---

## 四、Sender Key Protocol

### 4.1 Sender Chain Key 衍生

每个 (epoch, device_id) 组合衍生一条独立的 sender chain：

```javascript
async function deriveSenderChainKey(groupSeed, epoch, deviceId) {
  const baseKey = await crypto.subtle.importKey(
    'raw', groupSeed, 'HKDF', false, ['deriveBits']
  );
  const info = `sentry/biz-conv/sender-key/v1/${epoch}/${deviceId}`;
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode(info)
    },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}
```

### 4.2 Chain Advancement（链推进）

```javascript
async function advanceSenderChain(chainKey) {
  // 衍生 message key
  const mkBase = await crypto.subtle.importKey('raw', chainKey, 'HKDF', false, ['deriveBits']);
  const mkBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF', hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode('sentry/biz-conv/msg-key/v1')
    },
    mkBase, 256
  );
  const messageKey = new Uint8Array(mkBits);

  // 推进 chain key
  const ckBase = await crypto.subtle.importKey('raw', chainKey, 'HKDF', false, ['deriveBits']);
  const ckBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF', hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode('sentry/biz-conv/chain-advance/v1')
    },
    ckBase, 256
  );
  const nextChainKey = new Uint8Array(ckBits);

  return { messageKey, nextChainKey };
}
```

### 4.3 讯息加密

```javascript
async function encryptBizConvMessage(groupSeed, epoch, myDeviceId, counter, plaintext) {
  // 1. 衍生 sender chain key
  let chainKey = await deriveSenderChainKey(groupSeed, epoch, myDeviceId);

  // 2. 推进 chain 至目标 counter
  let messageKey;
  for (let i = 0; i <= counter; i++) {
    const result = await advanceSenderChain(chainKey);
    messageKey = result.messageKey;
    chainKey = result.nextChainKey;
  }

  // 3. AES-256-GCM
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = buildBizConvAad({ v: 1, epoch, deviceId: myDeviceId, counter });
  const key = await crypto.subtle.importKey('raw', messageKey, 'AES-GCM', false, ['encrypt']);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    new TextEncoder().encode(JSON.stringify(plaintext))
  );

  return {
    epoch,
    sender_device_id: myDeviceId,
    counter,
    iv_b64: bytesToB64Url(iv),
    ciphertext_b64: bytesToB64Url(new Uint8Array(ct))
  };
}
```

### 4.4 AAD 结构

```javascript
function buildBizConvAad({ v = 1, epoch, deviceId, counter }) {
  // 固定格式，确保接收方能重建完全相同的 AAD
  return new TextEncoder().encode(
    `sentry/biz-conv/aad/v${v}:${epoch}:${deviceId}:${counter}`
  );
}
```

### 4.5 讯息解密

```javascript
async function decryptBizConvMessage(groupSeed, envelope) {
  const { epoch, sender_device_id, counter, iv_b64, ciphertext_b64 } = envelope;

  // 1. 衍生发送者的 sender chain key
  let chainKey = await deriveSenderChainKey(groupSeed, epoch, sender_device_id);

  // 2. 推进 chain 至目标 counter
  let messageKey;
  for (let i = 0; i <= counter; i++) {
    const result = await advanceSenderChain(chainKey);
    messageKey = result.messageKey;
    chainKey = result.nextChainKey;
  }

  // 3. AES-256-GCM 解密
  const iv = b64UrlToBytes(iv_b64);
  const ct = b64UrlToBytes(ciphertext_b64);
  const aad = buildBizConvAad({ v: 1, epoch, deviceId: sender_device_id, counter });
  const key = await crypto.subtle.importKey('raw', messageKey, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key, ct
  );

  return JSON.parse(new TextDecoder().decode(plain));
}
```

### 4.6 Sender Chain State 本地快取

为避免每次都从 counter=0 重新衍生，客户端应快取每个 (conversation_id, epoch, device_id) 的当前 chain state：

```javascript
// IndexedDB store: 'biz-conv-sender-chains'
// Key: `${conversationId}:${epoch}:${deviceId}`
// Value: { chainKey: Uint8Array, counter: Number }
```

- **发送方**：每次发送后更新自己的 chain state
- **接收方**：快取每位发送者的最新 chain state
- **乱序讯息**：如果收到 counter > 本地 counter + MAX_SKIP (100)，拒绝解密
- **跳过的 key**：快取 skipped message keys（最多 100 per chain），用于乱序到达的讯息

---

## 五、Key Rotation 协议

### 5.1 触发条件

| 事件 | 由谁触发 |
|------|---------|
| 成员被踢除 | 群主 |
| 成员自行离开 | 群主（收到离开通知后） |
| 群主主动轮换 | 群主 |

### 5.2 流程

```
群主 Alice:
  1. 产生新的 group_seed_N+1
  2. POST /api/v1/biz-conv/:convId/epoch  →  server 递增 epoch
  3. 对每位剩余 active 成员：
     - 透过 pairwise DR session 发送 KDM { epoch: N+1, group_seed_N+1 }
  4. 群组讯息（群组频道）使用新 sender chain key

其他成员:
  1. 收到 KDM
  2. 储存新 group_seed 至本地
  3. 衍生新的 group_meta_key 和 sender chain keys
  4. 确认 epoch 更新：POST /api/v1/biz-conv/:convId/epoch/confirm { epoch: N+1 }
  5. 后续讯息使用新 epoch 加密
```

### 5.3 Epoch 确认机制

伺服器端追踪每位成员的 `confirmed_epoch`：
- 如果某成员的 `confirmed_epoch < current_epoch`，群主需要重新分发 KDM
- 这处理了成员离线时错过 KDM 的情况

### 5.4 历史讯息存取

- 客户端保留所有曾持有的 epoch seeds
- 解密历史讯息时，根据 `envelope.epoch` 选择对应的 seed
- 被踢成员在离开后客户端清除所有 seed（但无法强制执行）

---

## 六、conversation_id 衍生

复用现有的 `deriveConversationContext` 机制：

```javascript
import { deriveConversationContext } from '../../shared/conversation/context.js';

async function deriveBizConvId(groupSeed, deviceId) {
  // 与 1-to-1 使用完全相同的衍生函数
  const { conversationId, tokenB64 } = await deriveConversationContext(groupSeed, { deviceId });
  return { conversationId, tokenB64 };
}
```

> 注意：conversation_id 对伺服器而言只是一个 opaque hash，无法区分是 1-to-1 还是商业对话。
> 这是设计目标——伺服器不应知道对话类型。

---

## 七、与现有加密系统的整合点

### 7.1 AEAD 模组 (`shared/crypto/aead.js`)

新增以下 info tags 到 `ALLOWED_ENVELOPE_INFO_TAGS`：

```javascript
'biz-conv-seed/v1',    // group_seed 本地存放加密
'biz-conv-meta/v1',    // 预留，如需 wrapWithMK_JSON 格式
```

### 7.2 Conversation Context (`shared/conversation/context.js`)

- 不需修改，直接复用 `deriveConversationContext`
- 群组的 conversation_id 与 1-to-1 走相同衍生路径

### 7.3 DR Session (`features/dr-session.js`)

- KDM 透过既有的 pairwise DR session 传输
- 不需修改 DR 协议本身
- 新增 `msg_type: 'biz-conv-kdm'` 到语义分类器

### 7.4 Semantic 分类 (`features/semantic.js`)

新增 message kinds：

```javascript
// USER_MESSAGE 扩展
'biz-conv-text',      // 商业对话文字讯息
'biz-conv-media',     // 商业对话媒体讯息

// CONTROL_STATE 扩展
'biz-conv-kdm',           // Key Distribution Message
'biz-conv-tombstone',     // Tombstone 事件
'biz-conv-friend-request', // 群内好友请求
```
