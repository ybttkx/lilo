# 原生 WebRTC 通话 — Migration 计划（mid-term）

> 目标：把通话的**媒体层**从「WKWebView 内的 WebRTC」搬到**原生 WebRTC**
> （`RTCPeerConnection` / `RTCAudioSession` + CallKit），**沿用**现有的 signaling
> （帐号 WebSocket）、Cloudflare TURN、E2EE 金钥交换协定。纯浏览器版维持不变。
>
> 动机：WebView 内 WebRTC 一直在跟 iOS 借资源，已踩到的雷——音讯 session 互抢
> （`AudioSession beginInterruption`）、本地网路权限造成 ICE 候选为 0、背景被挂起、
> 路由控制受限——在原生堆叠大多会根本消失（`RTCAudioSession`＋CallKit 是 Apple 官方
> 组合；ICE 由原生收集、无 WKWebView 的 mDNS/本地网路限制）。

## 0. 重要前提与限制（先读）

- **E2EE 不需重写媒体加密**：1:1 通话为 **P2P + TURN（relay 只转发加密封包）**，
  WebRTC 的 **DTLS-SRTP 即为端到端加密**（金钥在两端 DTLS 交握产生，TURN/伺服器看不到
  明文）。因此原生改用标准 WebRTC 即保有媒体 E2EE，**不需**重做 frame-level 加密。
  → 需沿用的是「**通话授权/signaling 的 E2EE**」：`call-invite/accept` 与 TURN 凭证
  申请所用的帐号验证、以及目前 `deriveCallTokenFromDR`（由 Double Ratchet 衍生的
  通话 token）。这些是**协定**，原生端照打即可，不必重做密码学原语。
- **本环境无法功能验证**：CI 仅 `xcodebuild` 编译（`CODE_SIGNING_ALLOWED=NO`），
  无法实际拨号。**每个阶段都需实机验证**；「编得过」不等于「打得通」。
- **feature flag 隔离**：全程以 Info.plist `UseNativeCalls`（预设 `false`）切换，
  关闭时完全走现有 WKWebView 路线，确保随时可回退、不影响线上。
- **App Clip 不纳入**：Clip 维持 WebView 通话（容量/能力限制）；原生通话仅完整 App。

## 1. 现况（web 通话模组）

`web/src/app/features/calls/`：
- `signaling.js` — 透过帐号 WS 收送 `call-invite/ringing/accept/reject/offer/answer/
  candidate/rekey/end` 等信令。
- `media-session.js` — 建 `RTCPeerConnection`、`getUserMedia`、ICE 组装
  （base STUN `stun.cloudflare.com` + `/api/v1/calls/turn-credentials` 的 TURN）、
  SDP、轨道、视讯渲染。
- `network-config.js` — ICE 设定（`iceTransportPolicy`、`relayOnlyAfterAttempts` 等）。
- `state.js` — 通话状态机（`CALL_SESSION_STATUS`：INCOMING/OUTGOING/CONNECTING/IN_CALL/…）。
- `key-manager.js` / `identity.js` — 通话金钥 epoch、对端身分。
- `events.js` — 通话事件汇流排。
- UI：`web/src/app/ui/mobile/call-overlay.js`（漂浮卡、控制列）。

既有原生（保留并扩充）：
- `CallKitController`（`CXProvider`/`CXCallController`）、`AudioSessionManager`、
  `VoipPushService`（PushKit）、`NativeBridge`（JS↔native）。

## 2. 目标架构（hybrid：原生媒体 + 沿用协定）

新增 `ios/SentryMessenger/Calls/`（完整 App target）：

