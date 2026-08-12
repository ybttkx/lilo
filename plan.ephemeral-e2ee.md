# Ephemeral E2EE 修复计划 ✔ COMPLETED (2026-03-24)

## 问题摘要

Ephemeral 对话目前为**完全明文通道**，与正常对话的 E2EE 标准不一致：
- 讯息以 plaintext JSON 透过 WebSocket 传送/中继
- `prekey_bundle_json` 栏位存在但从未使用（永远传 `{}`）
- 通话信令（SDP/ICE）以明文传送
- 伺服器可读取所有 ephemeral 讯息内容

## 修复目标

让 ephemeral 对话的**讯息**走 E2EE，达到与正常对话相同的安全等级：
- X3DH 金钥交换建立共享密钥
- Double Ratchet 加密所有文字讯息
- 伺服器仅中继密文，无法读取明文

> **范围限定**：通话信令（SDP/ICE）加密不在本次范围。
> 正常对话的通话信令目前也是明文走 WS（`calls/signaling.js`），
> 后续统一升级正常对话与 ephemeral 的通话信令加密。

## 复用策略分析

### 可直接复用的模组（`shared/crypto/` 层）

正常对话的加密分两层：
1. **底层 crypto 原语**（`shared/crypto/`）— 纯函式，无副作用，可直接复用
2. **上层 session 管理**（`app/features/dr-session.js`）— 深度耦合 store、IndexedDB、contacts、outbox、vault

Ephemeral **直接复用底层**，不经过上层：

| 模组 | 路径 | 复用方式 |
|------|------|---------|
| `generateInitialBundle` | `shared/crypto/prekeys.js` | **直接 import** — 产生临时 X3DH 金钥对 |
| `x3dhInitiate` | `shared/crypto/dr.js` | **直接 import** — Guest 侧建立 DR state |
| `x3dhRespond` | `shared/crypto/dr.js` | **直接 import** — Owner 侧建立 DR state |
| `drEncryptText` | `shared/crypto/dr.js` | **直接 import** — 加密讯息 |
| `drDecryptText` | `shared/crypto/dr.js` | **直接 import** — 解密讯息 |
| `loadNacl` | `shared/crypto/nacl.js` | **直接 import** — 确保 crypto 初始化 |

### 不复用的模组（上层耦合太深）

| 模组 | 原因 |
|------|------|
| `dr-session.js` `sendDrPlaintext` | 依赖 `getAccountDigest`、`conversationContextForPeer`、`drState()`、`persistDrSnapshot`、outbox queue、atomic send、vault — 全部是注册用户基础设施 |
| `messages-flow-legacy.js` | Facade 依赖 legacy pipeline、timeline store、message DB |
| `api/messages.js` `createSecureMessage` | 将密文存入 `messages_secure`（ephemeral 不持久化） |
| `MessageKeyVault` | 依赖 MK + IndexedDB（ephemeral 不需要 vault） |

### 复用等级结论

> **Ephemeral 复用与正常对话完全相同的加密演算法和协定实作**（X3DH + Double Ratchet + AES-256-GCM），
> 差异仅在 session 管理层（记忆体 vs IndexedDB）和传输层（WS 直送 vs outbox → API → 持久化）。
>
> 加密品质 100% 等同正常对话。

## 设计原则

1. **复用 `shared/crypto/` 全部加密原语**：与正常对话使用完全相同的 X3DH + DR 程式码
2. **不修改 DB schema**（AGENTS.md 禁止）
3. **不修改加密演算法**（AGENTS.md 禁止）
4. **DR state 仅存于记忆体**：Owner 侧在 controller Map、Guest 侧在模组变数
5. **严格遵守 SECURITY POLICY**：无 fallback、无 retry、失败即 fail

## 修改范围

### Step 1: Owner 端 — 建立连结时附带 Prekey Bundle

**档案**: `web/src/app/ui/mobile/controllers/ephemeral-controller.js`

