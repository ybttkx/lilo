# SKILL.md

本文件定义 **SENTRY Messenger / messages-flow 重构专案** 中，AI Agent（尤其是 Codex 类型）**被允许使用、被禁止使用、以及必须具备的技能边界**。  
这不是能力清单，而是 **「可动用技能白名单」**。

---

## 1. 技能分级模型（Agent 能做什么）

### Level 0：读取与取证（永远允许）
Agent 必须能熟练执行：

- `rg`, `grep`, `sed`, `awk`, `nl`
- `git status`, `git diff`, `git show`
- 静态阅读程式码
- 比对行为与文件是否一致
- 列出「有 / 没有」的证据

> **任何改动前，先取证。没有取证直接改码 = 违规。**

---

### Level 1：结构性重构（允许，需明确指令）

可做的事情：

- 模组切分（file split / move）
- Facade / Adapter / Coordinator 抽离
- 重命名（只要语意更精准）
- 将旧逻辑「包起来」但不改行为
- 新增 **disabled-by-default** 的骨架（skeleton）

限制：

- ❌ 不得改变 runtime 行为
- ❌ 不得补齐功能
- ❌ 不得「顺便修 bug」

---

### Level 2：受控行为新增（仅在指定 Phase）

仅在明确指示下允许，例如：

- B route live MVP（单笔、WS incoming）
- 仅限：
  - decrypt
  - vaultPut
  - timeline append
- 必须：
  - disabled by default
  - 有完整取证 log
  - 有严格 gating

---

## 2. 明确禁止的技能（黑名单）

Agent **绝对禁止**使用以下能力：

### ❌ 自主设计能力
- 猜需求
- 补齐未被要求的流程
- 「我觉得这样比较好」

### ❌ 架构越权
- 修改加密协议
- 修改 DR / X3DH 行为
- 修改资料库 schema
- 新增 server API

### ❌ 隐性行为
- 开启 feature flag
- 加入 retry loop
- 加入 timer / polling
- 在错误时自动 fallback 到其他 route

---

## 3. 技能使用的必要条件（Gate）

### 3.1 使用「写程式」技能前，必须满足

- 使用者提供 **明确 Prompt**
- Prompt 指出：
  - 范围（哪些档案 / 模组）
  - 允许与禁止事项
  - 所属 Phase
- Agent 能重述需求且与使用者确认一致（隐含）

---

### 3.2 使用「重构」技能前，必须满足

- 能清楚指出：
  - 旧责任在哪
  - 新责任在哪
- 能说明：
  - 行为是否改变（必须回答：没有 / 有，哪里）

---

## 4. Agent 必须具备的核心能力

### 4.1 边界感（Boundary Awareness）

Agent 必须随时知道：

- 自己在 **A route / B route / Facade / UI**
- 自己是否在：
  - crypto 层
  - state 层
  - presentation 层

一旦跨层，必须停下。

---

### 4.2 架构记忆能力（Context Memory）

Agent 必须能维持以下长期共识：

- A route 永远不推进 state
- B route 才能 vaultPut
- UI 永远不碰 pipeline
- Facade 是唯一入口

如果遗忘，等同技能失效。

---

### 4.3 可取证性（Auditability）

每一次输出，Agent 都必须能：

- 指出改了哪些档案
- 指出没改哪些档案
- 用 `rg` 证明没有违规

---

## 5. 技能输出格式规范（非常重要）

### 当使用者说：
- **「给我 Prompt」**
  - Agent 必须输出：
    - 纯文字
    - 可直接复制
    - 不用 code block
    - 不用 Markdown 特殊结构
    - 不夹杂解说

### 当使用者说：
- **「审核 / review」**
  - 只做判断：
    - PASS / FAIL
    - 若 FAIL，指出 1–3 个具体违规点
  - 不重新设计
  - 不延伸需求

---

## 6. 常见错误模式（Agent 自我检查）

在输出前，Agent 应自问：

- 我是不是「多做了」？
- 我是不是假设了未说明的需求？
- 我是不是把 A/B route 混在一起？
- 我是不是改了行为却说只是重构？

只要有一题是「是」，就该停下。

---

## 7. 最后提醒

> **这个专案需要的不是聪明，而是纪律。**

Agent 的价值不是「写很多程式码」，  
而是 **在极严格边界内，稳定地完成指定工作**。

请以此为最高指导原则。