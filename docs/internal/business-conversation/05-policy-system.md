# 商业对话 — Policy 系统规格

> 版本：v1.0-draft | 日期：2026-03-16

---

## 一、设计原则

1. **Policy 全加密**：伺服器仅存放 encrypted blob，无法解读 Policy 内容
2. **群主唯一控制**：仅 owner 可设定/修改 Policy
3. **客户端执行**：Policy 规则由客户端解密后本地执行
4. **建群即设**：建群时必须设定初始 Policy
5. **版本化**：Policy 结构有版本号，支持未来扩展

---

## 二、Policy 结构

### 2.1 明文结构（客户端）

```javascript
const policySchema = {
  // 版本号（必填）
  v: 1,

  // === 成员管理 ===

  // 一般成员是否可邀请他人加入
  // true: 任何 active 成员都可以邀请
  // false: 仅 owner 可以邀请
  allow_member_invite: false,

  // === 好友功能 ===

  // 成员间是否可互加好友
  // true: 成员可透过群组通道发起好友请求
  // false: 禁止群内互加好友
  allow_member_friendship: true,

  // === 对话限制 ===

  // 最大成员数（含 owner）
  max_members: 50,

  // === 预留栏位（v2+） ===
  // allow_media: true,           // 是否允许传媒体
  // allow_file: true,            // 是否允许传档案
  // message_ttl: null,           // 讯息自动销毁时间（秒），null = 不自动销毁
  // mute_all_members: false,     // 全体静音（仅 owner 可发言）
};
```

### 2.2 预设 Policy

```javascript
const DEFAULT_POLICY = {
  v: 1,
  allow_member_invite: false,
  allow_member_friendship: true,
  max_members: 50
};
```

### 2.3 加密存放

```javascript
async function encryptPolicy(groupMetaKey, policy) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(policy));
  const aad = new TextEncoder().encode('sentry/biz-conv/policy/v1');
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    groupMetaKey,
    plaintext
  );
  return {
    v: 1,
    iv_b64: bytesToB64Url(iv),
    ct_b64: bytesToB64Url(new Uint8Array(ciphertext))
  };
}

async function decryptPolicy(groupMetaKey, encryptedBlob) {
  const iv = b64UrlToBytes(encryptedBlob.iv_b64);
  const ct = b64UrlToBytes(encryptedBlob.ct_b64);
  const aad = new TextEncoder().encode('sentry/biz-conv/policy/v1');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    groupMetaKey,
    ct
  );
  return JSON.parse(new TextDecoder().decode(plain));
}
```

---

## 三、Policy 执行矩阵

### 3.1 操作权限对照表

| 操作 | owner | member (allow_member_invite=true) | member (allow_member_invite=false) |
|------|-------|----------------------------------|-----------------------------------|
| 修改 Policy | Y | N | N |
| 修改 Meta（名称等） | Y | N | N |
| 邀请成员 | Y | Y | N |
| 踢除成员 | Y | N | N |
| 转移群主 | Y | N | N |
| 解散群组 | Y | N | N |
| 离开群组 | N（必须先转移） | Y | Y |
| 发送讯息 | Y | Y | Y |
| 发起群内好友请求 | (依 policy) | (依 policy) | (依 policy) |

### 3.2 好友请求 Policy 执行

```javascript
function canSendFriendRequest(policy, senderRole) {
  if (!policy) return false;
  return policy.allow_member_friendship === true;
}
```

### 3.3 邀请 Policy 执行

```javascript
function canInviteMember(policy, inviterIsOwner) {
  if (inviterIsOwner) return true;
  return policy.allow_member_invite === true;
}
```

---

## 四、Policy 变更流程

### 4.1 群主修改 Policy

