# 商业对话 — 资料库 Schema 规格

> 版本：v1.0-draft | 日期：2026-03-16

---

## 一、Migration 策略

### 1.1 新增 Migration 档案

档名：`data-worker/migrations/0013_add_business_conversations.sql`

此 migration 会：
1. DROP 旧的 groups、group_members、group_invites 表
2. CREATE 新的 business_conversations、business_conversation_members、business_conversation_tombstones 表

### 1.2 旧表移除

```sql
-- 移除旧群组表（功能从未上线，无资料需要迁移）
DROP TABLE IF EXISTS group_invites;
DROP TABLE IF EXISTS group_members;
DROP TABLE IF EXISTS groups;
```

---

## 二、新表定义

### 2.1 business_conversations

主表，储存商业对话的核心资讯。

```sql
CREATE TABLE IF NOT EXISTS business_conversations (
  -- conversation_id: 由 group_seed 透过 HKDF + SHA-256 衍生
  -- 伺服器无法反推 group_seed
  conversation_id TEXT PRIMARY KEY,

  -- 群主身份：唯一可执行管理操作的 account
  -- 可透过 /transfer API 转移
  owner_account_digest TEXT NOT NULL,

  -- 加密的群组 metadata（名称、描述、avatar 等）
  -- 用 group_meta_key 加密，伺服器无法解读
  -- 格式: { v: 1, iv_b64: "...", ct_b64: "..." }
  encrypted_meta_blob TEXT,

  -- 加密的 Policy（成员邀请权限、好友权限等）
  -- 用 group_meta_key 加密，伺服器无法解读
  -- 格式: { v: 1, iv_b64: "...", ct_b64: "..." }
  encrypted_policy_blob TEXT,

  -- 当前密钥 epoch（单调递增，每次 key rotation +1）
  -- 伺服器仅知道数字，不知道对应的 key
  key_epoch INTEGER NOT NULL DEFAULT 0,

  -- 状态
  -- active: 正常运作
  -- dissolved: 已解散（等待清理或已清理）
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active', 'dissolved')),

  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

-- 查询某帐号拥有的所有商业对话
CREATE INDEX IF NOT EXISTS idx_biz_conv_owner
  ON business_conversations(owner_account_digest);

-- 按状态过滤
CREATE INDEX IF NOT EXISTS idx_biz_conv_status
  ON business_conversations(status);
```

### 2.2 business_conversation_members

成员表，追踪每个商业对话的参与者。

```sql
CREATE TABLE IF NOT EXISTS business_conversation_members (
  conversation_id TEXT NOT NULL,
  account_digest TEXT NOT NULL,

  -- 加密的角色资讯
  -- 用 group_meta_key 加密，伺服器不知道成员的业务角色
  -- 明文结构: { role: "owner"|"admin"|"member", nickname: "...", ... }
  encrypted_role_blob TEXT,

  -- 成员状态（伺服器可见，用于 ACL 路由决策）
  -- active: 正常成员
  -- left: 自行离开
  -- removed: 被群主踢除
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active', 'left', 'removed')),

  -- 该成员已确认的最新 key epoch
  -- 若 < business_conversations.key_epoch，表示需要补发 KDM
  confirmed_epoch INTEGER NOT NULL DEFAULT 0,

  -- 邀请者（可选）
  inviter_account_digest TEXT,

  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),

  PRIMARY KEY (conversation_id, account_digest),

  FOREIGN KEY (conversation_id)
    REFERENCES business_conversations(conversation_id) ON DELETE CASCADE,
  FOREIGN KEY (account_digest)
    REFERENCES accounts(account_digest) ON DELETE CASCADE
);

-- 查询某帐号参与的所有商业对话
CREATE INDEX IF NOT EXISTS idx_biz_conv_members_account
  ON business_conversation_members(account_digest);

-- 按状态过滤成员（ACL 查询用）
CREATE INDEX IF NOT EXISTS idx_biz_conv_members_status
  ON business_conversation_members(conversation_id, status);

-- 查询需要补发 KDM 的成员
CREATE INDEX IF NOT EXISTS idx_biz_conv_members_epoch
  ON business_conversation_members(conversation_id, confirmed_epoch);
```

### 2.3 business_conversation_tombstones

Tombstone 表，记录群组内的重要事件（不可删除，直到群组解散时硬删除）。

```sql
CREATE TABLE IF NOT EXISTS business_conversation_tombstones (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,

  -- Tombstone 类型（伺服器可见，用于查询/筛选）
  -- 不泄漏具体内容（内容在加密 blob 中）
  tombstone_type TEXT NOT NULL
    CHECK(tombstone_type IN (
      'member_joined',
      'member_left',
      'member_removed',
      'ownership_transferred',
      'policy_changed',
      'friend_added',
      'conversation_dissolved'
    )),

  -- 加密的事件描述
  -- 用 group_meta_key 加密，内含人类可读文字
  -- 明文结构: { v, type, actor, target, message, ts }
  encrypted_payload_blob TEXT NOT NULL,

  -- 操作者 account_digest（用于关联查询）
  actor_account_digest TEXT,

  -- 事件发生时的 key epoch（用于选择解密 key）
  key_epoch INTEGER NOT NULL DEFAULT 0,

  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),

  FOREIGN KEY (conversation_id)
    REFERENCES business_conversations(conversation_id) ON DELETE CASCADE
);

-- 按时间顺序查询某对话的 tombstone
CREATE INDEX IF NOT EXISTS idx_biz_conv_tombstones_conv
  ON business_conversation_tombstones(conversation_id, created_at DESC);

-- 按类型查询
CREATE INDEX IF NOT EXISTS idx_biz_conv_tombstones_type
  ON business_conversation_tombstones(conversation_id, tombstone_type);
```

