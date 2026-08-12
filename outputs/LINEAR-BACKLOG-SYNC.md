# Linear Backlog Sync — 待办交接（给下一个 Session）

> 用途：本 session（2026-07-02）建立 CLAUDE.md「Linear 开发治理规范（13 条）」并完成本轮原生迁移的 Linear 建档，但 **session 后段 Linear MCP 断线**，尚有 issue 回填未完成。此文件让**全新 session 不依赖当时对话**即可接手。
>
> 依 `CLAUDE.md`「§11 Session 结束前完整同步」：待办不得只留在对话，故落成此档。**待办本体仍以 Linear 为唯一真相来源**——本档仅为交接索引，完成后即可删除或标记 done。

## 0. 先决条件（阻挡中）

- ⚠️ **Linear MCP 需重新授权**才能操作（`mcp__Linear__*`）。非交互环境无法跑 OAuth。
- 新 session 起手先确认 Linear 工具可用：`ToolSearch "select:mcp__Linear__list_issues,mcp__Linear__save_issue,mcp__Linear__save_comment,mcp__Linear__get_issue"`。搜不到 → 请使用者到 claude.ai 连接器设定 / `claude mcp` 重新授权 Linear，再继续。

## 1. Linear 座标（实际值）

- **Team**：`SENTRY 核心团队`（issue 前缀 `SEN`，id `fbebc7ee-da86-4276-8f8e-3f26d53bb9b3`）
- **Initiative**：`SENTRY Messenger`
- **Projects**：
  - `Messenger iOS`（id `ba80ded1-8f7e-4acc-a1c8-e87bc3a08a96`）— 完整 App + App Clip + 后端对应功能
  - `Messenger iOS Web`（id `4da496b8-12f6-4de2-a24c-1ca609ddf39c`）— web（iOS Safari／PWA）
- **常用 label**：`Engineering`、`类型／功能`、`类型／错误`、`类型／决策`、`范围／前端`、`Security Critical`

## 2. 本轮已建档 issue（现况快照）

| Issue | 标题 | 状态 | 备注 |
|---|---|---|---|
| SEN-78 | 原生 WebRTC 通话 P0–P3（UseNativeCalls） | 已完成 | 实机双机验证通过 |
| SEN-79 | 原生帐号 WS（Option B, UseNativeAccountSocket） | 待审查 | 程式已合并，待开旗标实机验证 |
| SEN-80 | Tier 1 NSE 原生解密推播预览 | 已完成 | |
| SEN-81 | Tier 2 背景媒体下载（URLSession background） | 待审查 | 待开旗标实机验证 |
| SEN-82 | Tier 3 原生加密本地快取（UseNativeLocalCache） | 待审查 | 含 cache-first UNSAFE 决策；待验证 |
| SEN-83 | Bug：原生视讯挂断未同步到对端 | 进行中 | 等未挂断端 `[NativeCall]` log |
| SEN-86 | 原生视讯 face-blur v1 微调 | 进行中 | 等实机 orientation/mirroring/scale 回馈 |
| SEN-87 | 内嵌 Web Bundle（CORS 未解） | 待办 | Low，暂缓理由已写明 |
| SEN-88 | App Clip NFC 入口与完整化 | 已完成 | |
| SEN-89 | 决策：P4 不降 Keychain 保护 | 已完成 | |
| SEN-91 | Web 端原生模式整合（getUserMedia 闸门／WS 介接） | 已完成 | project = Messenger iOS Web |

> 注意：以上 id 依当时建立为准；接手时务必先 `list_issues` / `get_issue` 核对现况（可能已被他人更新），**禁止重复建档**（CLAUDE.md §2）。

## 3. 待补的 Linear 同步工作（本 session 未完成）

### 3.1 回填验收纪录 + commit/PR 连结（CLAUDE.md §8、§9、§10）
对三张「待审查」issue，逐一以 `save_comment` 补上具体纪录，不得只写「已完成」：

- **SEN-79 / SEN-81 / SEN-82** 各补：
  - 已执行的验证（CI 仅编译，未做实机/通话/推播/WS/快取验证——需明确标示「未执行的测试及原因」）
  - 对应 branch、commit SHA、PR 连结（见 §4）
  - 依 `Implemented → Integrated → Verified → Done`，目前皆停在 **Integrated，待 Verified（实机）**——留言标明阶段
  - 可能回归风险、是否需部署后观察、旗标预设值（皆预设关）

### 3.2 SEN-83（挂断 bug）补执行计划（CLAUDE.md §5）
- 设为进行中（已是），留言补「等未挂断端 `[NativeCall] tearDown / dismissCallUI` log 判定讯号层 vs UI 层」的**执行计划**与 blocked 说明，关联 PR #112（诊断 log）。

### 3.3 新建决策 issue（CLAUDE.md §7、§12）
- 标题：**「决策：导入 Claude Code × Linear 开发治理规范」**
- Project：`Messenger iOS`（或视为 team 级；择一并注明）
- 内容：背景（Linear 定为唯一真相来源）、选项/结论（13 条规范已上线）、关联 **PR #114**、commit `138fe8e`
- 关系：`Related to` 上述所有 SEN-78~91（治理规范适用全体）

## 4. 相关 commit / PR（供回填）

- **PR #113**（已合并，`5d16c84`）：CLAUDE.md 加入 Linear 进度追踪（5 条初版）
- **PR #114**（已合并，`138fe8e`）：扩充为「Linear 开发治理规范（13 条）」——**治理规范正式上线**
- 本轮原生迁移 PR：#87/#90/#91/#92/#94/#97（通话）、#95/#96（帐号 WS）、#99（Tier1）、#100（Tier2）、#101/#102（Tier3）、#103/#104（安装/内嵌修）、#105/#107/#108/#110/#111（没声音/视讯修复链）、#112（face-blur + 挂断诊断）
- 开发分支：`claude/qr-code-stored-value-routing-vcwnyw`

## 5. 仍需使用者决策 / 无法由 AI 代完成

1. **Linear 重新授权**（阻挡所有 issue 操作，最优先）。
2. **实机验证**：SEN-79/81/82 从「待审查 → 已完成」需开对应旗标做实机验证（通话音讯/视讯、推播预览、背景 WS、加密快取）。CI 只编译不能测，AI 无法代验——需使用者实机执行并回报，才可依 §8 逐项核对后关闭。
3. **face-blur（SEN-86）/ 挂断（SEN-83）** 需实机回馈（log / 视觉）才能收敛。

## 6. 完成后动作

- 依 CLAUDE.md §11 做完整同步后，本档可删除（`git rm outputs/LINEAR-BACKLOG-SYNC.md`）或在顶端标记 `✅ DONE` 并记录完成 session 日期。
