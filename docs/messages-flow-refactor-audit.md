# Messages Flow 重构验收盘点与 Code Review 报告（重做版）

1. 审查范围与方法
- 目的：依现有 repo 状态验收 messages-flow 重构成果，确认 A-route/B-route/Facade/UI boundary 是否符合规格。
- 背景（必述）：
  - 本专案 message flow 已重构为 messages-flow，并强制分离 A-route(replay) 与 B-route(live decrypt)。
  - A-route：vault-only 解密；不得推进 DR；不得 vaultPut；不得直接触发 B-route；只能产生 missing-key 讯号。
  - B-route：live decrypt；可推进 DR；可 vaultPut incoming；可 append timeline；restore/catch-up/gap queue 属 B-route 职责。
  - UI/lifecycle/WS 只能透过 facade 进入 message flow。
  - legacy 档案存在不等于 runtime 仍使用。
- 方法：只读取证（git/rg/sed/ls/cat），不修改程式码、不跑测试、不启服务。
- 证据指令（只读）：
  - `git rev-parse --abbrev-ref HEAD`
  - `git status --porcelain`
  - `git log -10 --oneline --decorate`
  - `ls -R docs | rg "messages-flow"`
  - `rg -n "messages-flow" web/src/app/features`
  - `rg -n "runLiveWsIncomingMvp|createLiveStateAccess|ensureLiveReady|decryptIncoming|persistAndAppend" web/src/app/features/messages-flow`
  - `rg -n "listSecureAndDecrypt|syncOfflineDecryptNow|triggerServerCatchup|restore-coordinator|gap" web/src/app/features`
  - `rg -n "runLiveWsIncomingMvp|listSecureAndDecrypt|syncOfflineDecryptNow|vaultPut|restorePipeline|gap|commitEvent" web/src/app/ui`
- 明确声明：本文件仅描述现况与可静态证明之结果，不含未来计划。

2. Repo 状态
- Branch：`rewrite-message-pipeline-live-skeleton`。
  - 证据：`git rev-parse --abbrev-ref HEAD` → `rewrite-message-pipeline-live-skeleton`。
- 最近 10 commits（hash + subject）：
  - `e50574d (HEAD -> rewrite-message-pipeline-live-skeleton) refactor(messages-flow): replace legacy facade file with messages-flow facade`
  - `fa52ef0 refactor(messages-flow): introduce messages-flow facade alias and update imports`
  - `ce09311 refactor(messages-flow): remove remaining LEGACY_DISABLED paths in facade`
  - `e15b91a refactor(messages-flow): wire facade entries to messages-flow after legacy retirement`
  - `88648fe refactor(messages-flow): retire legacy pipeline calls from facade`
  - `2c24486 feat(restore): add bounded Stage4 convergence waiter (manual)`
  - `094e255 chore(restore): normalize Stage4 progress schema for observability`
  - `e5ce0cd feat(restore): add Stage4 progress probe for catch-up observability`
  - `0b79d06 feat(restore): implement Stage3 DR holder batch hydrate`
  - `a79c62c feat(restore): implement Stage2 remote contact-secrets hydrate`
  - 证据：`git log -10 --oneline --decorate`。
- Git status：存在未追踪档案 `docs/messages-flow-refactor-audit.md`。
  - 证据：`git status --porcelain` → `?? docs/messages-flow-refactor-audit.md`。

3. 架构规格来源
- 实际读取的规格/文件：
  - `docs/messages-flow-architecture.md`
  - `docs/messages-flow-spec.md`
- 证据：`ls -R docs | rg "messages-flow"` → 显示上述档案存在。
- 如需引用其他规格：本次未读取 `docs/messages-flow-invariants.md`（未使用于判定）。

4. A-route 验收（严格）
A-route 定义依 `docs/messages-flow-architecture.md`（A 路径=replay，仅 vault，缺 key 只标记 vault_missing）。

4.1 A-route 不会 DR decrypt
- Layer 1（存在）：A-route 相关档案存在：`web/src/app/features/messages-flow/scroll-fetch.js`、`web/src/app/features/messages-flow/vault-replay.js`。
  - 证据：`rg -n "messages-flow" web/src/app/features`。
- Layer 2（引用）：`scroll-fetch.js` 只引用 `listSecureMessagesForReplay`、`decryptReplayBatch`；`vault-replay.js` 以 AES-GCM 解密。
  - 证据：`web/src/app/features/messages-flow/scroll-fetch.js` 的 `decryptReplayBatch` 呼叫；`web/src/app/features/messages-flow/vault-replay.js` 内使用 `crypto.subtle.decrypt`。
