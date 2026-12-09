---
type: evergreen
title: 同步 · 观测与排障
covers:
  - packages/client/src/components/SyncTimingsPanel.tsx
  - packages/client/src/components/ArbitrationBanner.tsx
  - packages/client/src/sync/resourceTimingCache.ts
  - packages/client/src/lib/recovery/pendingReports.ts
  - packages/client/src/lib/recovery/syncFailureReport.ts
  - packages/client/src/lib/recovery/syncFailureRuntime.ts
  - scripts/ios-report.mjs
  - packages/client/src/lib/usage/featureUsage.ts
  - packages/client/src/lib/usage/features.json
  - scripts/usage-report.mjs
  - scripts/usage-inventory.mjs
contracts:
  - packages/client/src/components/SyncTimingsPanel.tsx
  - packages/client/src/components/ArbitrationBanner.tsx
  - packages/client/src/db/index.ts
  - packages/client/src/lib/storageKeys.ts
  - packages/client/src/sync/engine.ts
  - packages/client/src/sync/phaseTimings.ts
  - packages/client/src/sync/scheduler.ts
  - packages/client/src/sync/transport.ts
  - packages/client/src/hooks/useSync.ts
  - packages/server/src/routes/admin/sync.ts
  - packages/server/src/routes/sync.ts
  - packages/server/src/routes/syncLog.ts
last-reviewed: 2026-10-13
---

# 同步 · 观测与排障

> 母主题：[sync](../sync.md)。
> 本文是一条纵切读者路径：同步已经发生或变慢时，如何从日志、耗时和服务端审计定位慢点。
> 不讲 push/pull 协议、域登记簿或调度器设计；分别见 [sync](../sync.md)、[domain-registry](domain-registry.md)、[realtime-and-scheduler](realtime-and-scheduler.md)。

## 1. 两套同步日志

| 表 | 在哪 | 作用 |
|---|---|---|
| Dexie `syncLog` | 客户端 IndexedDB | 待同步队列；`synced=0/1/2`（0=待上传，1=已同步/已放弃，2=死信隔离）；仅 `synced=0` 会被 push |
| SQLite `sync_logs` | 服务端 | 运维审计；记录每次 push/pull 及相关观测摘要 |

客户端每轮有实际动作的 `regularSync`（补差或 push+pull）会向 `/api/admin/sync-logs` 写审计摘要；这条上报是 fire-and-forget，不 await、不阻塞同步返回，自身吞错。它走 admin 鉴权、admin 限流，并与 `X-Confirm` 清空确认处在同一管理命名空间。

`/api/admin/sync` 读取最近 50 条服务端 `sync_logs`。客户端 cursor key 集中在 `packages/client/src/db/index.ts`（`LAST_SYNCED_SEQ_KEY`），`resetSyncCursors()` 清理读数并顺手清理遗留 key `timedata_last_synced` / `timedata_legacy_snapshot_sync`。

**syncLog 卫生**：未同步查询统一走索引（`where("synced").equals(0)` 或 `[tableName+synced]`），不做全表 `.filter()` 扫描。`synced` 用数字（`0|1|2`）正是为可索引而设。`synced=1/2` 历史行由每轮成功同步收尾的 `pruneSyncedLogs()` 按 7 天窗口清理；no-op 早退分支不清理，保持零写入。清理失败不算整轮同步失败，也不占同步窗口。