```
群主 (Alice)                                Server                    其他成员
────────────                                ──────                    ────────
  │ 解密当前 Policy                          │                          │
  │ 修改 Policy 栏位                         │                          │
  │ 加密新 Policy                            │                          │
  │                                          │                          │
  │── PUT /biz-conv/:id/policy ────────────▶│                          │
  │   { encrypted_policy_blob }              │── 更新 DB                │
  │                                          │── 建立 tombstone         │
  │◀── { ok: true } ───────────────────────│                          │
  │                                          │── WS: policy-updated ──▶│
  │                                          │                          │ GET /biz-conv/:id
  │                                          │                          │ 解密新 Policy
  │                                          │                          │ 更新本地 Policy
  │── 群组 tombstone: Policy 已更新 ────────▶│── WS 广播 ─────────────▶│
```

### 4.2 Tombstone 结构

```javascript
// Policy 变更 tombstone 的加密 payload
const policyChangeTombstone = {
  v: 1,
  type: 'policy_changed',
  actor: 'Alice',
  changes: [
    { field: 'allow_member_invite', from: false, to: true },
    { field: 'max_members', from: 50, to: 100 }
  ],
  message: 'Alice 已更新群组设定',
  ts: Date.now()
};
```

---

## 五、Policy 验证策略

### 5.1 伺服器端（最小验证）

伺服器 **不解密** Policy，仅做以下检查：
- 操作者是否为 owner（修改 Policy 时）
- encrypted_policy_blob 是否为有效 JSON string
- blob 大小限制（例如 < 4KB）

```javascript
// Worker 中的验证
function validatePolicyBlob(blob) {
  if (typeof blob !== 'string') return false;
  try {
    const parsed = JSON.parse(blob);
    if (!parsed.v || !parsed.iv_b64 || !parsed.ct_b64) return false;
    // 大小限制
    if (blob.length > 4096) return false;
    return true;
  } catch {
    return false;
  }
}
```

### 5.2 客户端（完整验证）

客户端解密 Policy 后做完整校验：

```javascript
function validatePolicy(policy) {
  if (!policy || typeof policy !== 'object') return false;
  if (policy.v !== 1) return false;
  if (typeof policy.allow_member_invite !== 'boolean') return false;
  if (typeof policy.allow_member_friendship !== 'boolean') return false;
  if (typeof policy.max_members !== 'number' || policy.max_members < 2 || policy.max_members > 500) return false;
  return true;
}
```

---

## 六、Policy 版本迁移

### 6.1 向前相容

```javascript
function migratePolicy(policy) {
  if (!policy || !policy.v) return DEFAULT_POLICY;

  // v1 是当前版本，不需迁移
  if (policy.v === 1) return policy;

  // 未来 v2 → v1 的降级（如果需要）
  // if (policy.v === 2) { ... }

  // 不认识的版本，使用预设
  return DEFAULT_POLICY;
}
```

### 6.2 升级路径

- v1 → v2：群主更新 Policy 时，客户端自动填入新栏位的预设值
- 旧版客户端看到 v2 Policy 时，忽略不认识的栏位

---

## 七、安全考量

### 7.1 恶意客户端绕过

由于 Policy 在客户端执行，恶意修改的客户端可以：
- 在 `allow_member_invite = false` 时仍尝试呼叫 invite API
- 在 `allow_member_friendship = false` 时仍发送好友请求

**缓解措施:**
- **邀请权限**：伺服器端可选择性地实作 owner-only invite（当 owner 设定 `allow_member_invite = false` 时，在 invite API 中额外检查 owner）
  - 但这需要伺服器能「知道」policy 内容，违反零信任原则
  - **决策**：接受此限制，由客户端诚实执行。群主可以踢除违规成员。

### 7.2 Policy Hash Commitment（未来改进）

```
方案：群主在更新 Policy 时，同时上传 Policy hash（明文 SHA-256）
伺服器可用此 hash 做 commitment 验证，但不知道 Policy 内容

owner_account_digest + policy_hash → 伺服器记录
其他成员解密 Policy 后，本地验证 hash 一致

优点：可侦测 Policy 被窜改
缺点：增加复杂度，且 hash 仍可能泄漏 Policy 资讯（已知 Policy 空间有限）
```

**暂不实作**，留作未来 v2 改进。
