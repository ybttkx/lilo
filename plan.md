# PWA Web Push 通知系统实作计划 ✔ COMPLETED (2026-03-24)

## 目标
让使用者在浏览器关闭/背景时收到「有新讯息」通知（不含讯息内容，符合 E2EE 原则）。设定页启用时先跳说明确认页。

---

## 架构概览

```
[讯息进入 DO] → sent === 0（无 WS 连线）
      ↓
[DO 查 KV push subscription]
      ↓
[用 Web Push Protocol 发送推播]
      ↓
[浏览器/OS 唤醒 Service Worker]
      ↓
[SW 显示系统通知：「你有新讯息」]
```

---

## 实作步骤

### 1. 前端：Service Worker (`web/src/sw.js`)

新建 `sw.js`，放在 `web/src/` 根目录（确保 scope 为 `/`）：
- 监听 `push` event → 显示 `self.registration.showNotification()`
- 通知标题/内容用通用文字（E2EE 不传明文）
- 监听 `notificationclick` → `clients.openWindow('/pages/app.html')`
- 不做任何离线快取（这不是完整 PWA，只用推播功能）

### 2. 前端：manifest.json (`web/src/manifest.json`)

最小化的 Web App Manifest，仅提供 PWA 安装所需资讯：
- `name`, `short_name`, `start_url`, `display: standalone`
- `icons` 引用现有 logo
- `background_color`, `theme_color`

在 `app.html` 的 `<head>` 中加入 `<link rel="manifest" href="/manifest.json">`

### 3. 前端：推播管理模组 (`web/src/app/features/push-subscription.js`)

新模组负责：
- `subscribePush()`: 请求通知权限 → `registration.pushManager.subscribe()` → 送 subscription 到后端
- `unsubscribePush()`: 取消订阅 → 通知后端删除
- `getPushStatus()`: 检查当前订阅状态
- VAPID public key 从环境变数或 hardcode 带入

### 4. 前端：设定页 UI（修改 `settings-modal.js`）

在「语言」设定项下方新增「推播通知」开关：
- Toggle switch，同现有 autoLogoutOnBackground 样式
- **启用时**：先跳说明确认 Modal（用现有 `showAlertModal` 或 `openModal`）
  - 说明内容：
    - iOS 使用者需先「加入主画面」
    - 将请求浏览器通知权限
    - 只会通知「有新讯息」，不会显示内容
  - 确认按钮 → 呼叫 `subscribePush()`
  - 取消 → toggle 恢复关闭
- **关闭时**：呼叫 `unsubscribePush()`

### 5. 前端：Settings 资料模型（修改 `settings.js`）

- `DEFAULT_SETTINGS` 新增 `pushNotifications: false`
- `normalizeSettings()` 新增 `pushNotifications` boolean 正规化
- `persistPatch` 的 `trackedKeys` 新增 `'pushNotifications'`

### 6. 前端：SW 注册（修改 `app-mobile.js`）

在 app 初始化时（bootLoad 之后）：
```js
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js');
}
```
只注册，不自动订阅推播。订阅由设定页触发。

### 7. 前端：Build 设定（修改 `build.mjs`）

- `staticFiles` 阵列新增 `'sw.js'`, `'manifest.json'`
- SW 必须在根路径，build 时从 `src/sw.js` 复制到 `dist/sw.js`

### 8. 前端：CSP Headers（修改 `_headers`）

- `worker-src` 已含 `'self'`，SW 可正常载入
- 无需修改（确认即可）

### 9. 前端：i18n（修改所有 locale JSON）

新增 `settings.pushNotifications` 相关翻译：
- `settings.pushNotifications`: "Push notifications" / "推播通知"
- `settings.pushNotificationsDesc`: "Receive notification when new messages arrive" / "收到新讯息时显示系统通知"
- `settings.pushExplainTitle`: "Enable push notifications" / "启用推播通知"
- `settings.pushExplainBody`: 说明文字（iOS 需加主画面、只通知有新讯息等）
- `settings.pushExplainIOS`: iOS 专属说明
- `settings.pushEnabled`: "Push notifications enabled" / "推播通知已启用"
- `settings.pushDisabled`: "Push notifications disabled" / "推播通知已关闭"
- `settings.pushPermissionDenied`: "Notification permission denied" / "通知权限被拒绝"

### 10. 后端：Push Subscription API（修改 `worker.js`）

新增两个端点：

**`POST /d1/push/subscribe`**
- 接收：`{ accountDigest, deviceId, subscription }` (subscription = PushSubscription JSON)
- 存入 D1 表 `push_subscriptions`
- 需认证（同其他 /d1/ 端点）

**`POST /d1/push/unsubscribe`**
- 接收：`{ accountDigest, deviceId, endpoint }`
- 从 D1 表删除对应记录

### 11. 后端：D1 Schema

新增 `push_subscriptions` 表：
```sql
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_digest TEXT NOT NULL,
  device_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  keys_p256dh TEXT NOT NULL,
  keys_auth TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_digest, endpoint)
);
CREATE INDEX idx_push_sub_account ON push_subscriptions(account_digest);
```