修改 `_showCreateModal()`:
```javascript
import { generateInitialBundle } from '../../../../shared/crypto/prekeys.js';

// 在 _showCreateModal() 中:
const { devicePriv, bundlePub } = await generateInitialBundle(1, 1);  // 只需 1 个 OPK
const data = await ephemeralCreateLink({ prekeyBundle: bundlePub });
// 暂存私钥，等待 guest key-exchange
this._pendingInviteKeys.set(data.token, devicePriv);
```

新增成员变数：
- `this._pendingInviteKeys = new Map()` — token → devicePriv
- `this._drStates = new Map()` — session_id → DR state

**API 层**：`ephemeralCreateLink()` 已支援 `prekeyBundle` 参数，**无需修改**。

**Server 端**：`create-link` handler 已将 `prekeyBundleJson` 存入 DB，**无需修改**。

### Step 2: Guest 端 — Consume 时执行 X3DH 并启动 Key Exchange

**档案**: `web/src/app/ui/ephemeral-ui.js`

修改 `boot()` 中 consume 成功后的流程：
```javascript
import { generateInitialBundle } from '../../../shared/crypto/prekeys.js';
import { x3dhInitiate, drEncryptText, drDecryptText } from '../../../shared/crypto/dr.js';
import { loadNacl } from '../../../shared/crypto/nacl.js';

// boot() 中 consume 成功后:
await loadNacl();
const ownerBundle = data.prekey_bundle;  // consume 回传的 Owner 公钥
const { devicePriv: guestPriv, bundlePub: guestBundle } = await generateInitialBundle(1, 1);

// X3DH: Guest 作为 initiator
const ownerBundleWithOpk = {
  ik_pub: ownerBundle.ik_pub,
  spk_pub: ownerBundle.spk_pub,
  spk_sig: ownerBundle.spk_sig,
  opk: ownerBundle.opks[0]  // 取第一个 OPK
};
drState = await x3dhInitiate(guestPriv, ownerBundleWithOpk);

// 透过 WS 将 Guest 的公钥 bundle 传送给 Owner
// Owner 需要这些资讯来完成 x3dhRespond
ws.send(JSON.stringify({
  type: 'ephemeral-key-exchange',
  sessionId: sessionState.session_id,
  guestBundle: {
    ik_pub: guestBundle.ik_pub,
    spk_pub: guestBundle.spk_pub,
    spk_sig: guestBundle.spk_sig,
    ek_pub: b64(drState.myRatchetPub),  // initiator 的 ephemeral key
    opk_id: ownerBundleWithOpk.opk.id   // 使用的 OPK ID
  }
}));
```

新增模组变数：
- `let drState = null` — Guest 的 DR state（记忆体内）
- `let keyExchangeComplete = false` — key exchange 是否完成

### Step 3: 伺服器端 — 中继 Key Exchange 讯息

**档案**: `data-worker/src/account-ws.js`

新增 `ephemeral-key-exchange` 和 `ephemeral-key-exchange-ack` 的中继处理：
- 与 `ephemeral-message` 相同的路由逻辑：查 DB 找到对方 → 转发到对方的 DO
- 伺服器不解读 bundle 内容，纯中继

### Step 4: Owner 端 — 接收 Key Exchange 并建立 DR Session

**档案**: `web/src/app/ui/mobile/controllers/ephemeral-controller.js`

在 `handleWsMessage()` 新增：
```javascript
import { x3dhRespond } from '../../../../shared/crypto/dr.js';

case 'ephemeral-key-exchange': {
  const session = this.ephemeralSessions.get(msg.sessionId);
  if (!session) return true;

  // 从待处理金钥中取出此 session 对应的 Owner 私钥
  // token 存在 session.invite_token 或需要额外映射
  const ownerPriv = this._findPrivKeyForSession(msg.sessionId);
  if (!ownerPriv) return true;  // 已无法完成 key exchange

  // X3DH: Owner 作为 responder
  const drSt = await x3dhRespond(ownerPriv, msg.guestBundle);
  this._drStates.set(msg.sessionId, drSt);

  // 回传 ack，通知 Guest 可以开始加密通讯
  this.deps.wsSend?.({
    type: 'ephemeral-key-exchange-ack',
    sessionId: msg.sessionId,
    targetAccountDigest: session.guest_digest
  });
  return true;
}
```

