# iOS 原生通话/视讯处置规划（CallKit + PushKit）

> 状态：P0–P3 已实作（待实机验证）；P4 收尾与 PoC 验证进行中
> 对象：iOS 原生壳层 `SentryMessenger`（WKWebView 包装 web messenger）
> 目标：让语音/视讯通话在 iOS 上具备「通讯软体等级」的原生体验——锁屏来电、背景续通、被关闭时唤醒接听、纳入系统通话记录。

---

## 1. 现况评估

### 1.1 通话目前怎么运作

- 通话/视讯完全在 **WKWebView 内以 WebRTC（JS）** 执行，程式码在 `web/src/app/features/calls/*`。
- 信令（invite / offer / answer / ICE / hangup / rekey）走既有的 **WebSocket**（`web/src/app/features/calls/signaling.js` → `ws-integration.js`）。
- 端对端金钥由 `key-manager.js` 管理（insertable streams），媒体由 `media-session.js` 控制。
- iOS 壳层仅做两件事与通话相关：
  - `WebViewModel.swift` 对第一方网域**自动授权相机/麦克风**（`requestMediaCapturePermissionFor`），避免双重权限询问。
  - `Info.plist` 具备 `NSCameraUsageDescription`、`NSMicrophoneUsageDescription`。

### 1.2 缺什么（与「通讯软体标准」相比）

| 能力 | 现况 | 说明 |
|------|------|------|
| 锁屏/系统来电 UI | ❌ | 无 CallKit，来电只能在 App 前景由 web overlay 显示 |
| 背景续通（切背景/锁屏不中断） | ❌ | `UIBackgroundModes` 只有 `remote-notification`，缺 `voip`/`audio` |
| App 被关闭时唤醒接听 | ❌ | 无 PushKit / VoIP push；WebSocket 在 App 被杀后不存在 |
| 系统通话记录、静音/喇叭与系统整合 | ❌ | 无 CallKit `CXProvider` |
| 音讯 session 正确设定 | ⚠️ | 未显式设定 `AVAudioSession`，背景音讯与中断处理不足 |
| 后端发起来电推播 | ⚠️ | `data-worker/src/apns.js` 已有 token-based APNs sender，但只发 `alert`，未发 `voip` |

### 1.3 既有可复用的基础

- **APNs sender**：`data-worker/src/apns.js`（ES256 provider JWT、Web Crypto，Cloudflare Worker 相容）。VoIP push 可沿用同一把 `.p8` 金钥，只需改 `apns-push-type: voip` 与 topic `<bundleId>.voip`。
- **原生桥接**：`NativeBridge.swift`（JS→原生 actions、原生→JS `window.SentryNative.onEvent`）。新增通话相关 action/event 即可。
- **推播注册管线**：`AppDelegate.swift` + `Notifications.swift`（`.sentryRegisterPush` / `.sentryPushToken`）。PushKit 走平行管线即可。
- **Bundle id**：`red.sentry.messenger`（VoIP topic 将为 `red.sentry.messenger.voip`）。

---

## 2. 架构挑战：JS WebRTC ↔ 原生 CallKit

CallKit/PushKit 是原生框架，WebRTC 媒体却在 WKWebView 的 JS 里。两者必须透过 `NativeBridge` 双向同步状态：

```
                ┌─────────────────────── 原生 (Swift) ───────────────────────┐
  APNs VoIP ───▶│ PushKit(PKPushRegistry) ──▶ CallKit(CXProvider) ──▶ 来电 UI │
   push         │        │  reportNewIncomingCall（必须同步）        │         │
                │        ▼                                            ▼         │
                │  AVAudioSession(playAndRecord) ◀── didActivate audio session │
                └──────────────┬─────────────────────────────▲──────────────────┘
                    bridge: native→JS                bridge: JS→native
                  (answer/end/mute/audioReady)     (callStarted/ended/state)
                ┌──────────────▼─────────────────────────────┴──────────────────┐
                │           WKWebView / JS WebRTC（既有 calls/*）                  │
                │   signaling.js（WS）、media-session.js、key-manager.js          │
                └────────────────────────────────────────────────────────────────┘
```

关键约束：
- **PushKit 强制要求**：收到 VoIP push 后必须在**同一次回呼内同步**呼叫 `CXProvider.reportNewIncomingCall`，否则 iOS 13+ 会终止 App 并惩罚（之后不再送 VoIP push）。因此「收 push → 报 CallKit 来电」必须先于任何 web/WebRTC 初始化完成。
- **音讯 session 由 CallKit 主导**：在 `provider(didActivate:)` 后才启动 WebRTC 音讯；WKWebose 的 WebRTC 需确认能沿用此 session（须实测，可能要在 `provider(didActivate:)` 后再透过 bridge 通知 JS 开始 `getUserMedia`/播放）。

---

## 3. 目标架构与资料流

### 3.1 来电（App 在背景/被关闭）

