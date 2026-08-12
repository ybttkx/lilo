-- 0024: 用户名 + 密码账号体系
-- 在原有 NFC 卡片账号体系之上新增一条不依赖 NFC 的账号注册/登录路径。
-- 设计要点：
--   * accounts.account_digest 仍然是主键，新账号由服务器随机生成（不再要求
--     由 NFC UID 派生），保持与现有 OPAQUE / prekeys / 消息表的外键关系不变。
--   * accounts.uid_digest 是 NOT NULL UNIQUE，用户名账号没有真实 UID，用
--     account_digest 本身占位（因为 account_digest 已保证唯一，占位不会撞唯一索引）。
--   * usernames 表把"用户名 -> account_digest"独立出来，避免大小写/唯一性
--     校验逻辑污染 accounts 表本身。
--   * recovery_key_hash 存恢复密钥的 SHA-256（服务器只存哈希，明文恢复密钥
--     只在注册时展示给用户一次，之后不可逆恢复）。

CREATE TABLE IF NOT EXISTS usernames (
  username_lower TEXT PRIMARY KEY,
  username_display TEXT NOT NULL,
  account_digest TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  FOREIGN KEY (account_digest) REFERENCES accounts(account_digest) ON DELETE CASCADE
);

ALTER TABLE accounts ADD COLUMN recovery_key_hash TEXT;
ALTER TABLE accounts ADD COLUMN auth_kind TEXT NOT NULL DEFAULT 'ntag424';

-- ============================================================
-- WebAuthn / Passkey 凭据
-- ============================================================
-- wrapped_kek_b64：该 Passkey 对应的本地设备密钥加密后的密码 KEK。
-- Passkey 断言本身只证明"是这台设备"，不能直接解密消息；配合本地
-- non-extractable 设备密钥（存浏览器 IndexedDB，见前端 passkey-device-key.js）
-- 才能还原出 KEK，再走 mk/fetch 解锁消息主密钥。服务器全程只存密文。
CREATE TABLE IF NOT EXISTS webauthn_credentials (
  credential_id TEXT PRIMARY KEY,
  account_digest TEXT NOT NULL,
  public_key_cose_b64 TEXT NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  device_label TEXT,
  wrapped_kek_b64 TEXT,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  last_used_at INTEGER,
  FOREIGN KEY (account_digest) REFERENCES accounts(account_digest) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_account ON webauthn_credentials(account_digest);