### Step 5: 加密讯息收发

#### Guest 端发送（`ephemeral-ui.js`）

```javascript
// Before（明文）:
ws.send(JSON.stringify({ type: 'ephemeral-message', text, ... }));

// After（加密）:
const packet = await drEncryptText(drState, text, {
  deviceId: sessionState.guest_device_id,
  version: 1
});
ws.send(JSON.stringify({
  type: 'ephemeral-message',
  conversationId: sessionState.conversation_id,
  header: packet.header,
  iv_b64: packet.iv_b64,
  ciphertext_b64: packet.ciphertext_b64,
  ts: Date.now()
}));
```

#### Guest 端接收（`ephemeral-ui.js`）

```javascript
case 'ephemeral-message':
  if (msg.conversationId === sessionState.conversation_id) {
    // 解密
    const plaintext = await drDecryptText(drState, {
      header: msg.header,
      iv_b64: msg.iv_b64,
      ciphertext_b64: msg.ciphertext_b64
    });
    addMessage(plaintext, 'incoming', msg.ts);
  }
  break;
```

#### Owner 端发送（`ephemeral-controller.js`）

新增公开方法：
```javascript
async sendEncryptedMessage(sessionId, text) {
  const drSt = this._drStates.get(sessionId);
  if (!drSt) throw new Error('no DR state for session');
  const session = this.ephemeralSessions.get(sessionId);
  if (!session) throw new Error('session not found');

  const senderDeviceId = this.deps.ensureDeviceId?.() || '';
  const packet = await drEncryptText(drSt, text, {
    deviceId: senderDeviceId,
    version: 1
  });

  this.deps.wsSend?.({
    type: 'ephemeral-message',
    conversationId: session.conversation_id,
    header: packet.header,
    iv_b64: packet.iv_b64,
    ciphertext_b64: packet.ciphertext_b64,
    ts: Date.now()
  });
}
```

#### Owner 端接收（`ephemeral-controller.js`）

```javascript
case 'ephemeral-message': {
  const session = this.getSessionByConversationId(msg.conversationId);
  if (!session) return false;
  const drSt = this._drStates.get(session.session_id);
  if (!drSt) return false;

  const plaintext = await drDecryptText(drSt, {
    header: msg.header,
    iv_b64: msg.iv_b64,
    ciphertext_b64: msg.ciphertext_b64
  });
  // 将解密后的明文交给渲染管线
  this.deps.onEphemeralMessage?.(session.conversation_id, plaintext, msg.ts);
  return true;
}
```

### Step 6: 伺服器端中继调整

**档案**: `data-worker/src/account-ws.js`

修改 `_handleEphemeralMessageRelay()`:
```javascript
// Before: 转发 msg.text（明文）
body: JSON.stringify({
  type: 'ephemeral-message',
  text: msg.text,  // ← 明文
  ...
})

// After: 转发加密封包（伺服器看不到明文）
body: JSON.stringify({
  type: 'ephemeral-message',
  conversationId,
  header: msg.header,
  iv_b64: msg.iv_b64,
  ciphertext_b64: msg.ciphertext_b64,
  ts: msg.ts || Date.now(),
  senderDigest: senderDigest
})
```

### Step 7: 清理与销毁

1. **Owner 端**：
   - `_deleteSession()` 时：`this._drStates.delete(sessionId)`
   - `_updateAllTimers()` 中 session 过期时：同上
   - `destroy()` 时：清除所有 `_drStates` 和 `_pendingInviteKeys`