### 12. 后端：VAPID Key 配置（修改 `wrangler.toml`）

新增环境变数：
- `VAPID_PUBLIC_KEY` — 前端用，可公开
- `VAPID_PRIVATE_KEY` — Worker secret，用于签署推播
- `VAPID_SUBJECT` — `mailto:` 或 URL

### 13. 后端：Web Push 发送（修改 `account-ws.js`）

在 `_handleNotify()` 中，当 `sent === 0`（无活跃 WS 连线）时：
- 查询 D1 的 `push_subscriptions`（by accountDigest）
- 用 Web Push Protocol（RFC 8291）发送推播
- Payload：`{ type: 'new-message', ts: Date.now() }`（通用，不含明文）
- 实作 Web Push 加密（ECDH + HKDF + AES-128-GCM）

由于 Cloudflare Workers 没有 `web-push` npm 包的直接支援（依赖 Node crypto），需用 Web Crypto API 实作：
- 新建 `data-worker/src/web-push.js` 工具模组
- VAPID JWT 签名（ES256）
- Push payload 加密（RFC 8291: ECDH + HKDF + AES-128-GCM）
- 向 push service endpoint 发送 HTTP POST

### 14. 前端：SW 快取策略 Headers

新增 `_headers` 规则：
```
/sw.js
  Cache-Control: no-cache, must-revalidate, max-age=0
  Service-Worker-Allowed: /
```
确保 SW 更新时立即生效。

### 15. 前端：PWA 精简介面（`web/src/pages/pwa-push.html`）

**用途**：使用者从主画面开启 PWA 时（无法登入，因为需要 NTAG424 晶片），显示精简的推播管理介面。

**侦测方式**：在 `app.html` 的早期 inline script 中判断：
```js
const isPWA = window.matchMedia('(display-mode: standalone)').matches
           || window.navigator.standalone === true;
if (isPWA) {
  location.replace('/pages/pwa-push.html');
}
```

**页面内容**（独立 HTML，不经过 app-mobile.js）：
- 品牌 Logo + 标题
- i18n 支援（同 login.html 用 inline `__t()` 载入）
- 推播状态显示（已启用 / 已关闭 / 权限被拒）
- 「关闭推播通知」按钮 → 呼叫 `pushManager.getSubscription().then(s => s.unsubscribe())` + 通知后端删除
- 推播限制完整说明区块（见下方）
- 底部连结：「在浏览器中开启以使用完整功能」

**推播限制说明区块**（详细、分平台）：

> **推播通知说明**
>
> **基本资讯**
> - 推播通知仅会显示「你有新讯息」，**不会包含任何讯息内容**
> - 所有讯息内容皆受端对端加密保护，伺服器无法读取
> - 推播仅在您**未开启应用**时触发；开启中则走即时连线
>
> **iOS (iPhone / iPad)**
> - 必须先将此应用「**加入主画面**」才能接收推播
>   - Safari → 分享按钮 (□↑) → 加入主画面
> - 需 **iOS 16.4** 或以上版本
> - iOS 会在背景自动管理通知，不需要此应用持续运行
> - 部分 iOS 版本可能偶发延迟（通常数秒内送达）
>
> **Android (Chrome)**
> - 支援最完整，关闭浏览器后仍可收到通知
> - 需在浏览器弹出的权限视窗中按「允许」
> - 若曾封锁通知权限，需到浏览器设定 > 网站设定 > 通知 中重新允许
>
> **桌面浏览器 (Chrome / Edge / Firefox)**
> - 浏览器关闭后仍可收到推播（浏览器背景程序需运行）
> - macOS 使用者需确认系统「通知」设定中已允许浏览器通知
>
> **不支援推播的环境**
> - Firefox iOS 版（iOS 上仅 Safari/Chrome 支援）
> - 无痕模式 / 隐私浏览模式
> - 部分企业受管理的浏览器
>
> **可靠性说明**
> - Web Push 由各平台的推播伺服器（Apple APNs / Google FCM / Mozilla）中继
> - 送达率约 90%+，极少数情况可能延迟数分钟
> - 本通知为辅助功能，重要讯息请定期开启应用查看

**不需要认证**：`pushManager.getSubscription()` 是浏览器 API，PWA 页面可直接操作本机的推播订阅，不需要 NTAG 登入。但若需同步通知后端删除 subscription，需呼叫 `/d1/push/unsubscribe`（端点允许 endpoint 作为唯一识别，无需帐号认证）。

### 16. 前端：设定页装置推播管理（修改 `settings-modal.js`）

在推播通知开关下方，新增**已注册装置列表**：

**UI 设计**：
```
推播通知        [开关]
收到新讯息时显示系统通知

  已注册的推播装置：
  ┌─────────────────────────────┐
  │ 🔔 此装置         [撤销]   │
  │ 🔔 iPhone Safari   [撤销]   │
  │ 🔔 Chrome Desktop  [撤销]   │
  └─────────────────────────────┘
```