**「待同步 0 条」不等于本地写入都已到达服务端**：`synced=1`（已放弃本地主张）与 `synced=2`（死信隔离）都已移出上传队列，两者都不计入 `unsyncedCount`。被[隐式删除守卫](../sync.md#sync-unseen-delete-guard)拦下的写入属这一类——它的内容快照落在 Dexie `arbitrations`（主键 `[tableName+recordId]`，`listPendingArbitrations()` 读取），`disposition` 区分两种归宿：`pending` 对应 `synced=2`、等用户裁决，`discarded` 对应 `synced=1`、主张已放弃而仅留内容备查。字段契约见 [data-model](../data-model.md) §Dexie schema。**`syncLog` 的 `synced=1/2` 行走 7 天回收窗口，而 `arbitrations` 不参与该回收**：日志被回收之后，快照是唯一还留着原始 payload 的地方。

**服务端回执的 key 按两级匹配落到本地 change 上**：精确三元组（表名:记录 id:action）优先，落空后按「表名:记录 id」回退——`action` 那一位由服务端按落库结果改写是允许的（客户端推 `create`、服务端按已有行判成 `update`），精确匹配随之落空。回退只在唯一命中时才认；「一批 changes 里同一条记录至多一条」由 `compactSyncLogs` 的分组与 `beforePush` 的 `includedCategoryIds` 去重共同保证。**回执一条都对不上本地 change 时**（连回退也不中），409 原子拒收路径把这批就地隔离（`synced=2`）并存一份 `disposition="discarded"` 的快照，而不是让整条同步链停摆——排障时的表征是「待裁决区多出一批 discarded 存档、同步本身照常继续」。

**`requeueQuarantinedSyncLogs()` 只重新入队没有待裁决存档的死信**：`disposition="pending"` 的存档所指向的日志被跳过，也不计入返回值。理由是那类死信重推即等于放行——拒收当轮必然触发一次回声 pull（`canSkipEchoPull()` 遇到任何 issue 即返回 false），游标随之推进；此后重推同一载荷时[隐式删除守卫](../sync.md#sync-unseen-delete-guard)的判据不再命中，服务端放行，净效果是一次静默删除。**该判据只能由用户裁决解开，不能由重新入队解开**，这条排除是它的实现方式。

## 2. 被拦下的写入在界面上的出口

时间轴页（`/`）在 `arbitrations` 存在 `time_entries` 行时显示一条常驻横幅（`ArbitrationBanner`）。它的数据源是 `SyncContext` 的 live query，**与「上一轮同步的结果」无关**——因此不随同步轮次消失，这正是它与设置页那条依赖 `lastResult.pushIssues` 的提示的分工。横幅只呈现最近一条（按 `rejectedAt` 倒序），给两个动作：把时间轴切到该记录所在日期，以及清掉这一行存档（`clearPendingArbitration(tableName, recordId)`，按复合主键只清当前这条——只传 recordId 会误删同 id 的别表行）。存档解不出 `startTime` / `endTime` 的行（含序列化失败留下的 `__serializeFailed` 存根）被跳过。

**横幅必须写明「原样再保存会删掉云端记录」，这不是文案偏好而是机制**：拒收那一轮必然触发一次回声 pull（`canSkipEchoPull()` 遇到任何 issue 即返回 false），云端那些记录因此已经落到本地——设备「见过」它们了，而[隐式删除守卫](../sync.md#sync-unseen-delete-guard)的判据正是「见过没」。用户此后再保存同一时段的记录，判据不再命中，服务端放行并执行重叠删除。语义上这是用户的意图（看过冲突仍坚持保存），而横幅那句警告是它**唯一**的告知点。

时间流里那条未能上传的记录由 `Timeline` 的 `conflictEntryIds` 标出，`TimeSlot` 渲染 `data-slot-conflicted`，与 `highlighted` 同构但不带它的 `scrollIntoView` 副作用。**分类删除被拦下的那类不进入这条链路**——它没有时间点可回，只留在设置页的同步问题列表里。

## 3. 分段耗时观测

`useSync.sync()` 每轮用 `createPhaseRecorder()`（`packages/client/src/sync/phaseTimings.ts`）给 status / push / pull / bumpApply 阶段计时。写后路径只有 push/pull；补差路径有游标时只有 pull（status 预查只留给无游标设备，见 [ADR 0037](../../adr/0037-incremental-sync-skips-status-preflight.md)），无游标时 status/pull；SSE bump payload 就地应用只有 bumpApply。无论成功还是失败，收尾都会落一条 `SyncTimingEntry` 到 localStorage `timedata_sync_phase_timings` 环形缓冲（最多 20 条，最新在前）。

`SyncTimingEntry` 的诊断字段来自调度器 `SyncExecutorMeta`、SSE 连接态与本轮实际请求：`waitMs`（executor 触发前排队时长）、`reason`（`SyncRequestReason`）、`connection`（触发时的 `SyncStreamState`）、`transport`（`web`、`native-android` 或 `mixed`）和可选 `protocol`。`getSyncTimings()` 读取时做逐元素 shape 校验，坏元素丢弃；`phases` 允许携带未知阶段键，存量旧数据无需迁移。

设置页同步卡片展示最近一次各阶段耗时、p50/p95，以及最新一条的 `waitMs` / `reason` / `connection` / `transport`。带 push 或补差的那一轮，客户端审计日志会多写 `action: "phase_timings"`；服务端侧 push/pull 在 `sync_logs.detail.timings` 记录 parse / validate / apply / read / total 等阶段耗时。这套观测纯附加，不改变任何同步判定或行为。

**失败轮也有记录**：`useSync` 每轮收尾把结果报给 `lib/recovery/syncFailureRuntime.ts` 的追踪器——一段连败的前 5 轮各攒一条 `action: "sync_error"`（`streak` 连败序号、`reason` / `transport` / `connection` / `waitMs` / `totalMs` / `phases`、`kind` = `timeout` | `network` | `http_<status>` | `abort` | `other`、`cause` = 底层异常前 120 字，原生通道是 Java 异常名，分 DNS / 建连 / 读超时靠它），连败后首次成功攒一条 `action: "sync_recovered"`（总连败轮数 `streak`、从首败起算的 `outageMs`、恢复那轮的 `reason` / `transport`）。每段封顶 5 条是为了断网时不把 30 条的待发送队列挤满；真实轮数看 `sync_recovered.streak`。连败计数只在内存里，重载即清零。

**安卓双车道的读法**（[ADR 0038](../../adr/0038-android-sync-dual-lane.md)）：本轮只要发过第二车道，本机计时、`sync_error`、`sync_recovered` 都带 `lanes { backupFired, backupWon }`——发了几次备份、其中几次是备份先回。没有连败、但有请求被第二车道救回（`backupWon > 0`）的成功轮另攒一条 `action: "sync_lane_rescue"`（`reason` / `transport` / `totalMs` / `lanes`，10 分钟最多一条，期间被压掉的轮数记在下一条的 `suppressed`）。`transport` 记的是实际答复的车道：WebView 主路被原生救回会记成 `native-android` 或 `mixed`，不再恒记主路。判读：`sync_lane_rescue` 多而 `sync_error` 少 = 双车道在起作用；`sync_error` 里 `lanes.backupFired > 0` 且 `kind = timeout` = 两条车道一起卡，是线路级拥堵，双车道救不了。

同一条上报通道还搭载几类与同步无关的客户端观测：冷启动分段 `action: "cold_start"`、调度器看门狗现场 `action: "scheduler_probe"`、一次打开的全程 `action: "open_session"`。 键盘探针会话 `action: "kbd_session"`（设置 → 数据 → 高级 · 诊断 打开后才产生，每次打开最多 20 条；字段与读法见 [design-language/invariants 第 12 条](../design-language/invariants.md)，报告走 `node scripts/kbd-report.mjs`）。 功能计数 `action: "feature_usage"`（workbench-slim 阶段2）：端上按「应用时区日期 → 功能键 → 次数」累计在 localStorage `timedata_feature_usage`，启动与每次计数时把今天之前的每一天合成一条上报（`detail = {v:1,id,day,b,c}`，超 1000 字符按键拆多条）后删掉本地那天；页面每次打开应用每页计 1 次，动作每次计 1 次，计数异常一律吞掉。功能登记表 `lib/usage/features.json`（键、名称、登记日、判死线 window/min、页面的路由模式）由结构闸测试 `featureRegistry.test.ts` 守：`AppRoutes` 新增页面不登记、源码里计数用了未登记的键、登记了动作键却没人计，客户端测试即红。月报 `node scripts/usage-report.mjs`（30/90 天次数、最后使用日、留 / 候删 / 数据不足），一次性盘点 `node scripts/usage-inventory.mjs`（服务端各域表近 30/90 天新建与改动），都只读生产库。它们不单独发请求，先攒在 localStorage `timedata_pending_reports`（上限 30 条），随下一次带上报的同步轮一起 POST；因此服务端 `timestamp` 是上报时刻而非发生时刻，同一秒出现多条即是一次补投。

读这条通道的数据前先认三件事：

- **每条记录带 `id`，服务端会收到重复**。`bump` / `push` / `pull` 三处各自 fire-and-forget 地投递，同一条报告可能落库两三次；按 `id` 去重是唯一可靠的办法，早期没有 `id` 的记录只能按 device+action+detail 全等判重。
- **发送成功只删「这一批发出去的那几条」**，不整清队列——发送在途时新攒的记录会被一起抹掉，那是静默丢数据。在途期间新来的发送只带自己的 logs，不重复搭队列。
- **被挤出和被拒收的都计在 `timedata_dropped_reports`**，随下一条 `open_session` 的 `dropped` 字段上报。没有这个数，「没有坏数据」和「坏数据被丢了」在报告里长得一模一样。

`open_session` 一条记一次打开：`kind`（cold / resume）、`ttiMs`（打开到能点）、`syncMs`（新数据到达）、`endedBy`（complete / cap / hidden / reload）、`net`（本次打开首个同步读请求——status 或 pull，取发起最早者——的建连 / 首字节 / 传输，来自 `sync/resourceTimingCache.ts` 的 `syncNetTimingSince`）、`storageMs` / `storageErr`、`dropped`。资源计时走 PerformanceObserver 缓存而不是 `getEntriesByType`——后者的缓冲有 250 条上限，满了新条目不入。

**两处接线断了，指标会静默变空而不是报错**，排查时先确认它们还在：`main.tsx` 里的 `installResourceTimingCache()` 一旦没装，`net` 全为 null，报告 M3 的建连 / 首字节列整列是「—」，看起来像服务端没发 `Timing-Allow-Origin`；`SchedulerWatchdog` 里订阅 `phaseTimings` 的 `onSyncTimingRecorded` 一旦被当成死代码删掉，`syncMs` 恒为 null、三件事永远齐不了，M3 会整列变成「> 20 s」，看起来像网络全挂。两者都不会抛错、不会有测试变红。

固定口径的报告由 `node scripts/ios-report.mjs` 出（用法见 [development/commands-and-testing](../development/commands-and-testing.md)），它按构建号 × 设备分组、剔重、剔后台噪声，再把端上分段与服务端 `api_request_logs` 摆在一起对表；回前台的 M2 按 `open_session.transport` 的信道账拆成「兜底过 / 信道正常」两列，卡死记录按 `transport`（换道钩子）或 `paired`（更早的配对钩子）识别诊断字段。看门狗的探针累计计数存 `timedata_scheduler_probes`，跨重载存活，两条 `scheduler_probe` 记录的 `probes` 之差等于期间探针总次数——这是队列上限会挤掉早期记录时仍然可信的唯一分母。字段含义与判定机制见 [ios/scheduler-resilience](../ios/scheduler-resilience.md)。

## 4. 同步慢排查入口

同步指示灯开始闪只说明客户端进入了同步轮次，不能据此判断慢在调度器、网络还是服务端。排查先固定一条完整时间线（触发动作、指示灯开始、最新数据可见），再按以下顺序对同一轮数据取证：

1. **先看 `reason` 与 `waitMs`**：回前台问题应看到 `reason=resume`。`waitMs` 本身已接近用户感知延迟时，慢点在 executor 之前，优先查上一轮单飞、scheduler 防抖/退避和生命周期接线；入口是 [realtime-and-scheduler](realtime-and-scheduler.md) 第 2 节。
2. **再看客户端阶段**：`waitMs` 很小而 `status` / `pull` 很大，说明同步已及时启动，长尾在请求阶段。`transport` 记的是实际答复的车道：Android resume 的增量补差以原生为主路，正常记 `native-android`，被 WebView 备份救回时记 `web`；其余原因以 WebView 为主路，被原生救回时记 `native-android`；同一轮里两条车道都答复过（如 Web push 后原生 pull、或 native status 后退到 `sinceSeq=0` Web 全量 pull）是 `mixed`。和预期不符时先看本轮 `lanes`（见上文「安卓双车道的读法」），再核对触发原因、平台、插件可用性和是否走全量拉取。
3. **客户端与服务端对表**：把设置页阶段耗时与服务端 `sync_logs.timings`、请求审计到达时间 / 次数放在同一时间窗。客户端阶段长而服务端 `totalMs` 只有毫秒级，瓶颈在请求到达服务端之前或响应返回客户端之后，继续查 WebView/原生连接、DNS、VPN/TUN、代理、TLS、CORS 预检；两边同时长才优先查 server/SQLite。服务端完全没有对应请求时，也不能把等待归因于数据库。
4. **最后按平台做对照**：同一服务端、同一网络下比较 Web/PWA 与 Android APK，并重复采样看 p50/p95，不用单次秒表下结论。Android 原生 HTTP 只绕过浏览器 CORS enforcement 和 WebView 连接栈，不绕过系统 DNS、VPN、代理、TLS 或服务端链路；网络边界见 [deployment](../deployment.md) 与 [android](../android.md)。

**pull 返回的 changes 条数少于账本区间跨度是正常现象，不是丢数据**：`readChangesSinceSeq` 跳过两类账本记录——读不到当前业务行的（已被后续变更覆盖或删除），以及 `table_name` 已不在域登记簿的（账本只增，已退役域的历史记录永久保留，见 [domain-registry](domain-registry.md)）。游标 `nextSinceSeq` 按 seq 号前进而非按 change 数前进，因此**响应里的 seq 跳号本身不构成故障信号**；判断是否真丢数据要比对具体 record，不能数条数。

取证最小集是：客户端最近一条 `waitMs/reason/connection/transport` 与 status/push/pull 分段、服务端同时间窗的 sync/request logs、APK build id、Android 当时的 VPN/代理状态。先完成这组对表，再决定改 scheduler、transport、CORS/网络还是 server；不要从“安卓慢”直接跳到全局启用 CapacitorHttp，也不要在请求可能已经发出后盲目换 transport 重发写请求。