2. **Guest 端**：
   - `destroyChat()` 时：`drState = null`（已透过模组变数重设隐式完成）
   - 加入显式 `drState = null; keyExchangeComplete = false;`

## 不修改的部分

- **DB schema**：`prekey_bundle_json` 栏位已存在且足够
- **加密演算法**：完全复用 `shared/crypto/dr.js` 和 `shared/crypto/prekeys.js`
- **WS 基础设施**：继续使用现有的 WebSocket 中继机制
- **计时器/UI 逻辑**：不变
- **`messages_secure` 表**：ephemeral 讯息不持久化（设计如此）
- **`dr-session.js`**：不修改，ephemeral 直接使用底层 crypto

## 加密等级对照

| 面向 | 正常对话 | Ephemeral（修复后） |
|------|---------|-------------------|
| X3DH 金钥交换 | `x3dhInitiate` / `x3dhRespond` | **相同函式** |
| DR 加密 | `drEncryptText` (AES-256-GCM) | **相同函式** |
| DR 解密 | `drDecryptText` | **相同函式** |
| AAD 验证 | `buildDrAad` (version + deviceId + counter) | **相同机制** |
| Prekey 生成 | `generateInitialBundle` | **相同函式** |
| Ratchet 推进 | 自动 (每次 send/recv) | **相同机制** |
| State 储存 | IndexedDB (持久化) | 记忆体 (session 结束销毁) |
| 讯息持久化 | `messages_secure` + vault | 不持久化（ephemeral 设计） |
| 通话信令 | 明文 WS（`calls/signaling.js`） | 明文 WS（与正常对话一致，后续统一升级） |
| 通话媒体 | DTLS-SRTP | DTLS-SRTP |

## 金钥生命周期

```
Owner 建立连结:
  generateInitialBundle(1,1) → bundlePub 存入 DB, devicePriv 存记忆体
  ↓
Guest consume (取得 Owner bundlePub):
  generateInitialBundle(1,1) → Guest 金钥对
  x3dhInitiate(guestPriv, ownerBundle) → Guest DR state (记忆体)
  WS → 传送 guestBundle 给 Owner
  ↓
Owner 收到 key-exchange:
  x3dhRespond(ownerPriv, guestBundle) → Owner DR state (记忆体)
  WS → 传送 ack 给 Guest
  ↓
双方以 DR 加密通讯（文字讯息）
通话信令维持明文 WS（与正常对话一致，后续统一升级）
  ↓
Session 过期/删除:
  双方清除记忆体中的 DR state
  伺服器删除所有相关资料（messages, vault, ACL, conversation）
```

## 风险与考量

1. **Guest 重新整理页面**：DR state 遗失，无法恢复
   - 页面重整 = 对话终止（符合 ephemeral 设计精神）
   - 未来可考虑 `sessionStorage` 暂存（加密后），但增加复杂度

2. **Owner 重新整理页面**：DR state 遗失
   - 需要重新 key exchange 或标记 session 失效
   - 可透过 `_pendingInviteKeys` 储存在 `sessionStorage` 中缓解

3. **讯息顺序**：DR counter 严格递增，WebSocket 保证有序交付，无问题

4. **OPK 用量**：每个 ephemeral link 使用独立产生的临时 bundle
   - 不消耗 Owner 主帐号的 OPK pool
   - 无需 replenish

## 档案修改清单

| 档案 | 修改内容 |
|------|---------|
| `web/src/app/ui/mobile/controllers/ephemeral-controller.js` | 加入 prekey 生成、x3dhRespond、DR encrypt/decrypt |
| `web/src/app/ui/ephemeral-ui.js` | 加入 prekey 生成、x3dhInitiate、DR encrypt/decrypt |
| `data-worker/src/account-ws.js` | 中继改为转发密文封包（不含 text）、新增 key-exchange 中继 |

## 不在本次范围

- **通话信令加密**：正常对话也是明文 WS，后续统一升级
- **DR state 持久化**：页面重整 = 对话终止，符合 ephemeral 设计精神