1. 主叫送出 `call-invite` 信令；后端 `account-ws.js` 侦测被叫**离线或在背景**。
2. 后端以 `apns.js`（新增 `sendVoip()`）对被叫的 **VoIP token** 发 `apns-push-type: voip` push，payload 含 `callId`、主叫识别、`kind`(audio/video)。
3. iOS `PKPushRegistry didReceiveIncomingPushWith` → **同步** `CXProvider.reportNewIncomingCall`（显示锁屏来电）。
4. 使用者接听 → CallKit `CXAnswerCallAction` → 原生唤起/前景化 WebView，并透过 bridge 送 `callAnswered{callId}`。
5. Web 收到后连上 WebSocket、用既有信令完成 offer/answer，开始媒体。
6. `provider(didActivate:)` 设定 `AVAudioSession` → bridge 通知 JS `audioReady` → WebRTC 开始送收音讯。

### 3.2 来电（App 在前景）

- 可选择仍走 CallKit（一致体验），或维持 web overlay。建议**前景也走 CallKit**以统一通话记录与音讯路由；web overlay 保留为 in-call 控制面板。

### 3.3 拨出

1. Web 发起 → bridge `callStarted{callId, kind, peer}`。
2. 原生 `CXStartCallAction` 注册一通 outgoing call（纳入系统记录、正确音讯路由）。
3. 通话结束（任一端 hangup / 失败）→ bridge `callEnded{callId, reason}` → 原生 `CXProvider.reportCall(endedAt:reason:)`。

---

## 4. 需要的改动清单

### 4.1 iOS 原生

- **能力 / 设定**
  - `project.yml`：`SentryMessenger` target 加入 `UIBackgroundModes`: `voip`, `audio`（保留 `remote-notification`）。
  - 加入 **Push Notifications** capability（已备注需付费帐号）；PushKit 不需额外 entitlement，但需 VoIP 背景模式。
  - 确认 `AVAudioSession` 类别于通话时设为 `.playAndRecord`、`.videoChat`/`.voiceChat` 模式。
- **新增档案（Shared/，与 Clip 共用视需求）**
  - `CallKitController.swift`：封装 `CXProvider` + `CXCallController`（report incoming/outgoing、answer/end/mute/hold action handlers、`didActivate/didDeactivate` 音讯）。
  - `VoipPushService.swift`：`PKPushRegistry` 委派，注册 VoIP token、收 push 后同步报 CallKit。
  - `CallBridge.swift`（或扩充 `NativeBridge.swift`）：通话相关 JS↔原生 action/event。
- **AppDelegate**：初始化 `VoipPushService`、把 VoIP token 经 bridge/后端注册。

### 4.2 NativeBridge 新增协定

JS → 原生（`postMessage({action,payload})`）：
- `callStarted` `{ callId, kind, peerName, peerAvatar }`
- `callEnded` `{ callId, reason }`
- `callStateChanged` `{ callId, muted, video, speaker }`
- `registerVoipToken`（或由原生主动上报）

原生 → JS（`window.SentryNative.onEvent(name,data)`）：
- `callAnswered` `{ callId }`
- `callDeclined` / `callEndedByUser` `{ callId }`
- `callMuteToggled` `{ callId, muted }`
- `audioReady` `{ callId }`（CallKit 启用音讯后才送收媒体）
- `voipToken` `{ token, platform:'ios' }`

### 4.3 后端（data-worker）

- `apns.js`：新增 `sendVoip(token, { callId, kind, caller })`，设 `apns-push-type: voip`、`apns-topic: red.sentry.messenger.voip`、高优先级、payload 不含敏感明文（沿用 E2E 不落地原则，仅带 `callId` 与加密化识别）。
- VoIP token 储存：新增端点/栏位保存装置的 VoIP token（与既有 APNs token 分开；遵守 CLAUDE.md「资料表异动一律用 migration」）。
- `account-ws.js`：在 `call-invite` 信令时，若被叫无活跃 WS（离线/背景），触发 `sendVoip()`。
- 设定：`APNS_*` 既有环境变数沿用；确认 VoIP topic / env（sandbox vs production）。

### 4.4 Web（calls/*）

- 在通话生命周期关键点呼叫 bridge（拨出开始、接通、挂断、静音切换）；仅在 `isNativeApp()` 为真时启用。
- 监听原生事件（`callAnswered`/`audioReady`/`callEndedByUser`）驱动既有 `acceptIncomingCallMedia`/`endCallMediaSession`。
- 确认 WKWebView WebRTC 能在 CallKit 主导的 `AVAudioSession` 下正常送收（**需实机验证**）。

### 4.5 文件

- 更新 `ios/README.md`（新增 CallKit/PushKit 段落、背景模式、bridge action 表）。
- 更新根 `README.md` 安全特性/架构段落如有涉及（依 CLAUDE.md 文件同步规范）。

---

## 5. 分阶段实作建议

