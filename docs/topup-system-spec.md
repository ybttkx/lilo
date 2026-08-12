# Topup System API 规格（订阅延展凭证）

目标：前端扫描储值系统签发的延展凭证（QR/NFC），每次扫码都向 Portal 验证与消耗，确保「一次性 / 可追踪 / 不可重放」。不记录 UID，仅使用 `digest`（64 hex）。

## 签章与凭证格式

- 演算法：Ed25519
- 公钥管理：依 `key_id` 由 Portal 取得对应公钥；储值系统固定使用 `key_id = "v1"`（如需轮转，新增 `v2`、`v3`…）。
- 凭证 payload：
  ```json
  {
    "token_id": "uuid-string",          // 凭证唯一 ID（必须唯一）
    "digest": "HEX64",                  // 帐号 digest
    "issued_at": 1719999999,            // UNIX 秒
    "extend_days": 30,                  // 要增加的天数（整数），延展方式为 max(expires_at, now) + extend_days*86400
    "nonce": "random-string",           // 任意随机字串，加强唯一性
    "key_id": "v1"                      // 公钥版本
  }
  ```
- 签章内容：`"${token_id}.${digest}.${issued_at}.${extend_days}.${nonce}"` 以 UTF-8 串接后用 Ed25519 签章，输出 base64，放在 `signature_b64`。

## API 鉴权

- 呼叫 Portal API 时，以 `X-Portal-HMAC` 验证：`HMAC-SHA256(PORTAL_HMAC_SECRET, path + "\n" + body)`；`Content-Type: application/json`。
- Portal 需验证 HMAC，时戳不需额外栏位（已有 `valid_until` 控制）。

## API 介面

### 1) POST `/api/v1/subscription/redeem`

- Body：
  ```json
  {
    "payload": { ...payload 上述栏位 ... },
    "signature_b64": "base64",
    "dryRun": false
  }
  ```
- 流程：
  1. 验 HMAC。
  2. 验签 `signature_b64`（依 `key_id` 取公钥），比对 payload.digest 与 token_id 格式。
  3. 查 tokens 表：若 `token_id` 状态为 `used/invalid` → 回复对应错误。
  4. `dryRun=true`：仅回验证结果，不写入、不中断重放防护（token 仍维持原状态）。
  5. `dryRun=false`：原子操作：
     - 计算 `base = max(current_expires_at, now)`；`new_expires_at = base + extend_days*86400`；更新/建立 `subscriptions.expires_at = new_expires_at`。
     - tokens 标记 `status=used`、`used_at=now`、`used_by_digest=payload.digest`，并写入 `extend_logs`（记录 extend_days 与 new_expires_at）。
- 回应：
  ```json
  {
    "status": "ok | used | invalid",
    "expires_at": 1722595599,   // 更新后到期时间
    "added_days": 30,           // 此次实际增加的天数（同 extend_days）
    "used_at": 1720000000,      // 若为 used
    "token_id": "uuid-string",
    "message": "描述（可选）"
  }
  ```
- 错误码要求：400 BadRequest（格式/签章错误）、401 Unauthorized（HMAC 验证失败）、409 Conflict（token 已用）、410 Gone（token 无效或被撤销）、429 Too Many Requests（风控）。

### 2) GET `/api/v1/subscription/status?digest=HEX64&limit=50`

- 回应：
  ```json
  {
    "digest": "HEX64",
    "expires_at": 1722595599,
    "logs": [
      {
        "token_id": "uuid-string",
        "extend_days": 30,
        "expires_at_after": 1722595599,
        "used_at": 1720000000,
        "status": "used | expired | invalid",
        "issued_at": 1719999999,
        "valid_until": 1720003599,
        "key_id": "v1"
      }
    ]
  }
  ```
- `limit` 预设 50，最大 200，按 `used_at DESC`。

### 3) POST `/api/v1/subscription/validate`（可选）

- 与 `redeem` 相同 Body，但强制 `dryRun=true`，回传同样的结果，只做验签与状态检查，不消耗 token。

## Portal 侧资料表（要求）

- `subscriptions(digest PK, expires_at INTEGER, updated_at INTEGER, created_at INTEGER)`
- `tokens(token_id PK, digest, issued_at, extend_days, nonce, key_id, signature_b64, status TEXT, used_at, used_by_digest, created_at)`
- `extend_logs(id PK AUTOINC, token_id FK, digest, extend_days, expires_at_after, used_at, created_at)`
- `status` 仅允许：`issued, used, invalid`
- token_id UNIQUE，`used_at`/`used_by_digest` 填写于 redeem。

## 前端 / Node 串接要点

- 扫码后呼叫 `/subscription/redeem`（或先 `/validate` 再 `/redeem`），以 Portal 回应为准，不依赖本地状态。
- 若回 `used/expired/invalid`，提示并不要更新本地 expires_at。
- 历史列表用 `/subscription/status`。

## 安全防护

- 必须验签；token_id 必须唯一；凭证生成后若需撤销请改写 `status=invalid` 并阻挡使用。
- 所有写入操作在 Portal 端原子完成，前端不得自行写状态。
- HMAC 秘密仅存于我们的后端，不外泄到前端。  