| 模组 | 职责 | 对应 web | 状态 |
|---|---|---|---|
| `CallPeerConnection` | 单通 `RTCPeerConnection`、SDP、ICE（非 trickle）、`RTCAudioSession` manual audio、音轨 | media-session.js（媒体半部） | ✅ P1 #90 |
| `NativeCallController` | orchestrator：per-call peer 生命周期、iceServers 转换、SDP/state 回送、CallKit 音讯闸门 | 部分 media-session | ✅ P1 #91 |
| `native-media-bridge.js`（web） | 把媒体（SDP offer/answer、mute、teardown）交给原生引擎；沿用 signaling 送 call-offer/answer | media-session.js 接缝 | ✅ P1 #92 |
| `CallMediaCapturer` | `RTCCameraVideoCapturer`（前后镜头/翻转）、视讯轨 | getUserMedia | ⬜ P2 |
| `CallVideoView` | `RTCMTLVideoView` 本地/远端渲染 | video elements | ⬜ P2 |
| `NativeCallUI`（SwiftUI） | 来电卡/通话中控制（沿用现有两排+自动隐藏设计） | call-overlay.js | ⬜ P3 |

**信令（WS）放哪？— 分阶段决策（取代原 (A)/(B) 二选一）**

原生需要一条到帐号 WS 的连线来收送信令。两种放法：
- **(A) 原生自建 WS**（`URLSessionWebSocketTask`）＋帐号验证＋`deriveCallTokenFromDR`。
  与 WebView 完全解耦，但要在 Swift 重现连线/验证/重连/信令封套，且 Double Ratchet
  金钥状态在 web 层（IndexedDB / JS crypto）→ 等于在原生重做一份密码学协定（plan §0
  明示要避免）。
- **(B) 信令续留 WKWebView 的 JS**（web 维持帐号 WS），native 与 web 以 bridge 交换
  SDP。重写最少，但通话时需 WebView 存活；背景被 suspend 时 JS 的 WS 会停摆。

**决策**：
- **P1–P3（前景通话）采 (B)**。前景痛点是「没声音」＝媒体层 `AVAudioSession` 互抢，
  已由原生 `RTCAudioSession` manual audio 解掉（#90/#91）；前景时 WebView 本就存活，
  信令走 JS 无虞。拉原生 WS 不解任何现有 bug，只增成本。**此即目前实作。**
- **P4（背景/锁屏续通）才重评估**。VoIP push 唤醒后 App 在背景时，WKWebView 可能被
  suspend/throttle → JS 的 WS 停摆 → 接听/重连失败；此时「信令在原生」才有价值。
- **即使到 P4 也不整条帐号 WS 搬家**：建议「**web 发短期通话 token + WS URL，原生只在
  单通通话期间开一条 scoped 信令 WS**（只收送 offer/answer/end，通话结束即关）」。
  金钥衍生与 DR 仍留 web，Swift 只碰通话信令、碰不到帐号协定全貌 → 背景续通与低维护
  成本兼得，避免重做 DR/验证。

### 2.1 WS 原生化最终决策（使用者选定 Option B：原生接管整条帐号 WS）

> 背景：后端 `account-ws.js`（Durable Object）采**帐号层单一活跃连线**——任何新 socket
> 通过验证即以 `sessionTs` 比较关闭其余连线（不分 device）。故「原生另开一条平行帐号
> WS」会踢掉 WebView 的 WS（反之亦然），naive 做法不可行。Call token / E2EE envelope 由
> Double Ratchet 衍生、**不经 WS、后端不验证**，故金钥一律留 web，只有媒体 signaling
> 是搬迁对象。

**决策（使用者选 B）**：原生拥有那条唯一的帐号 WS，web 改走 bridge transport。分阶段：

- **B1（已实作，旗标关）**：原生 `AccountSocketService`（`URLSessionWebSocketTask`）拥有
  实际连线；web 端 `NativeWebSocket` shim 模拟浏览器 `WebSocket` 介面（onopen/onmessage/
  onclose/onerror/send/close/readyState），`ws-integration.js` 仅换 `new WebSocket` 一行。
  连线 URL/token 取得、auth、心跳、重连仍由 web 既有逻辑驱动（透过 shim）；**位元组传输
  由 WebKit 移到 URLSession**。旗标 `UseNativeAccountSocket`（Info.plist，预设 false）。
  bridge 动作 `wsOpen/wsSend/wsClose` ↔ 事件 `wsEvent{id,kind,...}`。
