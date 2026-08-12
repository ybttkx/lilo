# Audit Readiness Assessment

> 基于 repo 程式码扫描。评估各模组的第三方安全审计准备度。

## 1. 整体评估

| 面向 | 评分 | 说明 |
|------|------|------|
| 文件完备度 | 🟡 中等 | README 完整但无正式安全规格文件；本文件集为首次系统化安全文件 |
| 程式码可审计性 | 🟢 良好 | 模组化结构清晰，加密逻辑集中在 `shared/crypto/` |
| 测试覆盖度 | 🟡 中等 | ⚠️ 需确认 crypto 模组的单元测试覆盖率 |
| 安全政策明确性 | 🟢 良好 | `dr.js` 开头有明确安全政策宣告（无 fallback、无降级） |
| 依赖管理 | 🟢 良好 | CDN 载入使用 SRI 验证（OPAQUE、Argon2id）；密码学原语已迁移至经审计的 libsodium |
| 威胁模型 | 🟢 良好 | 本文件集已建立（`threat-model.md`） |

## 2. 模组级审计准备度

### 2.1 最高优先 — 核心密码学

| 模组 | 档案 | 行数 | 准备度 | 审计建议 |
|------|------|------|--------|----------|
| Double Ratchet | `shared/crypto/dr.js` | ~1166 | 🟢 | 自订实作，需完整审计。特别关注 send-side ratchet 停用（Lines 357-364）和 skipped keys 管理 |
| AEAD Envelope | `shared/crypto/aead.js` | ~164 | 🟢 | 封装层，需确认 info tag 白名单完整性 |
| Ed25519↔X25519 | `shared/crypto/ed2curve.js` | ~43 | ✅ | ~~自订 field arithmetic~~ 已替换为 `libsodium-wrappers-sumo` 内建 `crypto_sign_ed25519_pk_to_curve25519()`（经审计），仅剩薄封装层 |
| X3DH Prekeys | `shared/crypto/prekeys.js` | ~115 | 🟢 | 相对简单，需确认 OPK 消耗逻辑 |
| Argon2id KDF | `app/crypto/kdf.js` | ~89 | 🟢 | 封装第三方库，需确认参数选择合理性 |

### 2.2 高优先 — 安全关键流程

| 模组 | 档案 | 行数 | 准备度 | 审计建议 |
|------|------|------|--------|----------|
| OPAQUE 整合 | `features/opaque.js` | ~70 | 🟢 | 与 opaque-ts 的整合逻辑 |
| Login Flow | `features/login-flow.js` | ~636 | 🟡 | 复杂流程，需追踪金钥材料在各步骤的处理 |
| Message Key Vault | `features/message-key-vault.js` | ~682 | 🟡 | Vault 加密方式、自我修复逻辑需审计 |
| Chunked Upload | `features/chunked-upload.js` | ~1100 | 🟡 | Per-chunk 加密、manifest 格式需审计 |
| Chunked Download | `features/chunked-download.js` | ~281 | 🟢 | 相对简单的解密流程 |

### 2.3 中优先 — 通讯安全

| 模组 | 档案 | 行数 | 准备度 | 审计建议 |
|------|------|------|--------|----------|
| Call Key Manager | `features/calls/key-manager.js` | ~452 | 🟡 | 自订金钥衍生和 epoch 管理 |
| Call Media Session | `features/calls/media-session.js` | ~1100 | 🟡 | WebRTC 设定、ICE candidate 处理 |
| WebSocket Auth | `data-worker/src/account-ws.js` | ~50KB | 🟢 | JWT 验证已迁移至 `jose` 套件（经审计），stale session 防护 |
| Server API | `data-worker/src/worker.js` | Large | 🟡 | 所有 API endpoint 的输入验证和授权 |

### 2.4 低优先 — 辅助模组

| 模组 | 档案 | 准备度 | 审计建议 |
|------|------|--------|----------|
| Invite Dropbox | `app/crypto/invite-dropbox.js` | 🟡 | 邀请加密机制 |
| Contact Secrets | `features/contact-secrets.js` | 🟡 | localStorage 加密快照 |
| Store | `app/core/store.js` | 🟢 | 金钥记忆体管理 |

## 3. 审计前准备清单

### 3.1 文件准备

| 项目 | 状态 | 说明 |
|------|------|------|
| 威胁模型 | ✓ 已建立 | `docs/security/threat-model.md` |
| 安全架构 | ✓ 已建立 | `docs/security/security-architecture.md` |
| 协议规格 | ✓ 已建立 | `docs/security/protocol-overview.md` |
| 金钥管理 | ✓ 已建立 | `docs/security/key-management.md` |
| 资料分类 | ✓ 已建立 | `docs/security/data-classification.md` |
| 已知限制 | ✓ 已建立 | `docs/security/known-limitations.md` |
| 正式协议规格（独立于实作） | ✗ 缺少 | 需独立于程式码的协议定义文件 |
| 加密原语选择理由 | ✗ 缺少 | 为何选 AES-256-GCM、为何不用 XChaCha20 等 |
| AAD 二进位格式规格 | ✗ 缺少 | `v:1;d:...;c:...` 格式需正式文件化 |