- Layer 3（runtime 可达）：UI → facade → scroll fetch → vault replay 的呼叫链。
  - 证据链：
    - `web/src/app/ui/mobile/messages-pane.js` 内多处 `legacyFacade.onScrollFetchMore(...)`。
    - `web/src/app/features/messages-flow-facade.js` 的 `onScrollFetchMore()` 呼叫 `messagesFlowScrollFetch(...)`。
    - `web/src/app/features/messages-flow/scroll-fetch.js` 呼叫 `decryptReplayBatch(...)`。
  - 判定：PASS（A-route 走 AES-GCM vault-only，未见 DR decrypt 呼叫）。

4.2 A-route 不会 vaultPut
- Layer 1（存在）：A-route 实作位于 `scroll-fetch.js`/`vault-replay.js`。
- Layer 2（引用）：A-route 档案中未出现 `vaultPut` 相关呼叫。
  - 证据：`rg -n "vaultPut" web/src/app/features/messages-flow/vault-replay.js web/src/app/features/messages-flow/scroll-fetch.js` → 无输出。
- Layer 3（runtime 可达）：A-route 呼叫链如 4.1；该链内未出现 vaultPut。
  - 判定：PASS。

4.3 A-route 不会 enqueue B-route
- Layer 1（存在）：A-route 与 B-route 档案分离（A-route 无 `live/` 依赖）。
- Layer 2（引用）：`scroll-fetch.js` / `vault-replay.js` 未 import `live/*` 或 `gap-queue`。
  - 证据：档案内 import 清单（`scroll-fetch.js`, `vault-replay.js`）。
- Layer 3（runtime 可达）：A-route 呼叫链未包含 `consumeLiveJob` 或 `commitBRouteCounter`。
  - 判定：PASS。

4.4 missing-key 讯号仅标记，不触发 live
- Layer 1（存在）：missing-key 标记存在于 A-route 解密结果。
  - 证据：`web/src/app/features/messages-flow/vault-replay.js` 将 `reason: 'vault_missing'` 放入 errors。
- Layer 2（引用）：`buildDecryptError(...)` 使用在 replay errors 中（`normalize.js`）。
- Layer 3（runtime 可达）：目前未找到 A-route errors 直接触发 live 的呼叫链。
  - 证据：`web/src/app/features/messages-flow/reconcile/decision.js` 对 `replay_vault_missing` 回 `NO_OP`，但未见 A-route 明确呼叫该 eventType。
  - 判定：PARTIAL（可确认 missing-key 标记存在，未证明其在 runtime 触发 live）。

5. B-route 验收（严格）
B-route 定义依 `docs/messages-flow-architecture.md`（live decrypt，list→decrypt→persist，预设关闭）。

5.1 B-route 入口位置
- Layer 1（存在）：B-route 档案存在：`web/src/app/features/messages-flow/live/*`。
- Layer 2（引用）：facade 引用 `consumeLiveJob`、`createLiveJobFromWsEvent`。
  - 证据：`web/src/app/features/messages-flow-facade.js` import 清单。
- Layer 3（runtime 可达）：
  - WS 入口链：`web/src/app/ui/app-mobile.js` → `legacyFacade.onWsIncomingMessageNew(...)` → `web/src/app/features/messages-flow-facade.js` 的 `onWsIncomingMessageNew()` → `consumeLiveJob(...)`。
  - 但因 `USE_MESSAGES_FLOW_LIVE = false`，实际执行会回落 `runLegacyHandler()`（见 5.3）。
  - 判定：入口可静态追溯，但 live path runtime 目前被 flag 阻断。

5.2 ready → fetch → decrypt → vaultPut → append 的闭环位置
- Layer 1（存在）：`runLiveWsIncomingMvp`、`createLiveStateAccess`、`ensureLiveReady`、`decryptIncomingSingle`、`persistAndAppendSingle` 存在。
  - 证据：`rg -n "runLiveWsIncomingMvp|createLiveStateAccess|ensureLiveReady|decryptIncoming|persistAndAppend" web/src/app/features/messages-flow`。
- Layer 2（引用）：`runLiveWsIncomingMvp()` 内按序呼叫 `ensureLiveReady` → fetch → `decryptIncomingSingle` → `persistAndAppendSingle`。
  - 证据：`web/src/app/features/messages-flow/live/coordinator.js`（函式内呼叫序）。
- Layer 3（runtime 可达）：仅当 `USE_MESSAGES_FLOW_LIVE = true` 且 decision 为 `TRIGGER_LIVE_MVP` 才会执行。
  - 证据：`web/src/app/features/messages-flow-facade.js` 的 `decideNextAction` + `consumeLiveJob` 判断。
  - 判定：闭环实作存在，但 runtime 预设关闭（见 5.3）。

