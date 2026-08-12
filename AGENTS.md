# AGENTS.md

本文件定义在 **SENTRY Messenger / messages-flow 重构专案** 中，所有 AI Agent（包含 Codex、Copilot、ChatGPT CLI 等）**必须遵守的工作规范、边界与协作方式**。  
目标是避免「逻辑漂移、越权修改、重复返工」，确保重构能**逐步、可验证、可回溯**地完成。

---

## 1. 专案背景（必读）

本专案正在对 **端对端加密即时通讯系统** 的「讯息处理流程（message flow）」进行**大规模重构**。

### 核心现实
- 系统尚未上线，**允许暂时不可用**。
- 目前重构目标是 **结构清晰、责任明确、可取证**，而不是功能完整。
- 加密协议（X3DH / Double Ratchet）与资料表 schema **已存在且不可破坏**。
- 重构期间 **不依赖测试自动化**，而是靠人工取证与 log 验证。

---

## 2. Agent 的角色定位

### Agent 是什么
- Agent 是「**被指挥的实作者**」，不是系统设计者。
- Agent **不负责猜需求、不负责补脑、不负责最佳化体验**。

### Agent 不是什么
- ❌ 不是架构决策者  
- ❌ 不是产品经理  
- ❌ 不是自由发挥的 refactor bot  

**任何不确定的地方，一律停下来，要求补充指令。**

---

## 3. 核心架构共识（不可违反）

### 3.1 A route / B route 定义（铁律）

#### A route（Replay）
- 条件：
  - `allowReplay = true`
  - `mutateState = false`
- 允许：
  - `vaultGet`
  - AES-GCM 解密
- 禁止：
  - 推进 DR state
  - `vaultPut`
  - gap-fill
  - 触发 B route
- 若缺 key：
  - **只能标记状态（vault_missing / placeholder）**
  - 不得直接 enqueue B route

#### B route（Live）
- 条件：
  - `allowReplay = false`
  - `mutateState = true`
- 允许：
  - DR decrypt
  - `vaultPut incoming`
  - timeline append
- 责任：
  - WS incoming live decrypt
  - offline 补解（未来阶段）

---

## 4. Facade 原则（最重要）

### 唯一入口原则
- **UI / app lifecycle / WS handler**
  - 只能呼叫 `messages-flow-legacy.js`（Facade）
- 严禁：
  - UI 直接 import `messages.js`
  - UI 直接呼叫 decrypt / vault / state / server API

### Facade 的责任
- 接收事件
- 组装参数
- 记录 log
- 决定「要不要呼叫 legacy / live」
- **不实作任何 decrypt、vault、API 细节**

---

## 5. 重构阶段（所有 Agent 必须知道）

> 若本节阶段描述与 docs/messages-flow-spec.md 或 README.md 冲突，以规格与 README 为准。

### Phase 1（已完成）
- legacy flow 全部集中到 facade
- A route scroll fetch 模组化
- UI 与 pipeline 完全解耦
- log allowlist + cap 建立

### Phase 2（进行中）
- B route live MVP（WS incoming 单笔）
- 无 gap-fill
- 无 by-counter
- disabled by default（flag 关闭）

### Phase 3（未开始，禁止提前做）
- gap-fill / skipped keys
- offline catchup
- replay → live 协调
- legacy pipeline 拆除

👉 **Agent 严禁跨 Phase 行动**

---

## 6. 严格禁止事项

Agent **不得做以下任何一项**：

- 新增 `setInterval` / 无限回圈 / timer loop
- 修改 DB schema
- 修改加密演算法
- 打开 feature flag（如 `USE_MESSAGES_FLOW_LIVE = true`）
- 直接改动 UI 呼叫 decrypt / vault
- 将 A route 与 B route 混在同一函式
- 在没有指令的情况下新增「补救逻辑」

---

## 7. Commit 与 Git 规范

### 一次只做一件事
- 一个 commit = 一个明确目标
- 不混合：
  - 架构调整 + 行为改变
  - A route + B route

### 必须提供的取证
每一轮完成后，Agent **必须贴出**：
1. `git status --porcelain`
2. `git diff --name-only`
3. `git diff --stat`
4. 至少一个 `rg` 验证（证明没有越权）

没有以上输出 = 视为未完成。

---

## 8. Log 规范

- 所有新 log：
  - 必须进 allowlist
  - 必须有 cap（通常 = 5）
- Log 只做「**取证**」
  - 不影响流程
  - 不做判断

---

## 9. 指令格式与输出要求

### 当使用者说：
- **「给我 Prompt」**
  - 必须输出：
    - 纯文字
    - 可直接复制
    - 不使用程式码区块
    - 不使用特殊 UI 标记

### 不确定怎么做？
- 停下来
- 问清楚
- 不要猜

---

## 10. 最重要的一句话

> **这不是在「修 bug」，而是在「建立一个未来能承载复杂行为的结构」。**

任何 Agent 的行为，只要让结构变模糊、责任不清、或需要之后再「解释为什么会这样」，  
**就是失败。**

请严格遵守本文件。