**资料来源**：
- 新增 API 端点 `POST /d1/push/list`
  - 接收：`{ accountDigest }`
  - 回传：`[{ device_id, endpoint, created_at, user_agent }]`
  - 需认证（同其他 /d1/ 端点）

**装置识别**：
- D1 表 `push_subscriptions` 新增 `user_agent TEXT` 栏位
- 订阅时一并储存 `navigator.userAgent`，用于显示装置名称
- 前端解析 UA 为人类可读格式（如「iPhone Safari」「Chrome Windows」）

**撤销流程（双方同步）**：
1. 使用者在设定页点击「撤销」某装置
2. 前端呼叫 `POST /d1/push/unsubscribe` → 后端删除该 subscription 记录
3. 后端回传 `{ ok: true, endpoint }` → 前端刷新列表
4. **若撤销的是「此装置」**：同时呼叫本机 `pushManager.getSubscription().then(s => s?.unsubscribe())`
5. **若撤销的是「其他装置」**：
   - 后端已删除 subscription，该装置不会再收到推播
   - 下次该装置的 PWA 页面开启时，`getSubscription()` 仍会回传已失效的 subscription
   - DO 发送推播时若 push service 回传 410 Gone → 自动清理残留记录
   - 该装置若从 PWA 页面检查状态，发现后端无记录 → 显示「已停用」

**确认对话框**：
撤销前显示确认：「确定要撤销此装置的推播通知？该装置将不再收到新讯息通知。」

### 17. 后端：Push 装置列表 API（修改 `worker.js`）

**`POST /d1/push/list`**
- 接收：`{ accountDigest }`
- 回传：`{ items: [{ device_id, endpoint, user_agent, created_at }] }`
- 需认证

### 18. 后端：推播失败自动清理（修改 `web-push.js`）

Web Push 发送后检查回应：
- **410 Gone** 或 **404 Not Found** → subscription 已失效，自动从 D1 删除
- **429 Too Many Requests** → 尊重 Retry-After，暂停推播
- 其他错误 → log 但不删除（可能是暂时性错误）

### 19. 后端：D1 Schema 更新

`push_subscriptions` 表最终版：
```sql
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_digest TEXT NOT NULL,
  device_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  keys_p256dh TEXT NOT NULL,
  keys_auth TEXT NOT NULL,
  user_agent TEXT DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_digest, endpoint)
);
CREATE INDEX idx_push_sub_account ON push_subscriptions(account_digest);
```

### 20. 前端：manifest.json 的 start_url

```json
{ "start_url": "/pages/app.html?source=pwa" }
```
搭配 `display-mode: standalone` 侦测，双重确认 PWA 来源。

---

## 档案变更清单

| 操作 | 档案 |
|------|------|
| 新建 | `web/src/sw.js` |
| 新建 | `web/src/manifest.json` |
| 新建 | `web/src/pages/pwa-push.html` |
| 新建 | `web/src/app/features/push-subscription.js` |
| 新建 | `data-worker/src/web-push.js` |
| 修改 | `web/src/app/ui/mobile/modals/settings-modal.js` |
| 修改 | `web/src/app/features/settings.js` |
| 修改 | `web/src/app/ui/app-mobile.js` |
| 修改 | `web/src/pages/app.html` |
| 修改 | `web/build.mjs` |
| 修改 | `web/src/_headers` |
| 修改 | `web/src/locales/en.json` |
| 修改 | `web/src/locales/zh-Hant.json` |
| 修改 | `web/src/locales/zh-Hans.json` (+ ja, ko, th, vi) |
| 修改 | `data-worker/src/worker.js` |
| 修改 | `data-worker/src/account-ws.js` |
| 修改 | `data-worker/wrangler.toml` |

---

## 使用者流程

### A. 首次启用（浏览器登入后）

1. 使用者进入「设定」→ 看到「推播通知」开关
2. 点击启用 → 弹出说明确认页（含完整推播限制说明）
3. 确认后 → 浏览器弹出通知权限请求
4. 授权后 → 订阅 Push → subscription 储存到后端
5. 之后：
   - 有 WS 连线时 → 照旧走 WS 即时通知
   - 无 WS 连线时 → DO 触发 Web Push → 系统通知「你有新讯息」
6. 点击通知 → 开启 app.html

### B. PWA 主画面开启

1. 使用者从主画面开启 PWA
2. 侦测 `display-mode: standalone` → 导向 `pwa-push.html`
3. 显示推播状态 + 推播限制完整说明
4. 可直接关闭推播（本机取消订阅 + 通知后端）
5. 无法登入或使用其他功能

### C. 从设定页管理其他装置

1. 使用者在设定页看到「已注册的推播装置」列表
2. 点击某装置的「撤销」→ 确认对话框
3. 确认后 → 后端删除该 subscription
4. 该装置不再收到推播（DO 侧生效）
5. 若撤销的是本机装置 → 同时取消本机 SW 订阅