---

## 三、conversation_acl 复用

现有 `conversation_acl` 表不需修改，商业对话的成员会被加入此表：

```sql
-- 既有结构（不修改）
-- conversation_acl (conversation_id, account_digest, device_id, role, created_at, updated_at)
--   PRIMARY KEY (conversation_id, account_digest, device_id)

-- 商业对话加入成员时：
INSERT INTO conversation_acl (conversation_id, account_digest, device_id, role)
VALUES (?1, ?2, ?3, 'member');

-- 商业对话移除成员时：
DELETE FROM conversation_acl
WHERE conversation_id = ?1 AND account_digest = ?2;
```

---

## 四、messages_secure 复用

现有 `messages_secure` 表可直接用于商业对话讯息：

```sql
-- 既有结构（不修改）
-- 商业对话讯息的 conversation_id 就是 business_conversations.conversation_id
-- sender_account_digest / sender_device_id 用于识别发送者
-- header_json 中会包含 epoch 和 sender key counter
-- ciphertext_b64 为 Sender Key 加密的密文
```

差异：
- 1-to-1 讯息：`header_json` 中有 DR header（ek_pub, pn, n）
- 商业对话讯息：`header_json` 中有 Sender Key header（epoch, counter）

可以透过 `header_json` 中是否有 `epoch` 栏位来区分。

---

## 五、完整 Migration SQL

```sql
-- Migration: 0013_add_business_conversations.sql
-- 移除旧群组表，建立商业对话表

-- Step 1: 移除旧表（cascade 顺序）
DROP TABLE IF EXISTS group_invites;
DROP TABLE IF EXISTS group_members;
DROP TABLE IF EXISTS groups;

-- Step 2: 建立商业对话主表
CREATE TABLE IF NOT EXISTS business_conversations (
  conversation_id TEXT PRIMARY KEY,
  owner_account_digest TEXT NOT NULL,
  encrypted_meta_blob TEXT,
  encrypted_policy_blob TEXT,
  key_epoch INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active', 'dissolved')),
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE INDEX IF NOT EXISTS idx_biz_conv_owner
  ON business_conversations(owner_account_digest);
CREATE INDEX IF NOT EXISTS idx_biz_conv_status
  ON business_conversations(status);

-- Step 3: 建立成员表
CREATE TABLE IF NOT EXISTS business_conversation_members (
  conversation_id TEXT NOT NULL,
  account_digest TEXT NOT NULL,
  encrypted_role_blob TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active', 'left', 'removed')),
  confirmed_epoch INTEGER NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS idx_biz_conv_members_epoch
  ON business_conversation_members(conversation_id, confirmed_epoch);

-- Step 4: 建立 Tombstone 表
CREATE TABLE IF NOT EXISTS business_conversation_tombstones (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  tombstone_type TEXT NOT NULL
    CHECK(tombstone_type IN (
      'member_joined',
      'member_left',
      'member_removed',
      'ownership_transferred',
      'policy_changed',
      'friend_added',
      'conversation_dissolved'
    )),
  encrypted_payload_blob TEXT NOT NULL,
  actor_account_digest TEXT,
  key_epoch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  FOREIGN KEY (conversation_id)
    REFERENCES business_conversations(conversation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_biz_conv_tombstones_conv
  ON business_conversation_tombstones(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_biz_conv_tombstones_type
  ON business_conversation_tombstones(conversation_id, tombstone_type);

-- Step 5: updated_at trigger for business_conversations
CREATE TRIGGER IF NOT EXISTS trg_biz_conv_updated
  AFTER UPDATE ON business_conversations
  FOR EACH ROW
  BEGIN
    UPDATE business_conversations
       SET updated_at = strftime('%s','now')
     WHERE conversation_id = OLD.conversation_id;
  END;

-- Step 6: updated_at trigger for business_conversation_members
CREATE TRIGGER IF NOT EXISTS trg_biz_conv_members_updated
  AFTER UPDATE ON business_conversation_members
  FOR EACH ROW
  BEGIN
    UPDATE business_conversation_members
       SET updated_at = strftime('%s','now')
     WHERE conversation_id = OLD.conversation_id
       AND account_digest = OLD.account_digest;
  END;
```

---

## 六、资料分类（安全等级）

| 栏位 | 安全等级 | 说明 |
|------|---------|------|
| conversation_id | C1 (Internal) | SHA-256 hash，无法反推 |
| owner_account_digest | C1 (Internal) | 帐号 hash，已是不可逆 |
| encrypted_meta_blob | C2 (Confidential) | 加密 blob，需 group_meta_key |
| encrypted_policy_blob | C2 (Confidential) | 加密 blob，需 group_meta_key |
| key_epoch | C0 (Public) | 仅为递增数字 |
| status | C0 (Public) | 仅 active/dissolved |
| encrypted_role_blob | C2 (Confidential) | 加密 blob，需 group_meta_key |
| member status | C1 (Internal) | active/left/removed |
| encrypted_payload_blob | C2 (Confidential) | 加密 tombstone 内容 |
| tombstone_type | C1 (Internal) | 事件类型（无具体内容） |
