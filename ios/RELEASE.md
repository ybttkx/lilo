# 上架检查清单（App Store / TestFlight）

> CI（macOS）只验证**编译**。下列步骤需在 macOS + Apple Developer 帐号完成，
> 多数无法由 CI 代劳（需签章凭证与 App Store Connect 设定）。

## 1. Apple Developer Portal
- App ID：`red.sentry.messenger`、App Clip ID：`…​.Clip`（Team `HW8N8C46HG`）。
- 启用 Capabilities：
  - Near Field Communication Tag Reading（NDEF）
  - Push Notifications
  - Associated Domains
  - App Groups（`group.red.sentry.app.SENTRY-Messenger`）
  - App Clips（完整 App）
- 建立 APNs 金钥（.p8）供后端发送（topic = bundle id）。

## 2. 签章
- Xcode Signing & Capabilities 选择 Team `HW8N8C46HG`（已写入 `project.yml`）。
- `aps-environment` 上架/TestFlight 改为 `production`（见 entitlements）。

## 3. Associated Domains / AASA
- AASA 由 `web/functions/(.well-known/)apple-app-site-association.ts` 提供，含
  `applinks` 与 `appclips`。
- 部署后验证：`curl -sSL https://app.message.sentry.red/.well-known/apple-app-site-association`
  应回传含上述 appID 的 JSON（`content-type: application/json`，无重导）。

## 4. App Store Connect
- 建立 App 纪录（bundle id 对齐）。
- App Clip：设定预设体验（Default App Clip Experience）与**进阶体验** URL
  （NTAG424 连结网域），上传 App Clip Card 图。
- 隐私问卷：对应 `PrivacyInfo.xcprivacy`（本 App 不追踪；UserDefaults 理由 CA92.1）。
- Export Compliance：`ITSAppUsesNonExemptEncryption = false`（Info.plist 已设）。

## 5. 建置与上传
```bash
cd ios
xcodegen generate
xcodebuild -project SentryMessenger.xcodeproj -scheme SentryMessenger \
  -configuration Release -sdk iphoneos -archivePath build/SentryMessenger.xcarchive archive
xcodebuild -exportArchive -archivePath build/SentryMessenger.xcarchive \
  -exportOptionsPlist ExportOptions.plist -exportPath build/export
```
（`ExportOptions.plist` 依团队签章方式自行建立；CI 免签章仅供编译验证。）

## 6. 待办（需后端配合）
- APNs sender：data-worker 新增 APNs 发送与 token 储存（见 `ios/README.md` 推播章节）。
- App Clip 进阶体验 URL 与 AASA 对应的实际 NTAG424 连结格式确认。

## 7. 实机测试重点（CI 无法涵盖）
- NTAG424 感应登入（App 内按钮 / App 外连结冷启动 / App Clip 唤起）。
- WebRTC 语音/视讯（相机麦克风权限）、档案/相机上传。
- 推播注册、通知点击深连结。
