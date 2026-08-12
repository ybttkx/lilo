# SENTRY Messenger — Messages Flow Spec (Authoritative)

> 本文件是 **唯一权威规格**。
> 任何实作、重构、Codex 修改、Prompt 内容，若与本文件冲突，一律以本文件为准。
> 不得以「既有程式码/既有行为」推翻本规格；若现况不符合，应修正现况而非修正文档。

---

## 0. 名词与核心概念

### 0.1 Conversation / Peer / Device

- **Conversation**：对话（conversationId），所有讯息在同一 conversation 中以 **单调递增 counter** 序列化。
- **Peer**：对端身分（peerAccountDigest + peerDeviceId）。
- **Device**：本机装置（selfDeviceId）。目前系统假设 **单帐号单装置**，即：
  - 对话 × 对方装置 × 我方装置 = N × 1 × 1
  - 每个 conversation 对每个 peer device 只会维护 **一份 DR 状态（snapshot）**。

### 0.2 Counter / Header Counter

- **counter / header_counter / headerCounter**：指同一套语意：
  **per conversation 的单调递增序列号**，用于讯息完整性与 DR 推进。
- **messages_secure.counter（server）** 与 **message_key_vault.header_counter（key vault）** 指向同一个 counter 语意（不是两种不同 counter）。

> 注意：counter 是「序列」，不是时间。时间戳只用于 UI 排序与呈现，不用于一致性判断。

### 0.3 A route vs B route（必须清楚，禁止混用）

本系统明确拆成两条路：

#### A route = Replay (Vault-only)

- 目的：显示历史讯息（例如 scroll fetch、relogin 回放）。
- 条件：`mutateState=false && allowReplay=true`（或等价判断 computedIsHistoryReplay=true）。
- **严格限制：**
  1. **不得使用 DR 解密**（不得推进/改写 DR state、不得产生 skipped keys、不得清/建 DR holder）。
  2. **不得 vaultPut(incoming)**（因为没有 live decrypt）。
  3. **只允许 vaultGet(message_key_vault) + AES-GCM 解密**。
  4. 任何 vault missing 只能「标记」与「handoff」，不得直接在 A route 启动 B route 工作。

#### B route = Live decrypt / Catch-up (DR + vaultPut incoming)

- 目的：补齐离线、补齐 gap（跳号）、补齐 vault missing、让讯息「可回放」。
- 条件：`mutateState=true && allowReplay=false`（live）。
- **允许与必做：**
  1. 可以/必须使用 DR（推进 state、使用 skipped keys）。
  2. 每次解密成功必须 **vaultPut(incoming key)**（让 A route 日后可回放）。
  3. 解密成功后必须持久化 DR snapshot（本机 + 可选远端）。
  4. 必须能在「本机 storage 清空」后透过 restore pipeline 恢复并完成 catch-up。

---

## 1. 伺服器与资料表（不可改语意）

### 1.1 messages_secure（server）

- 存放密文与 metadata，包含：
  - `conversation_id`
  - `id`（messageId / serverMessageId）
  - `counter`（单调递增）
  - sender/receiver digest & deviceId
  - ciphertext / header（含 headerCounter）
- server 对 `/messages/secure`（或相应 endpoint）会以 counter 单调性保护：
  - 低于或等于 server 已见最大 counter → 可能 409 CounterTooLow

### 1.2 message_key_vault（server-side D1）

- 存放「被 MK 包装后的 message key」：
  - `account_digest`（谁的 vault）
  - `direction`：outgoing/incoming
  - `conversation_id`
  - `message_id`（主要索引）
  - `header_counter`
  - `sender_device_id` / `target_device_id`
- **incoming direction 的 key** 只有在 receiver 端 live decrypt 成功后才会写入（vaultPut incoming）。

---

## 2. UI 与 Flow 的责任分工（必须模组化）

### 2.1 UI 层（messages-pane / app-mobile）

- UI 层不可直接呼叫「讯息处理 pipeline」的核心（例如 listSecureAndDecrypt 等），只能呼叫 facade（legacy 或新 flow facade）。
- UI 的工作：
  - 显示 timeline（已解密讯息）
  - 显示 placeholder（解密中 / 补齐中）
  - 显示网路状态灯号、通知、未读数
  - 触发 entry events：login、ws message-new、enter conversation、scroll fetch、resume 等

