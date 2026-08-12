# CLAUDE.md

## 语言

- 一律使用繁体中文回复，包含说明、commit message 摘要、错误讯息解释等。
- 程式码中的注解与变数名称维持英文。

## 系统前提

- **单装置架构**：每个帐号固定一个 deviceId，不支援多装置、不支援多装置同时登入。
- **新登入踢旧连线**：同一帐号的新登入阶段（session）会踢掉旧的登入阶段，确保同时只有一个活跃连线。

## Linear 开发治理规范（Claude Code × Linear）

> Linear 是本 repo 的**唯一工作真相来源**。以下规范适用于每一次 Claude Code session。
>
> **实际座标**：Team `SENTRY 核心团队`（issue 前缀 `SEN`）、Initiative `SENTRY Messenger`。
> iOS 完整 App 与 App Clip 的工作归 project **`Messenger iOS`**；web（iOS Safari／PWA）的工作归 project **`Messenger iOS Web`**；后端（data-worker / D1 / R2）沿用同 team，挂回对应功能 issue。

### 1. Linear 是唯一工作真相来源

- 所有**尚未完成、需追踪、需决策、需验收、或可能影响后续开发**的事项，都必须存在于 Linear issue。
- 待办**不得只**留在 session 对话、`TODO` 注解、commit message、PR 描述、个人记忆或临时文件；这些位置可放补充资讯，但不能取代 Linear issue。

### 2. 动工前先搜寻 Linear（禁止重复建档）

- 修改程式码前，先以下列条件搜寻（`list_issues` / 关键字查询）：repo 名、project 名、功能名、模组名、错误讯息、相关关键字、可能的旧名或同义词。
- 处理原则：**相同** issue → 直接更新原 issue；**高度重叠** → 更新原 issue，不得另建；**部分相关** → 先建立关联再决定是否开子 issue；**完全无相符** → 才新建。
- 已存在者一律以 `save_issue` 带 `id` 更新，不得为求方便另开重复 issue。

### 3. 新 issue 最低完整度

新 issue 至少包含：可搜寻的具体标题、Team、Project、Assignee、Priority、正确状态、问题背景、目标、范围、**不包含的范围**、验收条件、技术／产品限制、相关档案／模组／路径、Parent 或相关 issue、关系（Blocks／Blocked by／Related to）、以及 Milestone（若该 project 已有适用者）。

标题禁止只写「修 Bug／优化／重构／处理问题／待确认」，须写出**具体元件＋行为＋问题**，例如「Messenger iOS：挂断视讯通话后未同步通知对端」。

### 4. 父 issue 与可执行子 issue 分开

- 父 issue 表示一个交付目标／MVP／大型范围，**不承载大量细节实作**。
- 实际工作拆成可验收的子 issue，子 issue 必须设 Parent；父 issue 状态依子 issue 与整体验收更新。
- 不得因父 issue 已存在就把所有衍生工作塞进同一描述，也不得把父 issue 与子 issue 当成同层级待办。

### 5. 开始实作前更新 issue

正式改码前：将处理中的 issue 设为**进行中**，并在 issue 留下本次**执行计划**（预计修改的模组、预计验证方式、已知风险或待确认事项）。计划需精简，但足以让下一个 session 不依赖本次对话即可理解方向。

### 6. 开发中发现衍生事项

符合任一条件时**建立衍生 issue**：超出目前范围／本 session 无法合理完成／需不同负责人／需产品或架构决策／会阻挡其他工作／是独立缺陷或风险或技术债／需后续验收部署观察／为避免扩大变更而暂不处理。

不需另开的情况：只是目前实作的小步骤、可在本 issue 范围内直接完成、无独立验收价值、不需后续追踪——此时仍把资讯更新回目前 issue。

衍生 issue 建立后**必须设定至少一项关系**（Parent／Blocks／Blocked by／Related to），不得留下孤立 issue。

### 7. 产品决策与技术实作分开

遇未拍板的产品或架构选择时，建立或更新**「决策：…」issue**：列出选项、各选项影响、建议方案、是否阻挡实作。未获决策前不得把个人假设当成正式产品方向；可先做不影响决策结果的中立工作，但须在 issue 注明。

### 8. 程式码存在 ≠ issue 完成

issue 需历经 **Implemented → Integrated → Verified → Done** 四阶段（本 team 无自订状态时，用现有状态＋issue 留言明确标示阶段；「程式码已合并但尚待实机验证」用**待审查**）。**禁止因「程式码看起来已存在」就关闭 issue**。关闭前至少核对：实际入口可用、串接完成、测试通过、错误路径已处理、权限与安全条件符合、验收条件逐项达成、部署／migration 完成、文件是否需更新。

