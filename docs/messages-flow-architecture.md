# 讯息流程架构

## 1. 目标
- 提供稳定的门面层（facade）作为讯息流程事件入口。
- 将路由（A/B）与 crypto/state/presentation 分离，让 legacy 可逐步替换。
- 保持 UI 事件接线简单，避免直接呼叫 pipeline 内部实作。

## 2. A 路径 / B 路径 定义与边界
- A 路径 = replay（仅 vault）
  - 条件：mutateState=false 且 allowReplay=true。
  - 只允许 vaultGet + AES-GCM 解密。
  - 不推进 DR、不做 gap-fill、不触发 live decrypt。
  - 若发现缺 key，只能产生 missing-key 讯号/状态（例如在结果 errors 或 placeholder 状态中标记 vault_missing）。
  - 不得直接 enqueue B 路径 job 或呼叫 live decrypt；是否进入 B 路径由 Reconcile/Coordinator 决定。
- B 路径 = live decrypt。
  - 条件：mutateState=true 且 allowReplay=false。
  - 可以推进 DR state 并 vaultPut incoming keys。
  - 本 MVP 仅 WS incoming 的 list → decrypt → persist，明确不含 gap-fill / by-counter / max-counter / offline catchup。

## 3. 模组分工（Facade/Queue/Server/State/Crypto/Presentation/Reconcile）
- Facade：将 UI/WS 事件转为 job 的入口，不做 decrypt/vault/API。
- Queue：in-memory job queue + dedupe；不使用 timer loop。
- Server API：封装既有 secure-message 端点。
- State：contact-secrets 与 message_key_vault 的单一存取层。
- Crypto：DR readiness/decrypt/skip-key derivation（不变更 schema）。
- Presentation：placeholder 规划 + 解密后讯息套用 hook。
- Reconcile：依 counter 与 incoming 状态规划 catchup job。
- 目前结构（Phase 1）：
  - A 路径（replay-only）模组位于 `web/src/app/features/messages-flow/`：server-api.js, vault-replay.js, normalize.js, scroll-fetch.js。
  - 共用骨架位于 `web/src/app/features/messages-flow/`：index.js, queue.js, state.js, crypto.js, presentation.js, reconcile.js。
- B 路径（live）骨架（Phase 2）：
  - Coordinator：`web/src/app/features/messages-flow/live/coordinator.js`（单一入口，仅负责编排）。
  - Server API：`web/src/app/features/messages-flow/live/server-api-live.js`（secure message list）。
  - State：`web/src/app/features/messages-flow/live/state-live.js`（DR receiver state + vault put）。
  - Adapters：`web/src/app/features/messages-flow/live/adapters/`（legacy 桥接 messages.js/dr-session/message-key-vault/api）。
  - Adapters 介面（锁定）：
    - ensureSecureConversationReady
    - ensureDrReceiverState
    - drState
    - drDecryptText
    - persistDrSnapshot
    - vaultPutIncomingKey
    - appendTimelineBatch
    - getAccountDigest
    - getDeviceId
  - Live MVP scope：仅 list → decrypt → persist；不含 gap-fill / by-counter / max-counter / offline catchup。
- Live wiring 备注：
  - B 路径 live 已完成接线，但预设关闭（`USE_MESSAGES_FLOW_LIVE=false`）。
  - flag 关闭时行为维持 legacy-only。

## 4. 入口事件（login/ws/enter/resume/scroll）如何转 job
- login：onLoginResume -> enqueue login_resume job。
- ws：onWsIncomingMessageNew -> enqueue ws_incoming_message_new job。
- enter：onEnterConversation -> enqueue enter_conversation job。
- resume：onVisibilityResume -> enqueue visibility_resume job。
- scroll：onScrollFetchMore -> enqueue scroll_fetch_more job。
- Job 只描述发生了什么事件，不包含处理策略。
- A/B 路径是处理策略，由 Coordinator/Reconcile 依状态选择。
- 同一个 job 在不同时刻可能走不同路径；不得把路径写进 job 名称（禁止 xxx_live / xxx_replay 这类拆分）。

## 5. 禁止事项（UI 不直呼 pipeline、无 timer loop、A 路径 不触发 B 路径）
- Facade 是唯一允许被 UI / app lifecycle / WS handlers 呼叫的入口。
- pipeline 内部模组（A/B 路径、queue、server-api、crypto、state 等）不得被 UI/WS 直接 import 或呼叫。
- 不新增 setInterval / 回圈式 setTimeout。
- A 路径不得直接触发 B 路径，不得直接 enqueue B 路径 job 或呼叫 live decrypt；是否进入 B 路径由 Reconcile/Coordinator 决定。

## 6. 后续替换计划（Phase 3：逐段替换顺序）
- 以新 facade + queue + reconcile 取代 WS incoming handling。
- 以 server-api/state/crypto adapters 取代 replay（A 路径）list path。
- 以新的 crypto/state adapters 取代 live decrypt（B 路径）。
- 以 presentation adapter wiring 取代 placeholder planning。
- 完成 parity 后移除 legacy facade 与 legacy pipeline 入口呼叫。
