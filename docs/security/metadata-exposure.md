# Metadata Exposure Analysis

> 基于 repo 程式码扫描。分析伺服器、储存、网路观察者各自可见的 metadata。

## 1. 伺服器可见 Metadata

### 1.1 通讯 Metadata

| Metadata | 可见位置 | 影响 |
|----------|----------|------|
| 发送者 `account_digest` | `messages_secure.sender_digest` | 伺服器知道谁发送了讯息 |
| 接收者 `account_digest` | `conversation_acl` 表 | 伺服器知道对话参与者 |
| `conversation_id` | `messages_secure.conversation_id` | 伺服器知道讯息属于哪个对话 |
| 讯息 `counter` | `messages_secure.counter` | 伺服器知道讯息序号 |
| 讯息 `timestamp` | `messages_secure.ts` | 伺服器知道精确发送时间 |
| 讯息 `sender_device_id` | `messages_secure.sender_device_id` | 伺服器知道发送装置 |
| ~~接收者 `device_id`~~ | ~~`messages_secure.receiver_device_id`~~ | ✅ **已缓解（Zero-Meta Phase 0-B）**：`receiver_device_id` 一律写 `NULL`，单装置架构下 `account_digest` 已足够路由 |
| 讯息大小 | `envelope` 栏位大小 | 伺服器可推测讯息长度 |
| DR header | `header_counter`, `ek_pub` 在 envelope 中 | ⚠️ 待确认：header 是否在密文外 |

### 1.2 联络人 / 社交图谱

| Metadata | 可见位置 | 影响 |
|----------|----------|------|
| 对话参与者 | `conversation_acl` | 伺服器知道谁与谁建立了对话 |
| ~~群组角色~~ | ~~`conversation_acl.role`~~ | ✅ **已缓解（Zero-Meta Phase 0-B）**：`role` 栏位不再写入明文（一律 `NULL`），对话角色语意由客户端在加密资料中管理。伺服器无法区分 owner / member / ephemeral |
| ~~推播装置指纹~~ | ~~`push_subscriptions.user_agent`~~ | ✅ **已缓解（Zero-Meta Phase 0-C）**：不再储存完整 User-Agent 字串，改为客户端预先解析的简短装置标签（如 "Mac Chrome"），移除浏览器版本、OS 版本等指纹资讯 |
| 邀请关系 | `invite_dropbox` 表 | 伺服器知道谁邀请了谁 |
| 邀请状态 | `invite_dropbox.status` | 伺服器知道邀请是否被接受 |
| 帐号建立时间 | `accounts.created_at` | 伺服器知道帐号年龄 |
| ~~联络人关系~~ | ~~`contacts.peer_digest`~~ | ✅ **已缓解（Zero-Meta Phase 0-A）**：`contacts` 表改用 HMAC 衍生的不可逆 `slot_id` 取代 `peer_digest`。`peer_digest` 和 `is_blocked` 移入加密 blob 内。伺服器无法从 `slot_id` 反推 `peer_digest`，无法建立联络人社交图谱。旧资料于登入时自动迁移。（`0017_contacts_zero_meta.sql`、`contacts.js`） |
| ~~联络人更新时间~~ | ~~`contacts.updated_at`~~ | ✅ **已缓解（Zero-Meta Phase 0-B）**：`updated_at` 截断至每日精度（`/ 86400 * 86400`），伺服器无法推知精确的联络人操作时间 |

### 1.3 媒体 Metadata

| Metadata | 可见位置 | 影响 |
|----------|----------|------|
| 档案大小 | R2 object size | 伺服器知道媒体大致大小 |
| Chunk 数量 | R2 objects per upload | 伺服器知道档案被分成几个 chunks |
| 上传/下载时间 | R2 access logs | 伺服器知道媒体存取时间 |
| 媒体类型 (`content_type`) | `sign-put-chunked` API request | 伺服器在上传签名请求中可见 content_type |
| 档案大小（精确） | `sign-put-chunked` API request `total_size` | 伺服器在上传签名请求中可见精确大小 |
| 档案名称 | 在加密 manifest 中（伺服器不可见） | ✓ 已保护 |
| 上传方向 | `sign-put-chunked` API request `direction` | 伺服器知道是发送还是接收 |

### 1.4 通话 Metadata

| Metadata | 可见位置 | 影响 |
|----------|----------|------|
| 通话发起/接收 | WebSocket signaling | 伺服器知道谁打给谁 |
| 通话时长 | signaling timestamps | 可推算通话持续时间 |
| 通话类型 | `call-invite` payload | 伺服器知道是语音或视讯 |
| ICE candidates | signaling relay | 伺服器可见 IP 位址 |
| TURN usage | TURN credentials | 伺服器知道是否使用 relay |

### 1.5 临时对话 Metadata