### 9. 测试与验收纪录

issue 完成前须在 Linear 记录：执行了哪些测试、测试结果、未执行的测试及原因、已知限制、可能回归风险、是否需人工验收、是否需部署后观察。不得只写「已完成／测试正常」而无具体内容。

### 10. Commit／PR 与 Linear 互相连结

取得 commit／PR 资讯时更新回 issue，至少记录：branch、commit SHA 或连结、PR 连结、主要变更、相关测试、部署／migration 注意事项。commit 与 PR 标题尽量包含 Linear issue ID（如 `SEN-83`）。

### 11. Session 结束前完整同步

每次 session 结束前对本次处理的所有 issue 做一次同步：更新状态、写入完成内容／主要档案模组／测试结果／commit 或 PR／剩余工作／阻挡事项；建立所有需后续追踪的衍生 issue 并确认关系正确；确认没有待办只存在于本次 session；确认已完成 issue 符合验收条件后才关闭。工作未完者，留言须足以让全新 session 不依赖本次对话即可接手。

### 12. 决策与设计留档

所有设计（架构方案、安全机制、方案评估）与重大架构／安全决策，以 issue 形式留档（决策类用「决策：…」标题，含决策理由与否决方案），不得只留在对话或 commit。

### 13. 每次 session 起始自动爬取

session 开始时自动 `list_issues` 爬取 `Messenger iOS` / `Messenger iOS Web` 现况，比对 repo 实际状态，处理可处理项目，发现 issue 与现况不符时主动更新。

## 资料库

- **资料表异动一律使用 migration**：所有新增 / 修改 / 删除 D1 资料表的操作，必须透过 `data-worker/migrations/` 下的 SQL migration 档处理，不得在程式码中使用 `CREATE TABLE IF NOT EXISTS` 进行隐式建表（`ensureDataTables` 的 auto-create 仅作为旧环境相容 fallback，不得用于新功能）。

## 文件同步

- **README.md 必须与 repo 现状对齐**：每次对 repo 进行功能性改动（新增功能、修改 API、变更架构、调整安全机制、新增/移除模组等），必须检查 `README.md` 是否需要同步更新。若相关段落（功能列表、架构图、安全特性表、端点文件、技术栈、目录结构等）与改动不一致，须在同一次 commit 或同一个 PR 内一并更新。

## 架构原则

- **本地零持久化**：不在本地储存任何持久性资料。
- **敏感资料加密上传**：所有敏感资料（讯息、金钥、联络人等）加密后上传至后端（D1 / R2）。
- **登出清除**：使用者登出时清除所有本地资料（IndexedDB、LocalStorage、记忆体状态）。
- **登入注水还原**：重新登入时从后端拉取加密资料，解密后注水（hydrate）还原至本地状态。

## iOS App 模式例外（仅原生 App，web 版不适用）

> 以下仅适用于 iOS 原生 App（以 `isNativeApp()` / bundle 守卫），纯 web 版维持上述「本地零持久化／背景登出」原则不变。详见 `ios/docs/app-secure-session-plan.md`。

- **保持登入**：iOS App **不做背景计时自动登出**，使用者切背景/锁屏后仍保持登入。
- **他处登入仍踢线**：单装置原则不变——他处登入仍会 force-logout 踢掉本机（不在此例外范围）。
- **金钥不落地、每次重取**：MK 仅存记忆体；每次开启以 `account_token` 向 `POST /api/v1/mk/fetch` 重新拉取 `wrapped_mk`（密文），于记忆体解封，不持久化明文金钥。
- **iOS 安全储存**：解封用 KEK 与 `account_token` 存于 **Keychain**（`biometryCurrentSet` + `whenUnlockedThisDeviceOnly`，FaceID/Secure Enclave 绑定）；拉取资料以密文落地（Data Protection `.completeFileProtection`）。
- **FaceID 解锁**：使用者可于设定启用；启用后冷启动与回前景需 FaceID，失败则锁定可重试、不登出。
- **原生加密本地快取（旗标 `UseNativeLocalCache`，预设关）**：完整 App 可将**后端回传的密文**快取于原生 Data Protection 储存（`.completeFileProtection`），供离线读取／加速启动。**仅密文落地、明文一律不持久化**（解密仍在记忆体），**登出时清除**。属「本地零持久化」之窄范围 iOS 例外（同 secure-session 例外精神）；纯 web／App Clip 不适用。详见 `ios/docs/native-webrtc-migration-plan.md` 之 Tier 评估与 `ios/README.md`。
