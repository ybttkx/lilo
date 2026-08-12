# iOS App 安全 Session：保持登入 + 安全储存 + FaceID

> 状态：设计（自动登出调整已实作；Keychain/FaceID/金钥重取 待实作）
> 范围：**仅 iOS 原生 App**。所有行为以 `isNativeApp()`（web）与 bundle 判断（native）守卫，
> **纯 web 版完全不受影响**。

---

## 1. 需求（使用者确认版）

1. **隐藏背景自动登出设定**（iOS）。
2. **iOS 不做背景计时自动登出**，使用者保持登入；但**他处登入仍要踢掉本机**（保留单装置 force-logout）。
3. 从伺服器拉取的资料以**密文**安全储存在 iOS 适当空间，**不存明文**。
4. **每次重开重新从伺服器 fetch 金钥**（MK 不落地，只在记忆体）。
5. iOS 设定可选择**回到 App 的解锁方式**：**关闭 / FaceID / 感应 NFC 卡**（统一单选，避免冲突）。
6. 启用任一锁定后，已登入时**冷启动重开**与**从背景回前景**都需解锁；**失败则停在锁定画面可重试、不登出**。
7. 须使用 **iOS 安全储存机制**（Keychain / Secure Enclave / Data Protection）。

### 1.1 解锁方式（lock mode）

| 模式 | 条件 | 强度 | 备注 |
|------|------|------|------|
| `none` | 直接进入 | — | 预设 |
| `faceid` | LAContext 生物辨识 | 你是谁 + 装置 | 方便；不需实体卡 |
| `nfc` | 感应 NTAG424 卡片 | **你有什么**（实体卡）+ 每次新 CMAC + 伺服器验证 | 最强；回前景时感应即可，且 SDM 交换自然重取 `wrapped_mk` |

- **NFC 模式运作**：回前景/冷启动 → 跳系统 NFC 感应 → 取得 SDM URL → 后端 SDM 交换验证 CMAC → 解出 `account_digest` 与目前登入帐号比对；相符才解锁，不符/取消则停在锁定画面。
- **限制**：Core NFC 仅前景可发起、iPhone 7+ 才支援（`readingAvailable` 为 false 时该选项隐藏或退回 FaceID）。
- **冷启动 vs 回前景**：回前景时 MK 仍在记忆体，感应仅作「卡片在场」验证即解锁；冷启动 MK 已清，NFC 取回 `wrapped_mk` 后仍需 KEK（Keychain）或密码解封。

---

## 2. 现有金钥流程（研究结论）

- 登入：感应 NTAG424（`/api/v1/auth/sdm/exchange`）→ 回传 `wrapped_mk` + `account_token` + `account_digest`；
  再以密码（OPAQUE + argon2id）在本地**解封** MK（`unwrapMKWithPasswordArgon2id`）。
- MK 目前**仅记忆体**（`_MK_RAW`，`core/store.js`），登出 `clearSecrets`/`resetAll` 清除。
- `wrapped_mk` 只在 **SDM 交换（需卡）** 时回传；**没有任何用 token 取回 wrapped_mk 的端点**。
- `account_token`（`accounts.account_token` + hash，migration 0012）可认证 `devkeys/fetch`、`mk/update` 等端点。

→ 结论：要做「免感应卡 + FaceID 重新取金钥」，需**新增一个 token 认证的取金钥端点**，并在装置端保留解封用 KEK。

---

## 3. 目标安全模型

| 项目 | 储存位置 | 保护 |
|------|----------|------|
| MK（明文金钥） | **仅记忆体** | 不落地；每次开启重新取得 |
| `wrapped_mk`（密文） | **不落地**，每次开启向伺服器拉取 | 伺服器可撤销（删除即无法再取） |
| 解封 KEK（argon2id 导出） | **iOS Keychain** | `biometryCurrentSet` + `WhenUnlockedThisDeviceOnly`，Secure Enclave/FaceID 绑定 |
| `account_token` / `account_digest` | iOS Keychain | 同上 |
| 拉下来的资料（联络人/讯息等） | 原生加密档（Data Protection `.completeFileProtection`） | 静态为密文；MK 不落地故无法离线解密 |
| FaceID 启用偏好 | Keychain / UserDefaults | — |

安全性权衡（使用者已知悉并同意）：
- 重开不再需要**实体卡片**；安全性改为「装置 + FaceID + Keychain KEK + 伺服器可撤销」。
- 新的取金钥端点使「持 token 可取回 wrapped_mk」成立，但 **token 单独无用**——仍需装置上的 Keychain KEK（受 FaceID 保护）才能解封。

---

## 4. 流程

### 4.1 首次登入（感应卡 + 密码）
1. 既有流程取得 MK。
2. 由 argon2id KEK（解封 `wrapped_mk` 用）→ 经 bridge 存入 Keychain（FaceID 绑定）。
3. `account_token` / `account_digest` 存入 Keychain。
4. **不存** MK、不存密码。

