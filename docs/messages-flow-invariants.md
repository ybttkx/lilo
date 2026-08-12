# Messages Flow 不变量（Invariants）

本文件定义 messages-flow 的不可违反行为不变量（Invariants）。
本文件不是权威规格；若与 docs/messages-flow-spec.md 冲突，一律以后者为准。
本文件目的为将最容易被重构或 AI 修改破坏的硬规则，以 MUST / MUST NOT / NEVER 形式固定。

## Layer 1：Implementation / Wiring Invariants（实作层）

### Flag-off 行为等价
- 当 USE_MESSAGES_FLOW_LIVE = false 时，legacy handler MUST 执行。
- 当 USE_MESSAGES_FLOW_LIVE = false 时，live path MUST NOT 可达。
- 当 USE_MESSAGES_FLOW_LIVE = false 时，liveMvpResultTrace MUST 在 legacy handler 后写入一次。

### Decision 语义分离
- liveEnabled 与 hasLiveJob MUST NOT 互相推导。
- 当 USE_MESSAGES_FLOW_LIVE = false 时，decision.action MUST NOT 为 TRIGGER_LIVE_MVP。

### Live gating
- consumeLiveJob MUST 为唯一 live 执行入口。
- 当 USE_MESSAGES_FLOW_LIVE = false 时，consumeLiveJob MUST NOT 可达。

### 不可信输入处理
- 不可信输入 MUST NOT 展开（禁止 `{ ...ctx }` 或任何展开不可信物件）。
- LiveJob 建立 MUST 仅允许 explicit field picks。

### Logging / Observability
- 新增 log key MUST allowlist 且 MUST capped。
- 当 USE_MESSAGES_FLOW_LIVE = false 时，既有 trace 覆盖 MUST NOT 减少。

## Layer 2：Protocol / Messages-Flow Invariants（系统级）

### A route 不变量（Replay）
- A route MUST NOT 使用 DR。
- A route MUST NOT 推进 state。
- A route MUST NOT vaultPut incoming。
- A route MUST NOT 直接触发 B route。
- 缺 key MUST 只能标记状态，MUST NOT 进行补救。

### B route 不变量（Live / Catch-up）
- B route MUST 使用 DR。
- 每次成功解密 MUST vaultPut incoming key。
- 每次成功解密 MUST persist DR snapshot。
- B route MUST 为唯一允许改变 state 的路径。

### Counter 与 Gap Queue
- counter MUST 为 per conversation 的全域单调序列。
- counter MUST 为唯一的一致性与状态推进权威。
- timestamp MUST 仅用于 UI 排序。
- timestamp MUST NOT 用于一致性、gap 判断或状态推进。
- B route MUST per conversation 序列化（single worker）。
- gap fill MUST 逐 counter 补齐，MUST NOT 跳号。
- localProcessedCounter MUST 仅在成功 commit 后前进。

### Placeholder 不变量
- replay placeholder 与 gap placeholder MUST 分离。
- control message MUST NOT 产生 placeholder。
- gap placeholder MUST 逐笔 reveal，MUST NOT 永久卡住。

### Side Effects Invariants
- Side effects（notification / unread / sound / placeholder reveal）MUST be commit-driven。
- Side effects MUST NOT be WS / fetch / probe-driven。
- Side effects MUST NOT be replay-driven。

### Restore / Catch-up
- snapshot MUST NOT 保证可解所有旧讯。
- restore 后 MUST 以 serverMaxCounter vs localProcessedCounter 做 catch-up。
- B route MUST 为 restore 的唯一补救手段。

### Policy 集中化
- retry / backoff / queue policy MUST 集中定义。
- bounded retry MUST 仅限 per-counter / per-job。
- bounded retry MUST NOT 以背景 poller 或全域 timer loop 实作。
- 禁止散落 hardcode：MUST NOT 在各处硬编码 policy。
- 禁止无界 timer loop：NEVER 允许无界 timer loop（bounded retry 例外）。