| Metadata | 可见位置 | 影响 |
|----------|----------|------|
| Owner identity | `ephemeral_sessions.owner_digest` | 伺服器知道 Owner |
| Guest identity | `ephemeral_sessions.guest_digest` | 伺服器知道 Guest（临时 ID） |
| Session 时长 | `created_at`, `expires_at` | 伺服器知道对话持续时间 |
| 延长次数 | `extended_count` | 伺服器知道是否延长 |
| 连结是否被使用 | `consumed_at` | 伺服器知道连结何时被开启 |

### 1.6 Message Key Vault Metadata

| Metadata | 可见位置 | 影响 |
|----------|----------|------|
| `conversationId` | `wrap_context` (明文) | 伺服器知道对话 ID |
| `messageId` | `wrap_context` (明文) | 伺服器知道讯息 ID |
| `senderDeviceId` | `wrap_context` (明文) | 伺服器知道发送装置 |
| `targetDeviceId` | `wrap_context` (明文) | 伺服器知道接收装置 |
| `direction` | `wrap_context` (明文) | 伺服器知道讯息方向 |
| `msgType` | `wrap_context` (明文) | 伺服器知道讯息类型（text/media） |
| `headerCounter` | `wrap_context` (明文) | 伺服器知道 DR counter |
| `createdAt` | `wrap_context` (明文) | 伺服器知道时间戳 |

- 来源：`features/message-key-vault.js:194`
- 注意：`wrap_context` 以明文传送至伺服器用于索引/查询，`wrapped_mk` 本身为密文

## 2. 储存层可推知的资讯

### D1 Database

- **通讯频率**：`messages_secure` 表中的时间戳分布
- **通讯量**：每个 conversation 的讯息数量
- **活跃度**：帐号最后活动时间
- **社交图谱**：`conversation_acl` 表的完整关系网（但 `role` 已不再写入明文）
- **群组结构**：群组大小（角色已隐藏，Phase 0-B）

### R2 Object Storage

- **媒体使用量**：每个帐号的储存空间使用
- **媒体类型推测**：基于 chunk 数量和大小（影片通常更大、更多 chunks）
- **存取模式**：下载频率可推测讯息重要性

### KV Store

- **Session 活跃度**：token 建立/刷新频率
- **登入频率**：session 建立时间戳

## 3. 网路观察者可见资讯

假设 TLS 正确实作，外部网路观察者可见：

| 资讯 | 可否观察 | 说明 |
|------|----------|------|
| 连线目标 | ✓ | 所有流量指向 Cloudflare CDN（不直接暴露后端） |
| 连线时间 | ✓ | 可推测使用者何时在线 |
| 流量模式 | ✓ | 可区分讯息（小封包）vs 媒体（大封包）vs 通话（持续流量） |
| WebSocket 心跳 | ✓ | 可推测使用者是否在线 |
| WebRTC 流量 | ✓ | P2P 通话时可能暴露双方 IP |
| TURN 流量 | ✓ | 经由 Cloudflare TURN relay |
| 讯息内容 | ✗ | TLS 加密 |
| API payload | ✗ | TLS 加密 |

### WebRTC 特殊考量

- **P2P 连线**：ICE 候选可能包含使用者真实 IP
- **TURN relay**：若使用 TURN，对方只看到 TURN server IP
- **signaling**：经由 WebSocket relay，但 ICE candidates 可能包含 `host` 类型候选（local IP）
- **⚠️ 待确认**：是否仅使用 relay candidates 以避免 IP 泄漏

## 4. 现有缓解措施

| 风险 | 缓解 | 状态 |
|------|------|------|
| IP 暴露 | Cloudflare CDN 代理所有 HTTP/WS 流量 | ✓ 已实作 |
| 讯息大小泄漏 | ⚠️ 无 padding 机制 | ✗ 未实作 |
| 时间模式 | ⚠️ 无 timing obfuscation | ✗ 未实作 |
| Cover traffic | ⚠️ 无噪音流量 | ✗ 未实作 |
| 社交图谱 | ⚠️ ACL 表为明文 | 部分缓解：`contacts` 表已隐藏 `peer_digest`（Phase 0-A）；`role` 已隐藏（Phase 0-B）；`conversation_acl` 仍暴露参与者 |
| 通话 IP | TURN relay 选项 | 部分实作 |

## 5. 尚未解决的风险

1. **社交图谱部分暴露**：`conversation_acl` 表仍记录对话参与者（`account_digest`）。`contacts` 表已透过 Phase 0-A 隐藏 `peer_digest`；Phase 0-B 隐藏 `role` 和 `receiver_device_id`。但 `conversation_acl` 的 `account_digest` 仍为明文
2. **通讯模式分析**：讯息 timestamp 和 counter 允许伺服器分析通讯频率、活跃时段
3. **媒体使用推测**：R2 中的 chunk 数量和大小可推测是否传送了图片/影片/大档案
4. **WebRTC IP 泄漏**：P2P 通话可能暴露使用者真实 IP（若未强制使用 TURN relay）
5. **讯息大小泄漏**：无 padding，密文大小直接反映明文大小
6. **即时线上状态**：WebSocket 连线存活即表示使用者在线
7. **群组成员资格**：伺服器完全可见