### 4.2 重开 / 回前景（已登入 + 启用 FaceID）
1. 原生显示锁定遮罩盖住 WebView。
2. `LAContext` FaceID 验证；失败 → 停在锁定画面可重试（不登出）。
3. 成功 → 自 Keychain 取出 KEK + token。
4. web 经 bridge 取得 token → 呼叫**新端点** `POST /api/v1/mk/fetch`（token 认证）→ 取回 `wrapped_mk`（密文，不落地）。
5. 以 Keychain KEK 在记忆体解封 MK → 注水还原。
6. 移除锁定遮罩。

### 4.3 他处登入
- WS 侦测 stale session（409/StaleSession）→ `secureLogout` 踢掉本机（**保留**），并清除 Keychain（呼叫 bridge `clearSecureSession`）。

---

## 5. 需要的改动

### 5.1 后端（data-worker）
- **新端点** `POST /api/v1/mk/fetch`：以 `account_token`(+`account_digest`) 认证，回传 `accounts.wrapped_mk_json`。
  - 仅回传密文（伺服器无法解密）；遵守 E2E。
  - 速率限制 / 记录；帐号清除或他处登入后应使其失效（沿用既有 token 验证/撤销）。

### 5.2 原生（iOS，仅完整 App）
- `KeychainStore.swift`：存取 KEK / token / digest（`kSecAttrAccessControl` = `.biometryCurrentSet`、`kSecAttrAccessible` = `.whenUnlockedThisDeviceOnly`）。
- `BiometricGate.swift`：`LAContext` FaceID；锁定遮罩 view 盖住 WebView，冷启动 + `applicationWillEnterForeground` 触发；失败可重试不登出。
- `SecureFileStore.swift`：资料密文落地（Data Protection `.completeFileProtection`）。
- 设定画面：启用 FaceID 开关（偏好存 Keychain/UserDefaults）。

### 5.3 Bridge
- JS → 原生：`secureStore`(kek/token/digest)、`secureLoad`、`clearSecureSession`、`biometricUnlock`、`setFaceIDEnabled`、`persistData`/`loadData`（密文）。
- 原生 → JS：`secureSessionLoaded`、`biometricResult`、`faceIDSettingChanged`。

### 5.4 Web（仅 `isNativeApp()`，web 版不变）
- 隐藏背景自动登出设定 ✅（settings-modal）。
- 停用背景计时登出 ✅（app-mobile `handleBackgroundAutoLogout`）；保留他处登入踢线 ✅。
- 登入成功后把 KEK/token 经 bridge 存入 Keychain；金钥/资料持久化改走原生。
- 开启时：若 Keychain 有 session，跳过 SDM 交换 → `mk/fetch` 取 wrapped_mk → 解封注水。
- 登出：呼叫 `clearSecureSession`。

### 5.5 文件
- `CLAUDE.md`：新增「App 模式安全 session」例外说明（对「本地零持久化／登出清除」的 App 模式调整与安全模型）。
- `ios/README.md`：bridge 表、FaceID/安全储存段落。

---

## 6. 分阶段

| 阶段 | 内容 | 状态 |
|------|------|------|
| S0 | iOS 关背景计时登出 + 隐藏设定（保留他处踢线） | ✅ 已实作 |
| S1 | 原生 Keychain + AppLock（FaceID/NFC 锁定遮罩）+ 设定面（none/faceid/nfc） | ✅ 已实作 |
| S2 | Bridge：secure-session 协定 + 动作/事件串接（含 NFC 解锁验证 round-trip） | ✅ 已实作 |
| S3 | 后端 `mk/fetch` 端点 | ✅ 已实作 |
| S4 | Web：NFC 解锁唯读验证、锁定设定入口、store/clear 助手 | ✅ 已实作（锁定闸门）；⏳ 冷启动金钥重取 + 登入存 KEK 待接 |
| S5 | 文件 + 实机验证（FaceID/NFC 解锁、冷启动取金钥、他处踢线清 Keychain） | ⏳ |

> **本回合范围**：锁定闸门（FaceID + NFC，回前景/App 未被杀情境）已端到端可运作；
> **尚待**：冷启动「secureLoad → /api/v1/mk/fetch → 解封 MK → 注水」与「登入成功存 KEK 到 Keychain」
> 需接入 `login-ui.js` 启动流程（安全敏感、需实机验证），以及实机测试 FaceID/NFC。

---

## 7. 待确认 / 风险
- **`mk/fetch` 端点契约**：认证仅 `account_token` 是否足够？是否要绑 device_id / 加 HMAC？（影响后端安全）
- WKWebView 载入远端 web → 所有 Keychain/资料持久化都须跨 bridge，注意非同步时序与失败回退。
- 冷启动「FaceID → 取 KEK → fetch wrapped_mk → 解封注水」端到端时序需实机验证。
- App Clip 不适用（无 FaceID/Keychain session 流程）。