- **B2（已实作，旗标关）**：原生 `AccountSocketAutonomous` 自取 token（`/api/v1/ws/token`，
  web 经 `wsConfigure` 交付 `account_token`/digest/deviceId/apiOrigin）、自开 socket、送 auth、
  驱动 25s 心跳、backoff 重连。web `ws-integration.js` 在原生模式短路：以 pseudo `wsConn`
  保留 send 伫列语意，连线状态收 `wsUp`/`wsDown`、讯息收 `wsMsg`，自身心跳/重连停用
  （`startHeartbeat` 在原生模式 no-op，避免误关原生 socket）。4409/4401 终止并沿用
  forced-logout。**背景自主**：通话切背景（audio mode 进程存活）时 URLSession + 原生计时器
  续跑，信令不因 WebView throttle 而断。bridge 动作 `wsConfigure/wsEnsureNative/wsSendApp/
  wsCloseNative` ↔ 事件 `wsUp/wsMsg/wsDown`。
  - 注：`account_token` 经 bridge 交付原生、仅存记忆体（登出即清）；后续可改 Keychain 以
    支援背景冷启动自取 token（P4）。通话信令由原生 `NativeCallController` 直接处理为后续优化。
- 安全：shim/transport 不改变 auth 内容（仍送 `{type:'auth',accountDigest,token}`），
  自订关闭码 4401/4409 原样回传 web，沿用既有 forced-logout 处理；单装置不变式不受影响。

## 3. 依赖

- **WebRTC framework**：采用维护中的 SPM 套件 `stasel/WebRTC`（binaryTarget，
  预编 `WebRTC.xcframework`）。于 `project.yml` 的 `packages` + 完整 App target
  `dependencies` 加入；App Clip **不**连结（容量）。
- 风险：framework 数百 MB；CI 需能解析/下载 SPM。若拖垮 CI，改评估 pin 版本或快取。

## 4. 分阶段计划（每阶段一 PR；feature branch；需实机验证才并 main）

- **P0 依赖与骨架（可编译验证）**：加 `UseNativeCalls` 旗标 + WebRTC SPM 依赖 +
  空壳 `NativeCallController`（旗标关时不启用）。验收：CI 绿（含依赖可编译）。
- **P1 拨出/接听（语音）** ✅（程式完成，旗标关，待实机验证）：原生 `CallPeerConnection`
  音讯 + `NativeCallController` orchestrator + CallKit 音讯闸门（manual audio）；
  signaling 采 **(B)**，仍走 web 帐号 WS，媒体经 `native-media-bridge.js` ↔ 原生交换
  SDP；TURN 由 web 取得后以 `iceServers` 传入原生。step1 #90 / step2 #91 / step3 #92。
  验收：**实机** App↔App 语音双向通（开 `UseNativeCalls` 旗标）。
- **P2 视讯** ✅（程式完成，旗标关，待实机）：P2a `CallPeerConnection` 视讯撷取
  （`RTCCameraVideoCapturer`）/轨道/翻转/远端轨道（#94）；P2b 渲染并入 P3 原生 UI
  （`RTCMTLVideoView` 本地 PiP + 远端全萤幕），避免 native-video-under-web 透明穿透的脆弱。
- **P3 原生通话 UI** ✅（程式完成，旗标关，待实机）：`NativeCallVideoView`（Metal 渲染、
  本地 PiP 可拖曳）+ `NativeCallViewController`（两排控制列 + 点击显示/自动隐藏、顶部对端
  名称/状态），由 `NativeCallController` 于**视讯**通话 present/dismiss；End/Mute 回灌 web
  状态机（callEndedByUser/callMuteToggled），翻镜头/扩音/视讯开关走原生。**语音通话维持
  web overlay**（无渲染需求）。
- **P4 背景/锁屏/VoIP**（**需实机 + 安全决策，暂不盲做**）：现况分析见下。
- **P5 收尾**：静音/扩音/路由（`RTCAudioSession` + `overrideOutputAudioPort`）、
  错误/重连、与 web 状态/通话纪录一致、移除该情境对 WebView 媒体的依赖。
- **P6 灰度**：旗标预设仍关 → 内测开 → 验证稳定后预设开、web 媒体路径退役（App）。

### 4.1 P4 现况分析（为何暂停盲做，待实机/决策）