### 2.2 Flow 层（messages-flow）

- Flow 层是唯一可以：
  - 拉密文（server api）
  - 解密（A/B 路线）
  - 推进 state（只限 B）
  - 写入 vaultPut incoming（只限 B）
  - 产生/更新 placeholder（规则见下）
  - 管理 queue（counter gap queue / repair tasks）
- Flow 层必须是可被测试、可被替换的模组。

### 2.3 Legacy Facade（messages-flow-legacy）

- 目的：Phase 1 先「把入口集中」，避免 UI/APP 乱呼叫。
- 允许存在 legacy pipeline，但必须：
  - UI-only boundary：UI 不直接碰 pipeline
  - 所有 entry events 经由 facade
  - feature flags 控制逐步切换到 messages-flow 新实作

---

## 3. Placeholder 规格（非常重要）

### 3.1 Placeholder 的种类（必须分离）

- **Replay placeholders（A route）**
  - UI-only 状态：不得写入 timeline store（避免与 B route/gap placeholders 混用）
  - 只表示「正在回放 / vault 解密中 / vault 缺失」
  - 不推进 DR，不影响 state
- **Gap placeholders（B route）**
  - 与 counter gap 对齐，属于「会被 B route 真正补齐」的 placeholder
  - 允许与 timeline 交错呈现（依 timestamp/counter 排序规则见 3.3）

### 3.2 Placeholder 不得包含控制讯息

- 任何 CONTROL / STATE / contact-share / receipts 类型：
  - 不得生成 placeholder
  - 不得影响未读数/音效
  - 不得被 UI 当成 user message 排序/呈现

### 3.3 Placeholder 排序规则

- 最终视图排序必须一致：
  - 同侧（incoming 或 outgoing）主要以 **counter** 排序
  - 左右侧混排的整体视觉顺序以 **timestamp（精确到毫秒）** 为主
  - 若 timestamp 相同，用 counter tie-break
- 如果收到了 counter 跳号（例如 local=8 收到 11）：
  - UI 必须在同侧插入 9、10 的 gap placeholders（解密中），并依 timestamp/counter 正确插入位置（不是永远在尾端）。
  - 解密成功后 placeholder 必须逐笔被替换成真实讯息内容（有 reveal 动画）。

### 3.4 Placeholder 逐笔 reveal（视觉）

- B route 每解开一笔（例如补齐 counter 9）：
  - 立刻把该笔 placeholder 替换为真实内容
  - 套用 reveal 动画（扫描/揭露效果，不是转圈圈）
- 若某笔补齐重试失败达上限：
  - placeholder 必须标记为「无法解密」（不可永久卡住）

### 3.5 Commit-driven Side Effects

- 定义（receiver side）：Commit = B route 成功 decrypt 后，至少完成：
  - vaultPut incoming key 成功
  - DR snapshot persist 成功
- 规范：
  1. Notifications / Unread / Sound MUST be commit-driven。
     - MUST NOT 由 WS notify / fetch / probe / replay 直接触发。
  2. Placeholder reveal MUST be commit-driven。
     - A route replay placeholder MUST NOT 触发 reveal。
  3. WS / fetch / probe MUST NOT 直接产生 user-visible side effects。
     - 只能 enqueue jobs / update progress / log。

---

## 4. Counter Gap 自动补齐（B route 核心能力）

### 4.1 问题模型

- 若 receiver 端收到 counter X，但本地已完成处理到 Y，且 `X > Y + 1`：
  - 表示缺少 `Y+1 ... X-1` 的密文或至少未被处理
- 在 DR 模型下：
  - 可以用 skipped keys 推导缺失段的解密 key
  - 但必须先拿到对应 counter 的密文来解密

### 4.2 Gap fill 的正确策略