5.3 disabled by default（flag）
- Layer 1（存在）：`USE_MESSAGES_FLOW_LIVE`、`USE_MESSAGES_FLOW_B_ROUTE_COMMIT` flag 定义存在。
  - 证据：`web/src/app/features/messages-flow-facade.js`、`web/src/app/features/messages-flow/policy.js`。
- Layer 2（引用）：WS incoming 时依 `USE_MESSAGES_FLOW_LIVE` 决定是否 run live 或回落 legacy handler。
  - 证据：`web/src/app/features/messages-flow-facade.js` `onWsIncomingMessageNew()`。
- Layer 3（runtime 可达）：预设为 `false`，因此 live path 不会被执行。
  - 判定：PASS（确定为 disabled by default）。

6. Facade 与 UI boundary 验收（严格）

6.1 UI 直接呼叫 pipeline 核心流程
- Layer 1（存在）：UI 档案存在于 `web/src/app/ui`。
- Layer 2（引用）：以指定指令搜寻 UI 中 pipeline 关键符号。
  - 证据：`rg -n "runLiveWsIncomingMvp|listSecureAndDecrypt|syncOfflineDecryptNow|vaultPut|restorePipeline|gap|commitEvent" web/src/app/ui`。
  - 观察：输出仅包含 `messages-pane.js` 的 `listSecureAndDecrypt` log 字串与多处 CSS `gap`，无 `runLiveWsIncomingMvp`/`syncOfflineDecryptNow`/`vaultPut`/`commitEvent`/`restorePipeline` 直接呼叫证据。
- Layer 3（runtime 可达）：未建立 UI 直接呼叫 pipeline 核心函式的 call chain。
  - 判定：PASS（未见 UI 直接呼叫核心流程）。

6.2 UI import legacy 模组分类
- 说明：允许存在 legacy module import，但需分类为 allowlist/blocklist；存在 ≠ 会执行 pipeline。
- 允许的 UI imports allowlist（非 pipeline 核心入口，仅 state/transport/receipt 维护用途）：
  - `web/src/app/ui/app-mobile.js` → `setMessagesWsSender`（设定 wsSend 依赖）
    - 证据：`web/src/app/ui/app-mobile.js` import；`web/src/app/features/messages.js` 的 `setMessagesWsSender()` 只设定 `deps.wsSend`。
  - `web/src/app/ui/app-mobile.js` → `resetAllProcessedMessages`, `resetReceiptStore`
    - 证据：`web/src/app/features/messages.js` 该函式只清空快取/receipt store，不含 decrypt 流程。
  - `web/src/app/ui/mobile/messages-pane.js` → `resetProcessedMessages`, `recordMessageRead`, `recordMessageDelivered`, `clearConversationTombstone`, `clearConversationHistory`, `getConversationClearAfter`, `getVaultAckCounter`, `recordVaultAckCounter`
    - 证据：`web/src/app/ui/mobile/messages-pane.js` import 清单；`web/src/app/features/messages.js` 内相关方法为 state/receipt/vault ack 管理。
- 禁止的 imports blocklist（pipeline 核心入口）：
  - `listSecureAndDecrypt`, `syncOfflineDecryptNow`, `triggerServerCatchup`（规格范例禁止 UI 直接呼叫）。
  - 证据：`rg -n "listSecureAndDecrypt|syncOfflineDecryptNow|triggerServerCatchup" web/src/app/features`（核心入口存在于 `web/src/app/features/messages.js`）；`rg -n "listSecureAndDecrypt\(" web/src/app/ui` → 无输出（UI 未 import/呼叫）。
- 判定：PARTIAL（UI 未直接呼叫核心入口，但仍 import legacy module；需以 allowlist/blocklist 持续约束）。

6.3 Facade 唯一入口与 runtime call chain
- Layer 1（存在）：facade 档案 `web/src/app/features/messages-flow-facade.js` 存在。
- Layer 2（引用）：UI import facade。
  - 证据：`web/src/app/ui/app-mobile.js`、`web/src/app/ui/mobile/messages-pane.js`、`web/src/app/ui/app-ui.js` 皆 import `legacyFacade`。
- Layer 3（runtime 可达）：
  - app lifecycle → facade：`app-mobile.js` 呼叫 `legacyFacade.onLoginResume/onVisibilityResume`。
  - WS → facade → flow：`app-mobile.js` → `legacyFacade.onWsIncomingMessageNew()` → `messages-flow-facade.js` → `decideNextAction` → `consumeLiveJob`（受 flag 阻断）。
  - scroll replay → facade → A-route：`messages-pane.js` → `legacyFacade.onScrollFetchMore()` → `messages-flow-facade.js` → `messagesFlowScrollFetch()` → `scroll-fetch.js` → `vault-replay.js`。