**通话中切背景（mid-call background）— 预期已可运作，待实机验证**：
- 音讯：原生 `RTCAudioSession` manual audio + CallKit + `UIBackgroundModes: audio` →
  进程于背景存活、音讯续播。
- 信令：B2 原生 WS 拥有连线 + 25s 心跳 → WebView JS 被 throttle 时连线仍由 URLSession 维持。
- 视讯：`RTCMTLVideoView` 背景暂停渲染、回前景恢复；CallKit 提供锁屏 UI。
- → P1+P2+P3+B2 组合理论上已覆盖「通话中切背景续通」；**只需实机确认**，无明显缺口。

**冷启动（App 被杀）VoIP 接听 — 分两个独立的墙，先厘清机制**：

*墙 A：原生背景自取 WS token（Keychain 可读性）* — 比想像可行：
- `KeychainStore`（`App/KeychainStore.swift:49`）secret 实际以
  `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` 储存，**item 本身未加 biometry/access-control
  flag**；生物辨识门是 **App 层锁定画面（`AppLockManager`）**负责，`secret(for:)` 读取**不跳
  FaceID**（见该档 35–39 行注解）。故**FaceID 设定与背景可读性无关**。
- `account_token` 本就由 `SecureSessionController` secureStore 存于 Keychain
  （`SecureSessionController.swift:31`）→ 原生可**自读**、不必靠 web `wsConfigure` 交付。
- 真正限制是 `WhenUnlocked`：**装置解锁中**才读得到。
  - 装置**解锁**时冷启动：原生读得到 token、可自取 WS token 自连 → **可行**（FaceID 开关皆然）。
  - 装置**锁定**时冷启动：`WhenUnlocked` 挡住 → 需把「通话用 token」降为 `afterFirstUnlock(ThisDeviceOnly)`
    才读得到（after first unlock since boot）。这是**安全决策**：是否为通话另存一份较低保护等级的
    token（且仅供通话信令、非解封 MK 的 KEK）。

*墙 B：端到端接听仍需 web 金钥* — 与 Keychain 无关：
- 通话 envelope/金钥由 **web 的 Double Ratchet 衍生**；即使原生 WS 在背景收到 call-offer，
  解密/接听仍须唤醒 WebView 做金钥设定（**与既有 web 路线同一限制**，非原生引入）。

**结论**：FaceID 不是阻碍；解锁状态的冷启动其实可行（墙 A 过、墙 B 与 web 同限制）。

**决策（使用者选定）：不降保护等级。** 关键事实——标准 CallKit 锁屏接听流程中，使用者**按
接听即解锁装置**（FaceID/passcode），App 进前景时装置已解锁 → `WhenUnlocked` 的
account_token/KEK 与 web 金钥全部可读 → 正常接听。故「锁定冷启动接不了」前提多半不成立；
将 KEK/account_token 降为 `afterFirstUnlock` 只换来「按接听前早几百 ms 预连 WS」的边际优化，
却让本地 E2EE 金钥于锁定时可读（实质安全退步），不值得。
→ **P4 不需安全退步改动**：保持 `WhenUnlockedThisDeviceOnly`，倚赖接听解锁后的正常流程。
剩余 P4 属**实机验证**（通话中切背景续通、VoIP 锁屏接听走既有 CallKit→web accept→原生媒体
链），无新增必要程式。

## 5. 风险与缓解

- **无法在此功能验证** → 全程 feature flag、分阶段、实机验收；main 永远保有可用的
  WebView 路线。
- **信令协定对齐**：以 `signaling.js`/后端为准逐栏位比对；先用后端 log 验证互通。
- **CI 依赖体积**：先单独一个 PR 验证「加依赖后仍能编译」，再叠功能。
- **双实作维护成本**：signaling/TURN/E2EE 为共用协定；client 分家无法避免，于 P6
  以旗标收敛、文件记录协定为单一真相。

## 6. 不做 / 暂不做

- App Clip 原生通话（维持 WebView）。
- 多人通话 / SFU（若未来需要，另案评估 Cloudflare Realtime SFU）。
- frame-level 媒体加密（P2P DTLS-SRTP 已是 E2EE，不需要）。