- 所有「收到密文通知」或「发现 serverMaxCounter 落后」都应进入同一个 queue（counter-sorted queue）。
- queue 的处理必须 **严格序列化**（per conversation），避免并行推进同一个 state。
- 单一 conversation 的 B route worker 具备以下原子步骤：
  1. 取得当前 localProcessedCounter（最后成功处理到哪个 counter）
  2. 取得 targetCounter（来源可能是：incoming notify 的 counter / server max counter）
  3. 若 targetCounter <= localProcessedCounter：丢弃或记录（已处理）
  4. 若 targetCounter > localProcessedCounter：
     - 先确保 UI 上存在 localProcessedCounter+1..targetCounter 的 placeholders（同侧插入）
     - 从 counter=localProcessedCounter+1 依序做：
       - server api：`getSecureMessageByCounter(conversationId, counter)` 取得密文
       - 使用 DR skipped keys（从 state 推导）解密
       - 解密成功：
         - vaultPut incoming key（必要）
         - persist DR snapshot（必要）
         - placeholder -> 真实讯息 reveal
         - localProcessedCounter++
       - 解密失败：按 retry policy 重试
  5. 完成后，扫描 queue 移除所有 `counter <= localProcessedCounter` 的任务

### 4.3 Retry policy（gap fill）

- 每个 counter 的补拉/解密：最多 3 次
- 间隔 2 秒
- 计时起点：在「request 发出后收到错误 / timeout / 无回应」才开始算下一次间隔

---

## 5. “max-counter” 探针与 WS 漏通知补救

### 5.1 为什么要有 max-counter 探针

- WS 可能漏通知，receiver 不知道有新讯息
- 但 server（messages_secure）已经有最新 counter

### 5.2 探针策略（不靠 timer 的版本）

- 事件驱动触发（不一定要定时）：
  - login 完成
  - ws_auth_ok / reconnect
  - enter_conversation
  - visibility resume / pageshow persisted
  - pull-to-refresh
- 每次触发：
  - 呼叫 `fetchSecureMaxCounter(conversationId)` 得到 serverMaxCounter
  - 若 serverMaxCounter > localProcessedCounter：
    - enqueue 一个 targetCounter=serverMaxCounter 的任务到 gap queue
    - 由 B route worker 序列化处理

> 若将来你允许定时（timer），只能作为保底，不得取代 event-driven。

---

## 6. Outgoing（发送端）状态语意（简化）

### 6.1 单勾 / 双勾定义（最新版语意）

- ✓（sent）：发送端已完成 server 端持久化（messages_secure 已写入；等价于你原先定义的 202 持久化 ack 概念）
- ✓✓（delivered）：对端已完成 **live decrypt + vaultPut incoming key**（等价于「对端可回放」）

> delivered 的证据来源优先顺序：
>
> 1) receiver 端 vaultPut ok 后 WS vault-ack 通知 sender（即时）
> 2) sender 端 outgoing-status reconcilation（延迟补救）

### 6.2 发送端勾勾显示策略（最终目标）

- 仅「最新 outgoing」显示 ✓ 或 ✓✓（其余 older outgoing 可隐藏勾勾或全部视为已涵盖）
- 一旦最新变成 ✓✓：
  - 代表「截至该 counter 之前的所有 outgoing 都已被对方接收并可解密」
  - 旧讯息不需再单独显示 ✓/✓✓
- 所有 UI 与状态逻辑需与此语意一致

---

## 7. Backup & Restore（确保重登后可解离线讯息）

### 7.1 DR snapshot 的事实（重要）

- 「最新 snapshot」**不能保证**能解出所有旧讯息：
  - 若你漏掉某些 message（counter gaps）且 state 已推进，没有补齐前面的 skipped keys 或没有拿到密文，旧讯息可能无法在纯 live decrypt 下倒回解
- 正确策略不是依赖「只有最后 snapshot」：
  - 而是：在 restore 后用 serverMaxCounter vs localProcessedCounter 做 catch-up，依序补齐 gaps，让 state 自然推进并完成 vaultPut

### 7.2 事件驱动 snapshot 备份（必做）

触发时机至少包含：

- 每次 live decrypt 成功（vaultPut incoming ok）
- 每次 gap fill 成功补齐一个 counter
- app 背景化 / visibility hidden 前（若允许）
- logout 前（必做；且必须修正 flush 不可 throw）

备份目标：

- 本机 contact-secrets persist（localStorage/sessionStorage）
- 若 MK 可用：触发远端 contact_secret_backups（不得被 withDrState gate 错误跳过）