### 3.2 测试准备

| 项目 | 状态 | 说明 |
|------|------|------|
| DR 单元测试 | ⚠️ 待确认 | 需确认覆盖率和边界案例 |
| AEAD 单元测试 | ⚠️ 待确认 | 需确认 |
| KDF 单元测试 | ⚠️ 待确认 | 需确认 |
| 整合测试 | ⚠️ 待确认 | 端到端加密/解密流程 |
| 向量测试 | ⚠️ 待确认 | 是否有已知测试向量 |
| Fuzzing | ✗ 未实作 | 建议对 DR decode、AEAD unwrap 进行 fuzzing |

### 3.3 基础设施准备

| 项目 | 状态 | 说明 |
|------|------|------|
| 依赖清单 | ✓ | `package.json` |
| SRI 验证 | ✓ | CDN 载入的库使用 SRI |
| CSP 设定 | ⚠️ 待确认 | Content Security Policy headers |
| CORS 设定 | ⚠️ 待确认 | Cross-Origin Resource Sharing |
| Rate Limiting | 部分 | WebSocket 有大小限制，HTTP API 需确认 |

## 4. 建议的审计范围

### 4.1 第一阶段：核心密码学（建议）

**范围**：
1. `shared/crypto/dr.js` — Double Ratchet 完整实作
2. `shared/crypto/aead.js` — AEAD 封装
3. `shared/crypto/ed2curve.js` — Ed25519↔X25519 转换
4. `shared/crypto/prekeys.js` — Prekey 产生
5. `app/crypto/kdf.js` — Argon2id KDF

**重点关注**：
- Send-side ratchet 停用的影响
- Skipped keys 记忆体管理
- ~~Ed2curve 自订 field arithmetic 正确性~~ ✅ 已替换为 libsodium 内建函式
- HKDF salt/info 分离是否足够
- 12-byte random IV 碰撞机率在实际使用量下是否可接受

**估计规模**：~1,577 行核心加密程式码（ed2curve 从 ~230 行降至 ~43 行封装层）

### 4.2 第二阶段：协议与流程

**范围**：
1. `features/login-flow.js` — 完整认证流程
2. `features/opaque.js` — OPAQUE 整合
3. `features/message-key-vault.js` — Vault 加密
4. `data-worker/src/account-ws.js` — WebSocket 认证

**重点关注**：
- OPAQUE 与 opaque-ts 的整合是否正确
- Vault 的加密金钥衍生方式
- ~~JWT 自订验证的正确性~~ ✅ 已迁移至 jose 套件
- Session 管理的竞态条件

### 4.3 第三阶段：媒体与通话

**范围**：
1. `features/chunked-upload.js` — 媒体加密上传
2. `features/chunked-download.js` — 媒体解密下载
3. `features/calls/key-manager.js` — 通话金钥
4. `features/calls/media-session.js` — WebRTC 设定

**重点关注**：
- Per-chunk 加密无 AAD 的安全影响
- Manifest 完整性保护是否足够
- Call key epoch 轮换机制
- ICE candidate 是否泄漏 IP

## 5. 审计阻碍因素

| 阻碍 | 影响 | 建议 |
|------|------|------|
| 无正式协议规格 | 审计者需从程式码推导协议意图 | 撰写独立协议规格文件 |
| ~~自订 JWT 验证~~ | ~~增加审计面~~ | ✅ 已迁移至 `jose` 套件（panva/jose，经安全审计、零依赖、Web Crypto 原生） |
| ~~TweetNaCl + 手刻 ed2curve~~ | ~~未审计密码学原语 + 自订曲线算术~~ | ✅ 已替换为 `libsodium-wrappers-sumo`（经 Cure53 等多家安全公司审计） |
| Debug 日志含金钥杂凑 | 生产环境潜在泄漏 | 增加环境变数控制 |
| Send-side ratchet 停用原因不明 | 审计者需理解设计意图 | 文件化决策理由 |
| Vault 设计减弱前向保密 | 需明确说明取舍 | 文件化设计决策 |

## 6. 预估审计规模

| 阶段 | 模组数 | 程式码行数 | 建议工时 |
|------|--------|-----------|----------|
| 核心密码学 | 5 | ~1,764 | 中等 |
| 协议与流程 | 4 | ~1,400+ | 中等 |
| 媒体与通话 | 4 | ~2,900+ | 中等 |
| 伺服器端 | 2 | ~50KB+ | 大 |
| **总计** | **15** | **~6,000+** | — |

> ⚠️ 工时估计需由实际审计团队根据其经验和方法论决定，上述仅为模组复杂度参考。