| 阶段 | 内容 | 状态 | 产出 / 验收 |
|------|------|------|-------------|
| **P0 背景续通** | 加 `audio` 背景模式、`AudioSessionManager` 设定 `AVAudioSession` | ✅ 已实作 | 实机：通话中按 Home / 锁屏，语音持续 |
| **P1 CallKit 前景整合** | `CallKitController` + bridge（拨出/接通/挂断/静音） | ✅ 已实作 | 拨出与接听显示原生 UI；通话进系统记录；静音同步 |
| **P2 PushKit 唤醒** | `voip` 背景模式 + `VoipPushService`；收 VoIP push → 同步报 CallKit | ✅ 已实作 | App 被关闭时，对方来电仍跳锁屏来电并可接听 |
| **P3 后端 VoIP push** | `apns.js sendVoip` + `voip_tokens`（migration 0022）+ `account-ws` 于 call-invite 离线触发 + worker 端点 | ✅ 已实作 | 端到端：离线被叫收到锁屏来电 |
| **P4 收尾／验证** | 边界情境（忙线拒接、未接逾时、冷启动拒接重放）已于 `CallKitController` 实作；通话记录 UI 与实机 PoC 待办 | ⏳ 进行中 | 各情境稳定；音讯 PoC 通过 |

实作落点：
- iOS：`AudioSessionManager.swift`、`CallKitController.swift`（singleton + 冷启动接听重放）、
  `App/VoipPushService.swift`（仅完整 App）、`NativeBridge.swift`（通话 action/event、转发 voipToken）、
  `Info.plist`（`audio`+`voip` 背景模式）。
- 后端：`apns.js`（`sendVoip`）、`migrations/0022_add_voip_tokens.sql`、`worker.js`
  （`/d1/push/voip/{subscribe,unsubscribe}`）、`account-ws.js`（`_sendVoipNotifications` +
  call-invite 离线触发）。
- Web：`native-bridge.js`（voipToken → `/d1/push/voip/subscribe`，登入前快取重试）、
  `native-call-bridge.js`、`call-overlay.js`。

P4 已实作的原生边界处理（`CallKitController`）：
- **忙线拒接**：已有通话时的新来电会被报告后立即结束（满足 VoIP 必报要求），不打断现有通话。
- **未接逾时**：来电显示后 40 秒未接通则自动结束为「未接」，避免 CallKit UI 卡住（web 未连线时的安全网）。
- **冷启动拒接重放**：接听与拒接皆支援在 web 就绪前先排队、就绪后重放。
- **`reportIncoming` 幂等**：VoIP push 与 web 对同一 callId 不重复报告。

**尚待（实机 / 帐号）**：WKWebView WebRTC × CallKit 音讯 PoC、冷启动端到端时序、通话记录 UI
对齐、App Store 凭证与 VoIP topic 设定。

---

## 6. 风险与待验证项

- **WKWebView WebRTC 与 CallKit 音讯 session 的相容性**：这是最大不确定点。原生 CallKit 期望由 `provider(didActivate:)` 提供音讯 session，但 WebRTC 在 WKWebView 内由 WebKit 管理音讯。需先做 PoC 验证能否协调（可能需要在 audio 启用后再让 JS 开始媒体，或接受 WebKit 自管音讯而 CallKit 仅作 UI/记录层）。
  - **修正（待实机重测）**：实测「接听后没声音」。已调整为 Apple 标准时序——音讯
    `setCategory` 移至 `CXAnswerCallAction`/`CXStartCallAction`（CallKit 启用 session
    前），`provider(didActivate:)` **不再重设 category／重新 activate**（避免打断 WebKit
    音讯单元）；并让 web 的 `audioReady` 呼叫 `recoverCallMediaOnResume()` 在路由就绪后
    重启远端播放。若仍无声，下一步改采「WebKit 完全自管音讯、移除所有 `AudioSessionManager`
    的 category/activate 呼叫，CallKit 仅作 UI/记录」。
- **VoIP push 严格规范**：iOS 13+ 要求收到即报来电，违反会被停送。后端只在「确有来电」时发送。
- **App Clip 限制**：App Clip 不支援 PushKit/背景续通；通话原生整合仅适用完整 App，Clip 维持现状（或引导安装完整 App）。
- **隐私/E2E**：VoIP push payload 不得带明文讯息或可识别个资，沿用「敏感资料不落地」原则，只带 `callId` 等最小资讯。
- **凭证/帐号**：需 Apple 付费开发者帐号、Push Notifications capability、VoIP Services 凭证（同 `.p8` 可用）。
- **电量/背景**：`audio` 背景模式需确保仅通话期间启用，避免审核质疑与耗电。

---

## 7. 下一步

1. 确认要先做的阶段（建议先 **P0+P1**，可立即提升体验且不依赖后端/凭证）。
2. P0 之前先做 **WKWebView WebRTC × CallKit 音讯 PoC**（最高风险，宜先验证）。
3. 确认 Apple 帐号与 Push 凭证状态，以排程 P2/P3。
