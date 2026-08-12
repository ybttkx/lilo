# SENTRY Messenger — iOS

原生 iOS 外壳，以 `WKWebView` 包装既有 web messenger，并以 **NTAG424** 卡片
感应作为登入入口。专案由 [XcodeGen](https://github.com/yonaskolb/XcodeGen)
依 `project.yml` 产生，`.xcodeproj` 不进版控。

## 需求

- Xcode 15+
- XcodeGen：`brew install xcodegen`
- 实机测试（NFC 在模拟器无法使用）

## 产生并开启专案

```bash
cd ios
xcodegen generate
open SentryMessenger.xcodeproj
```

之后修改 `project.yml`（新增档案/设定）后，重新执行 `xcodegen generate`。

## 两种登入入口

### 1) App 内 NFC 登入
- 启动后进入原生 `LoginView`，点「感应卡片登入」→ 系统 NFC 感应 UI 弹出。
  画面采用品牌 Logo（`Assets.xcassets/LogoMark`，向量 template 染白）与深色渐层
  背景、青→靛渐层按钮，视觉对齐 web 登入页（`web/src/pages/login.html`）。
- 读取 NTAG424 的 NDEF URI（SDM 每次感应产生新的 `PICCData`/`CMAC`），
  验证网域于 `AppConfig.allowedTagHosts` 白名单内后，载入该动态 URL，由
  web/后端（data-worker 的 NTAG424 SDM 验证）完成登入。
- web 端若要在「登入按钮」直接触发原生感应，可呼叫：
  ```js
  window.webkit.messageHandlers.sentryNative.postMessage({ action: 'scanNFC' });
  ```
  成功后原生会把 web view 导向动态 URL，并回呼
  `window.SentryNative.onEvent('nfcResult', { url })`。

> **冷启动直接登入**：若在 App 外点到 NTAG424 的 universal link（https），系统会
> 以 `NSUserActivityTypeBrowsingWeb` 唤起 App，`SessionRouter` 验证网域后直接载入
> 该动态 URL，跳过原生登入画面。需设定 `applinks:` associated domain 与 AASA。

### 2) App Clip
- `SentryMessengerClip` target（bundle id `red.sentry.messenger.Clip`）。
  NTAG424 感应可在「未安装完整 App」的装置上唤起 App Clip，URL 以
  `NSUserActivityTypeBrowsingWeb` 进入后经 `SessionRouter` 载入。
- **AASA**：`web/functions/.well-known/apple-app-site-association.ts`（与 root 版）
  已加入 `appclips` 与 `applinks`，appID `HW8N8C46HG.red.sentry.messenger(.Clip)`。
- **引导安装**：`ClipInstallPrompt` 以 `SKOverlay` 邀请安装完整 App（仅 App Store
  发布时生效）。
- **帐号接力**：App Group `group.red.sentry.app.SENTRY-Messenger` + `SharedStore`
  传递非敏感旗标；敏感 token 不落地，由完整 App 重新登入（或日后改用 Keychain
  access group）。
- **通话音讯**：Clip 无 CallKit，改由 `NativeBridge` 直接设定 `AVAudioSession`
  （`playAndRecord` + `voiceChat`/`videoChat`），并于接通时回抛 `audioReady` 让 web
  （重）启动媒体——否则 App↔Clip 通话会没声音、视讯单向。
- **来电卡**：Clip 无 CallKit，`callIncoming` 时 `NativeBridge` 自行回抛
  `incomingCallPresentation`，让 web 显示自家漂浮来电卡（否则 Clip 收到来电却不显示
  接听/拒接 UI）。
- 待办：App Store Connect 的 App Clip 预设/进阶体验 URL 设定、ephemeral 通知。

## JS ↔ 原生桥接（`NativeBridge`）

JS → 原生：`window.webkit.messageHandlers.sentryNative.postMessage({ action, payload })`

| action        | 说明                                  |
|---------------|---------------------------------------|
| `ready`       | web 启动完成（保留）                   |
| `scanNFC`     | 触发 NTAG424 感应登入                  |
| `registerPush`| 要求注册 APNs 推播（显示权限询问）     |
| `haptic`      | 触觉回馈（payload.style: light…rigid） |
| `share`       | 系统分享（payload.text / payload.url） |
| `callIncoming`| 来电 → CallKit 显示系统来电 UI（payload: callId, kind, peerName） |
| `callStarted` | 拨出 → CallKit 登录通话（payload: callId, kind, peerName） |
| `callConnected`| 通话接通（payload: callId）          |
| `callStateChanged`| 状态变更（payload: callId, muted） |
| `callEnded`   | 通话结束（payload: callId, reason）    |
| `setAudioRoute`| 切换扩音/听筒（payload: `speaker: true/false`）；web 在 iOS 无法控制路由，故原生代为覆写 |
| `playSound`   | 原生播放内建音效（payload: `file` 基底档名含副档名、`loop`）；取代 WKWebView 的 HTML5/WebAudio |
| `stopSound`   | 停止指定音效（payload: `file`） |
| `stopAllSounds`| 停止所有音效 |
| `secureStore` | 存入 Keychain（payload: kek, account_token, account_digest） |
| `secureLoad`  | 解锁后读出 session（回 `secureSessionLoaded`） |
| `clearSecureSession`| 清除 Keychain session（登出/被踢） |
| `getLockMode` / `setLockMode` | 取得/设定锁定模式（none/faceid/nfc，回 `lockMode`） |
| `openLockSettings` | 开启原生锁定设定面 |
| `lockNow`     | 立即上锁                              |
| `nfcUnlockResult` | NFC 解锁验证结果（payload: ok）      |

原生 → JS：呼叫 `window.SentryNative.onEvent(name, data)`

| event       | data                          |
|-------------|-------------------------------|
| `nfcResult` | `{ url }`                     |
| `nfcError`  | `{ message, code }` — code: `unavailable` / `no_url` / `invalid_host` / `cancelled` / `system` |
| `pushToken` | `{ token, platform: 'ios' }`  |
| `voipToken` | `{ token, platform: 'ios', environment }` — PushKit VoIP token；`environment` 为 `sandbox`/`production`（dev 签章为 sandbox），web 上报 `/d1/push/voip/subscribe`，后端据此选对应 APNs gateway |
| `callAnswered`    | `{ callId }` — 使用者于系统来电 UI 按接听 |
| `callEndedByUser` | `{ callId }` — 使用者于系统 UI 按结束/拒接 |
| `callMuteToggled` | `{ callId, muted }` — 系统 UI 静音切换   |
| `audioRouteChanged` | `{ speaker }` — 目前是否为扩音（系统路由变更/切换时回报，同步通话 UI 喇叭钮） |
| `audioReady`      | `{ callId }` — CallKit 启用音讯 session |
| `incomingCallPresentation` | `{ callId, mode: 'in-app' }` — 前景来电未走 CallKit，通知 web 显示自家漂浮来电卡（否则前景来电两边都不显示、无法接听） |
| `secureSessionLoaded` | `{ hasSession, account_token?, account_digest?, kek? }` — 解锁后送出 |
| `lockMode`        | `{ mode }` — 目前锁定模式 |
| `nfcUnlockScanned`| `{ url }` — NFC 解锁感应到卡片，web 验证后回 `nfcUnlockResult` |

## 外壳行为（WebView）

- **导航白名单**：仅 `AppConfig.allowedNavigationHosts`（messenger 网域）的主框架
  导航留在 App 内；其他外部连结以 `SFSafariViewController` 开启，`tel:`/`mailto:`
  等系统 scheme 交给 OS。子资源/iframe（媒体、TURN）一律允许。
- **WebRTC 权限**：第一方网域的相机/麦克风请求（`requestMediaCapturePermissionFor`）
  自动授权，避免双重权限询问。
- **本地网路（WebRTC ICE）**：WKWebView 内 WebRTC 收集 host/mDNS ICE 候选需要 iOS
  「本地网路」权限，故 Info.plist 宣告 `NSLocalNetworkUsageDescription`（App 与 Clip
  皆有）。缺少时候选会为 0、通话无法建立（浏览器无此限制故 web 版正常）。
- **通话原生整合（CallKit，P1）**：通话/视讯媒体仍在 WKWebView 内以 WebRTC 执行，
  原生层以 `CallKitController`（`CXProvider`/`CXCallController`）镜射通话状态到系统：
  拨出/来电显示系统通话 UI、锁屏接听、静音同步；系统来电 UI 显示 App 图示
  （`CXProviderConfiguration.iconTemplateImageData`，以 `LogoMark` 向量 template 渲染）。web 端 `native-call-bridge.js` 于通话
  生命周期透过 bridge 通知原生（`callIncoming`/`callStarted`/…），并监听 CallKit 动作
  （`callAnswered`/`callEndedByUser`/`callMuteToggled`）回灌既有 accept/hangup/mute 流程。
- **前景/背景来电分流**：依大众习惯，**App 前景**收到来电只显示 web 的漂浮来电卡，
  **不**跳系统 CallKit banner（`reportIncoming` 以 `UIApplication.applicationState == .active`
  判断前景则改 stash）；使用者**接通当下**才把通话以 active 注册给 CallKit
  （`reportConnected` → `reportOutgoing`），让背景续通由 CallKit 接手。**背景/锁屏**
  则由 VoIP push 唤醒、走完整系统来电 UI（不变）。
- **背景续通（P0）**：`UIBackgroundModes` 加入 `audio`，`AudioSessionManager` 将
  `AVAudioSession` 设为 `playAndRecord` + `voiceChat`/`videoChat`，使通话切背景/锁屏
  不中断。
- **PushKit 唤醒（P2）**：`UIBackgroundModes` 加入 `voip`；`VoipPushService`
  （`PKPushRegistry`，仅完整 App，App Clip 不支援）注册 VoIP token 并在收到 push 时
  **同步**以 `CallKitController.shared` 报来电。后端在被叫离线时，于 `call-invite`
  改发 VoIP push（`apns.js sendVoip` → `voip_tokens` → topic `<bundleId>.voip`）。
  冷启动接听会在 web 就绪后重放（`pendingAnsweredCallId`）。
  > **待实机验证（PoC）**：WKWebView 内 WebRTC 音讯与 CallKit 主导的 `AVAudioSession`
  > 之协调需在实机确认；冷启动「VoIP push → 接听 → web 连线完成媒体」端到端时序亦需
  > 实机验证。详见 `docs/native-calls-plan.md`。
  > **原生媒体（mid-term，P1 已实作、旗标关）**：通话媒体层可由 WKWebView 内 WebRTC
  > 改为原生 WebRTC（`Calls/CallPeerConnection` + `NativeCallController` orchestrator
  > ＋ `RTCAudioSession` manual audio ＋ CallKit 音讯闸门），沿用既有 signaling（web
  > 帐号 WS）/TURN/E2EE（DTLS-SRTP）。web 端 `calls/native-media-bridge.js` 在
  > `window.USE_NATIVE_CALLS=true` 时把 SDP/mute/teardown 交给原生。以 feature flag
  > `UseNativeCalls`（Info.plist，预设 `false`）控制，关闭时完全走现有 WebView 路线。
  > 解决 WKWebView↔CallKit `AVAudioSession` 互抢（前景通话无声）的根因。分阶段（P1
  > 语音 ✅／P2 视讯／P3 原生 UI／P4 背景）与 signaling 放置决策见
  > `docs/native-webrtc-migration-plan.md`。**待实机验证后才开旗标。**
  > **需求**：Apple 付费帐号、Push Notifications 能力（含 VoIP）、`<bundleId>.voip`
  > APNs topic，以及后端 `APNS_*` 环境变数。
  > **原生帐号 WebSocket（Option B，B1 已实作、旗标关）**：帐号 WS 的位元组传输可由
  > WebKit 移到原生 `URLSession`（`Net/AccountSocketService`），web 端以
  > `NativeWebSocket` shim 模拟 `WebSocket` 介面，`ws-integration.js` 仅换建构一行；
  > auth/心跳/重连逻辑不变。bridge 动作 `wsOpen/wsSend/wsClose`、事件 `wsEvent`。
  > 旗标 `UseNativeAccountSocket`（Info.plist，预设 `false`）。动机：后端帐号层**单一
  > 活跃连线**，原生另开平行 WS 会踢掉 WebView 连线，故由原生拥有唯一连线；背景自主
  > （token/心跳/重连入原生）为 B2。详见 migration plan §2.1。
- **档案上传**：`<input type=file>` 由 WKWebView 原生支援（相机/相簿需 Info.plist
  权限字串，已具备）。
- **其他**：pull-to-refresh、载入错误重试、`target=_blank` 依白名单内外分流、
  键盘互动式收起。

## 推播（APNs）

iOS 的 WKWebView **不支援 Web Push**，因此原生 App 走 **APNs**：

1. web 呼叫 bridge `registerPush` → 原生显示权限询问并向 APNs 注册。
2. 取得 device token 后，原生以 `pushToken` 事件回抛给 web（`{ token, platform: 'ios',
   previewPublicKey }`）。`previewPublicKey` 为本机推播预览公钥（见下）。
3. web/后端需把此 APNs token（与 `previewPublicKey`）与帐号 `digest` 绑定储存。
4. 点击通知：payload 的 `aps` 之外可带第一方 `url`，原生会就地导航既有 web view
   到该 URL（深连结到对话），不重置 shell。

### E2E 推播预览（Notification Service Extension）

讯息内容为 E2E，后端看不到明文，故 APNs 预设只送通用标题「SENTRY MESSENGER」。
`SentryMessengerNotify`（Notification Service Extension）在背景/锁屏/被杀时**原生解密**
推播预览，显示真正的寄件者与内文——这是 WKWebView（App 没在跑）做不到的。

- **金钥**：本机 P-256 推播预览**金钥对**由原生 `PushPreviewKey` 产生、私钥**不出原生**，
  存于**共享 Keychain group**（`$(AppIdentifierPrefix)red.sentry.shared`）；公钥经
  `pushToken` 事件交 web 注册（`/d1/push/apns/subscribe` 的 `previewPublicKey`）。
- **密文**：寄件者以收件装置公钥加密 `{title,body,msgType}`（P-256 ECDH + HKDF-SHA256 +
  AES-256-GCM，格式同 web `crypto/push-preview.js`），后端仅中继 `encrypted_preview` 密文。
- **NSE 触发**：后端在带 `encrypted_preview` 时设 `aps.mutable-content=1`；NSE 以 CryptoKit
  解密、替换通知标题/内文，失败则维持通用提示。
- **保护等级**：预览私钥用 `afterFirstUnlockThisDeviceOnly`（锁屏到达的推播也能解）。
  此钥**仅能解预览**（寄件者名＋短文），**解不了讯息内容、碰不到 MK/KEK**（后者维持
  `whenUnlockedThisDeviceOnly`），属窄范围、可接受的放宽。登出时 `PushPreviewKey.clear()` 清除。
- 需求：App ID 启用 **Keychain Sharing**（group `red.sentry.shared`）；NSE target 已含。

后端已具备 APNs sender（`data-worker/src/apns.js`，APNs key/p8、topic = bundle id）
与 `apns_tokens` 储存/发送路径；`apns_tokens.preview_public_key`（migration 0023）支援
上述 E2E 推播预览。`/d1/push/preview-keys` 会 union web-push 与 APNs 装置的预览公钥。

> entitlement `aps-environment` 上架/TestFlight 请改为 `production`。

## 需在 Apple Developer 启用的能力（Capabilities）

- **Near Field Communication Tag Reading**（NFC，NDEF）
- **Push Notifications**（如需推播；entitlement 内 `aps-environment` 上架请改 `production`）
- **Associated Domains**（universal links / App Clip）
- **App Clips**（完整 App 嵌入 Clip）
- **App Groups**（`group.red.sentry.app.SENTRY-Messenger`，Clip ↔ App 接力）

> Bundle ID：App `red.sentry.messenger`、Clip `…​.Clip`；Team `HW8N8C46HG`
> （与线上 AASA 一致）。

> 设定团队签章：在 `project.yml` 的 `settings.base.DEVELOPMENT_TEAM` 填入
> Team ID，或于 Xcode 的 Signing & Capabilities 选择团队。

## 上架

详见 [`RELEASE.md`](./RELEASE.md)：Capabilities、签章、AASA 验证、App Store Connect
App Clip 体验、隐私问卷等。Privacy manifest（`PrivacyInfo.xcprivacy`）已随 app 与
clip 一并打包（不追踪；UserDefaults 理由 CA92.1）。

## 内嵌 web bundle（离线外壳，旗标控制）

完整 App 可改成把 web 编进 App、用自订 scheme 从本地载入（离线可开、秒开），
App Clip 则因容量限制维持远端载入。

- **开关**：Info.plist `UseBundledWeb`（预设 `false` = 远端载入既有行为）。
  device 验证通过后改 `true`。
- **产生 bundle**：`ios/scripts/bundle-web.sh`（跑 `web/build.mjs` 后把 `web/dist`
  复制到 `ios/WebApp/`，以 folder reference 打包）。release / 内嵌 build 前执行。
- **本地服务**：`BundledWebSchemeHandler` 以 `sentry-app://app/…` serve `WebApp/`。
- **API 位址**：原生在 documentStart 注入 `window.API_ORIGIN = AppConfig.apiOrigin`
  （Info.plist `ApiOrigin`）。web 的 http 与 WS 层已支援以此为绝对后端网址。
- **后端 CORS**：`CORS_ORIGINS` 已加入 `sentry-app://app`（实机请确认实际 Origin
  字串，必要时调整）。
- **NFC 登入**：内嵌模式下，扫到的 NTAG424 https 连结会被映射到
  `sentry-app://app/<entry>?<原 query>`，由内嵌 web 以 `apiOrigin` 完成 SDM 登入。

> ⚠️ 内嵌的执行期行为（载入、API/WS、SDM 登入、相机）无法由 CI 编译验证，
> 切换 `UseBundledWeb=true` 前请务必实机测试。完整离线「讯息」另需本地加密储存
> 与同步（后续工程）。

## 原生背景媒体下载（Tier 2，旗标控制）

附件加解密维持 web（per-file AES-GCM），但**位元组传输**可交原生**背景** `URLSession`，
让下载在 App 被 suspend/关闭后仍续传完成。

- **开关**：Info.plist `UseNativeMediaDownload`（预设 `false`）；关时走原本 web 下载。
- **范围**：目前仅**单次下载**路径（`media.js downloadAndDecrypt`）；分块/视讯串流维持 web。
- **流程**：web 取得 presigned GET URL → 原生 `BackgroundDownloadService` 以背景 session
  下载密文到 `<caches>/sentrydl/<id>` → 经 `sentry-dl://file/<id>` 自订 scheme 把密文交回
  web（**不走 base64 bridge**）→ web 解密如常。任何失败（旗标关、scheme fetch 被挡、
  下载错误）皆 **fallback** 回 web 下载。
- **回灌机制风险**：跨来源（https 页面）`fetch` 自订 scheme 能否成功需**实机验证**；
  `MediaDownloadSchemeHandler` 回 `Access-Control-Allow-Origin: *`，但行为依 WKWebView 版本。
- bridge 动作 `bgDownload`/`bgDownloadClear`，事件 `bgDownloadDone`。`AppDelegate`
  以 `handleEventsForBackgroundURLSession` 处理背景唤醒。

> ⚠️ 上传与视讯串流的背景化与分块/bridge 架构冲突（大档位元组无法过 bridge），暂不纳入；
> 见评估 Tier 2 说明。

## 原生加密本地快取（Tier 3，旗标控制）

完整 App 可把**后端回传的密文**快取于原生 Data Protection 储存，供**离线读取／加速启动**；
解密仍在记忆体（E2EE 不变），**仅密文落地、登出清除**。属「本地零持久化」之窄范围 iOS 例外
（见 `CLAUDE.md`）。

- **开关**：Info.plist `UseNativeLocalCache`（预设 `false`）。
- **储存**：`LocalCacheService` 写 `<App Support>/sentrycache/`，`.completeFileProtection`。
- **第一个接入点（分阶）**：contact-secrets 备份（最大单笔注水）采 **network-first、离线
  fallback 快取**；线上行为不变、离线可读。后续可扩到逐对话讯息，并评估 cache-first 秒开。
- bridge 动作 `cacheGet`/`cachePut`/`cacheDelete`/`cacheClear`，事件 `cacheValue`；登出
  于 `clearAllBrowserStorage` 呼叫 `cacheClear`。

> ⚠️ 持久化行为需实机验证（离线启动、登出清除、Data Protection 锁定行为）。

## 设定载入网址

`Info.plist` 的 `WebBaseURL` 控制要载入的 web 站台（预设
`https://app.message.sentry.red`，与 NTAG424 标签／App Clip／AASA 同一 host）。
可为 UAT 另建 scheme/configuration 覆写。`ApiOrigin`（bundled 模式的后端）预设亦为
`https://app.message.sentry.red`。

## 目录结构

```
ios/
├── project.yml                    # XcodeGen 专案定义
├── SentryMessenger/
│   ├── App/                       # 完整 App 专用（@main、AppDelegate、RootView）
│   ├── Shared/                    # App 与 Clip 共用（WebView、NFC、bridge、login）
│   └── Resources/                 # Info.plist、entitlements、Assets
└── SentryMessengerClip/           # App Clip（部分）
    ├── ClipApp.swift
    └── Resources/
```
