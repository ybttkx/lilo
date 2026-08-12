# Security Assumptions & Out of Scope

> 基于 repo 程式码实际扫描。明确区分「系统承诺防护」与「系统不承诺防护」。

## 核心安全假设

### 1. 客户端执行环境可信

- **假设**：使用者的浏览器和作业系统未被植入恶意软体
- **依据**：所有金钥材料仅存于客户端记忆体（`store.js` `_MK_RAW`, `_DEVICE_PRIV`）。若执行环境被入侵，记忆体中的金钥可被直接读取，E2EE 失去意义
- **位置**：`web/src/app/core/store.js:29-30`

### 2. Web Crypto API 和 `crypto.getRandomValues()` 安全

- **假设**：浏览器提供的密码学 API 正确实作且随机数生成器有足够熵
- **依据**：所有金钥生成依赖 `crypto.getRandomValues()`（IV、salt、nonce）；AES-GCM 加解密使用 Web Crypto API
- **位置**：`shared/crypto/dr.js`（IV 生成）、`app/crypto/kdf.js`（salt 生成）

### 3. TweetNaCl.js 实作正确

- **假设**：`nacl-fast.min.js` 正确实作 Ed25519 和 X25519
- **依据**：X3DH 和 Double Ratchet 的 Diffie-Hellman 操作使用 TweetNaCl
- **位置**：`web/src/libs/nacl-fast.min.js`、`shared/crypto/nacl.js`
- **风险**：JavaScript 密码学实作通常比 native 实作更易受 side-channel 攻击

### 4. TLS 1.3 正确实作且未被降级

- **假设**：HTTPS/WSS 连线使用 TLS 1.3，Cloudflare Edge 不进行降级
- **依据**：所有 API 通讯和 WebSocket 通过 Cloudflare CDN
- **位置**：`web/src/_headers`（HSTS 设定）

### 5. Cloudflare 基础设施可信（在 metadata 层级）

- **假设**：Cloudflare 不主动篡改 Worker 程式码或 D1/R2/KV 资料
- **依据**：系统部署在 Cloudflare Pages + Workers 上，Cloudflare 作为基础设施提供者
- **重要限制**：此为对第三方的信任依赖，非密码学保证

### 6. OPAQUE (opaque-ts) 和 Argon2 (argon2-browser) 实作正确

- **假设**：Cloudflare 维护的 `@cloudflare/opaque-ts@0.7.5` 和 `argon2-browser@1.18.0` 正确实作相应协议
- **依据**：SRI 杂凑验证已用于 CDN 载入（`shared/utils/cdn-integrity.js`）
- **位置**：`features/opaque.js`（dynamic import with SRI）

### 7. NFC 硬体安全元件 (NTAG424 DNA) 未被破解

- **假设**：NXP NTAG424 DNA 的 CMAC 和 SDM 机制提供正确的身份证明
- **依据**：系统使用 NFC 标签作为身份绑定的物理因子
- **位置**：`features/sdm.js`、`data-worker/src/worker.js`（SDM 验证）

## 系统不承诺解决的问题

### 1. 终端已被植入（Endpoint Compromise）

若使用者装置已安装键盘记录器、萤幕录制工具或 root-level 恶意软体，系统无法保护：
- 记忆体中的金钥
- 输入的密码
- 解密后的讯息
- 萤幕上显示的内容

### 2. 萤幕录影/截图

系统未实作：
- 萤幕截图侦测或阻止
- DRM 保护
- 防翻拍机制

### 3. 作业系统层 Compromise

若 OS 核心被入侵：
- 浏览器沙箱可被绕过
- 记忆体可被直接读取
- 网路流量可在 TLS 终止前/后被拦截

### 4. 使用者操作失误

系统不防护使用者主动操作导致的安全问题：
- 将连结或密码分享给不信任的人
- 使用弱密码（系统有 Argon2id 但无密码强度检查 — ⚠️ 待确认）
- 在不安全的网路环境中使用（但 TLS 提供传输保护）

### 5. 第三方基础设施风险

| 第三方 | 风险 | 缓解 |
|--------|------|------|
| Cloudflare Pages | 静态资产篡改 | ⚠️ 无客户端 integrity check |
| Cloudflare Workers | Worker 记忆体存取 | E2EE 设计：Worker 仅见密文 |
| Cloudflare D1 | 资料库存取 | 仅储存密文和 metadata |
| Cloudflare R2 | 物件储存存取 | 仅储存加密 chunks |
| Cloudflare TURN | 媒体流观察 | InsertableStreams E2EE |
| CDN (esm.sh, jsdelivr) | 供应链攻击 | SRI hash 验证 |

### 6. 开发/Debug 模式风险

- ✅ `web/src/app/ui/debug-page.js` — Debug 页面：生产环境透过 `ENABLE_DEBUG_PAGES` 环境变数回传 404，已修复
- ✅ `web/src/app/ui/mobile/debug-flags.js` — Debug 开关：生产环境建置时透过 `__PRODUCTION__` flag 强制关闭所有 switches
- ✅ `web/src/app/features/sdm-sim.js` — NFC 标签模拟器：依赖 debug-page 入口，随 debug 页面一同封锁
- ✅ `web/src/pages/debug.html` — Debug HTML 页面：双层防护（环境变数 + IP 白名单）
- ✅ 后端 debug endpoints（`/auth/sdm/debug-kit`、`/auth/opaque/debug`）：透过 `ENABLE_DEBUG_ENDPOINTS` 环境变数控制，生产环境回传 404
- ⚠️ 部署提醒：UAT Cloudflare Pages 环境需设定 `ENABLE_DEBUG_PAGES=true`（Dashboard → Settings → Environment variables）

### 7. Traffic Analysis（流量分析）

系统未实作：
- 讯息 padding（统一讯息大小）
- Cover traffic（噪音流量）
- Timing obfuscation（时间混淆）

因此，网路观察者可推知：
- 通讯双方身份（基于 IP 和连线模式）
- 通讯频率和时间
- 讯息大致大小
- 是否进行通话（WebRTC 流量模式不同）

### 8. 伺服器主动攻击（Active Server Adversary）

系统对伺服器的防护为「诚实但好奇」（honest-but-curious）模型。系统**不**完全防护伺服器主动攻击：
- ✅ 伺服器可替换 Prekey Bundle 进行 MITM — 已实作 TOFU + Safety Number 验证（首次仍信任伺服器）
- 伺服器可选择性不转发讯息（DoS）
- 伺服器可观察所有 metadata
- 伺服器可伪造 `ephemeral-extended` 等控制讯息

### 9. 多装置安全同步

- ⚠️ 目前系统假设**单帐号单装置**（`docs/messages-flow-spec.md:15-17`）
- Contact secrets 快照备份允许某种程度的多装置支援，但 DR session 状态不跨装置同步
- 新装置需要重新建立所有 DR session

### 10. 密码恢复

- **无密码恢复机制**：若使用者忘记密码且无法进行 NFC 认证，帐号将无法存取
- MK 用密码衍生的 KEK 保护；密码遗失 = MK 遗失 = 所有金钥遗失
- 这是零知识设计的固有限制