### 7.3 Restore Pipeline（登入后进度可视）

必须提供一个可视化 pipeline（允许耗时），至少有：

- Stage0 credentials ready（MK/account token/deviceId）
- Stage1 local restore contact-secrets
- Stage2 remote hydrate contact-secrets（若可）
- Stage3 hydrate DR holders（批次；不得再是 stub）
- Stage4 B route catch-up（serverMaxCounter vs localProcessedCounter；补齐 gaps；逐笔 reveal）
- Stage5 done（解除解密中状态）

> UX：必须显示进度（count/percent 或至少“正在同步/正在解密/完成”），避免使用者觉得卡死。

---

## 8. API 与格式规范（不可乱猜）

### 8.1 digest-only

- server API 中所有 *AccountDigest* 栏位（如 receiverAccountDigest）必须是 64-hex digest-only，不接受 DIGEST::DEVICE。

### 8.2 必要的 server APIs（至少）

- `GET/POST /messages/secure?conversationId&limit&cursor...`：拉密文列表
- `GET/POST /messages/secure/max-counter`：取 server max counter
- `GET/POST /messages/secure/by-counter`（或等价）：依 conversationId + counter 取密文
- `POST /message-key-vault/put`：写入 key（incoming/outgoing）
- `POST /message-key-vault/get`：读取 key（A route replay 使用）

> 若没有 by-counter API，必须新增；或以 list+filter 模拟，但不得低效到不可用。

---

## 9. 禁止事项（Hard Rules）

1. UI 不可直接呼叫 pipeline（listSecureAndDecrypt / catch-up / gap fill）
2. A route（replay）不可：
   - 使用 DR
   - 推进 state
   - vaultPut
   - 直接执行 gap fill
3. B route（live）不可：
   - 使用 vault-only 解密当作最终策略（vault 是结果，不是解法）
4. 控制讯息不可：
   - 进 placeholder
   - 影响未读/音效
5. 任何「补送通知可解决漏讯」的假设，必须移除
6. 任何 retry/backoff/queue policy 必须集中在 policy 档案（单一来源），禁止散落 hardcode
7. 所有新增加的 log key 必须 cap<=5 并 allowlist（replay/forensics）

---

## 10. Phase Plan（重构节奏）

### Phase 1（已做 / 进行中）

- 将入口事件集中到 legacy facade（UI-only boundary）
- 建立 messages-flow skeleton（不改 crypto/DR schema）

### Phase 2（下一步）

- 先替换「scroll fetch」：实作 messages-flow 的 A route scroll-fetch（vault-only）
- feature flag 控制切换
- 确认 placeholders/reveal 与 A route 的 UI-only placeholder 互不干扰

### Phase 3

- 实作 messages-flow 的 B route gap queue（按 counter 序列化）
- 加入 server max-counter 探针（事件驱动）
- 实作 by-counter 拉取与逐笔 reveal

### Phase 4

- Restore pipeline 进度 UI
- DR batch hydrate（实作 stub）
- 修正 logout flush 必定成功（不得 throw）

### Phase 5

- 清理 legacy flow（逐段删除）
- 移除弃用 log/policy/flags
- 收敛成单一 messages-flow

---

## 11. 验收标准（不靠感觉）

1. 任何 conversation：若 serverMaxCounter = N，本地最终可处理到 N（B route 补齐）
2. replay（A route）对任意已补齐的讯息：vault-only 可解（无 DR）
3. placeholder：
   - gap placeholders 会逐笔 reveal，不永久卡住
   - replay placeholders 不会污染 gap placeholders
4. logout + 清空 storage + relogin：
   - Stage0~Stage5 可跑完（允许耗时）
   - 离线期间对方发的讯息可完整恢复
5. 无 “CounterTooLow” 由 client 并发/乱序引发（per-conv 序列化正确）

---

## 12. 备注（你现在的现实约束）

- 你可以接受「登入后 restore 很久」，但必须可视化进度。
- 你目前单账号单装置，因此 snapshot 管理复杂度较低（每对话一个 snapshot）。
- D1 schema 已足够，本轮重构优先不改 schema；除非真的缺 by-counter 查询能力。

---