- 判定：PARTIAL（facade 入口存在且被 UI 呼叫，但 UI 仍直接 import legacy 模组做非核心行为）。

7. Restore pipeline 验收（严格）
- Layer 1（存在）：Stage0–Stage5 定义存在。
  - 证据：`web/src/app/features/restore-coordinator.js` 内 `STAGES = ['Stage0','Stage1','Stage2','Stage3','Stage4','Stage5']`。
- Layer 2（引用）：各 Stage 有明确 I/O 与 reasonCode。
  - 证据（摘要）：
    - Stage0：检查 MK/account token/deviceId，reasonCode `MISSING_CREDENTIALS`。
    - Stage1：`restoreContactSecrets()`，reasonCode `LOCAL_RESTORE_FAILED`。
    - Stage2：`hydrateContactSecretsFromBackup()`，reasonCode `SKIPPED_NO_BACKUP` / `REMOTE_HYDRATE_FAILED`。
    - Stage3：`hydrateDrStatesFromContactSecrets()`，reasonCode `DR_HYDRATE_FAILED` / `SKIPPED_NO_CONTACT_SECRETS`。
    - Stage4：`fetchSecureMaxCounter()` + `restoreGapQueue.enqueue()`，reasonCode `MISSING_DEVICE_ID` / `MAX_COUNTER_UNKNOWN` / `LOCAL_COUNTER_UNKNOWN`。
    - Stage5：`restorePipelineDoneTrace`。
- Layer 3（runtime 可达）：
  - `web/src/app/features/messages-flow-facade.js` 的 `onLoginResume()` / `onVisibilityResume()` 呼叫 `startRestorePipeline()`。
  - `web/src/app/ui/app-mobile.js` 呼叫上述 facade 入口。
- 收敛/convergence：
  - `waitForStage4Convergence()` 判定 `CONVERGED` / `TIMEOUT`。
  - 证据：`web/src/app/features/restore-coordinator.js`。
- 判定：PASS（阶段完整、reasonCode 明确、具 convergence）。

8. Commit-driven side effects 验收（严格）
- 规格原文要点（<=25 字）：
  - `"Presentation：placeholder 规划 + 解密后讯息套用 hook"`（出自 `docs/messages-flow-architecture.md`）。
- 补充说明：在 `docs/messages-flow-spec.md`/`docs/messages-flow-architecture.md` 未找到 `commitEvent` 或「副作用必须由 commitEvent 驱动」明确规范；此点仅能就现况做现象描述，不能视为违规。
  - 证据：`rg -n "commit|commitEvent" docs/messages-flow-architecture.md` → 无输出。

- 现况判断（基于 code evidence）：
  - `web/src/app/features/messages-flow/notify.js` 的 `createCommitNotifier()` 使用 commitEvent 驱动 unread/notification。
  - `web/src/app/features/messages-flow/presentation.js` 的 `handleCommitEvent()` 用于 gap placeholder resolve/reveal。
  - `web/src/app/features/messages-flow/live/state-live.js` 的 `persistAndAppendBatch()` 直接呼叫 `appendTimelineBatch()`（不依赖 commitEvent）。
- 判定：UNKNOWN（规格未明示 commitEvent 规范；仅能记录现象）。

9. 仍残留 legacy 的地方（可达风险）
- 入口仍可导向 legacy pipeline：未找到可静态证明的 runtime call chain 进入 `listSecureAndDecrypt/syncOfflineDecryptNow/triggerServerCatchup`。
  - 证据：`rg -n "listSecureAndDecrypt" web/src` 只有 `web/src/app/features/messages.js` 内部与 UI log 字串；UI 未直接呼叫。
- 可选清理（非 runtime 风险）：
  - `web/src/app/features/messages.js` 存在完整 legacy pipeline，但未被 UI 直接呼叫；可列为后续清理对象。

10. 结论
- 结论：PARTIAL。
- 支撑证据：
  - Facade 入口路径清晰且 UI 透过 facade 进入 A-route/B-route（第 6 节）。
  - B-route live 预设关闭，WS incoming 仍回落 legacy handler（第 5 节）。
  - UI 未直接呼叫 pipeline 核心流程，但仍存在 legacy module import（第 6 节）。
- 判断：仍需完成 boundary/flags（例如 live flag 启用前的安全性确认与 UI 依赖整理）后，才适合进入正式 Debug。
