---
type: evergreen
title: 待办 · 重复规则引擎
covers:
  - packages/shared/src/entitySchemas.ts
  - packages/shared/src/recurrence.ts
  - packages/shared/src/occurrence.ts
  - packages/client/src/lib/tasks/recurrence.ts
  - packages/client/src/lib/tasks/recurrencePresets.ts
  - packages/client/src/lib/tasks/jumpToCurrent.ts
  - packages/client/src/components/ui/MonthCalendar.tsx
  - packages/client/src/components/Wheel.tsx
contracts:
  - packages/shared/src/entitySchemas.ts
  - packages/shared/src/recurrence.ts
  - packages/shared/src/occurrence.ts
last-reviewed: 2026-09-18
---

# 待办 · 重复规则引擎

> [todo](../todo.md) 的重复规则**子文档**：`Recurrence` 字段契约、判定“今天是否待做”、终止条件、代理式完成（occurrence 账本）、预设门 UI。
> 不讲：Task 主体 schema/四分区/写入通道（见 [todo](../todo.md)）。

## 承上启下

- **上游**：用户在 `TaskDetailSheet` 经重复预设门设置规则（UI 文件 `pages/todo/RecurrencePresetSheet.tsx`/`RecurrencePresetList.tsx`/`CustomRecurrencePage.tsx` 由 [todo](../todo.md) 的 `pages/todo/**` covers 管辖，本文只描述其行为）。
- **下游**：`Recurrence` 作为 `Task.recurrence` 字段随 `tasks` 域同步（见 [todo](../todo.md#todo-s2)、[sync](../sync.md)）。
- **邻居**：[todo](../todo.md)（主题）。

## 1. `Recurrence` schema（`entitySchemas.ts:RecurrenceSchema`）

```ts
{
  freq: "daily" | "weekly" | "monthly";
  interval: number;            // 正整数，schema 上限 999
  byWeekday?: number[];        // ISO 周几：1=周一 … 7=周日；weekly 必填，min length 1
  byMonthday?: number[];       // 1..31 或 -1（月末）；monthly 必填，min length 1
  time?: string;               // 本地 HH:mm，仅展示/计划语义
  basis: "due" | "completion";
  count?: number;              // 1..999，与 until 互斥
  until?: string;              // UTC ISO，语义为本地日期零点
}
```

`superRefine` 交叉约束（`entitySchemas.ts:RecurrenceSchema`）：

- `weekly` 必带 `byWeekday`，**不得带 `byMonthday`**。
- `monthly` 必带 `byMonthday`，**不得带 `byWeekday`**。
- `daily` 不得带 `byWeekday`/`byMonthday`。
- `count` 与 `until` 互斥。
- `basis="due"` 按计划日判断下一次；`basis="completion"` 从上次完成日往后推。

## 2. 判定“今天是否待做”（`shared/src/recurrence.ts`）

- **`isDueNow` 用系统本地日序号**（`shared/src/recurrence.ts` / `placement.ts`），基于系统本地时区，**不是 `APP_TIME_ZONE`**——让“今天待做”跟用户本地日历一致，不受 UTC 日期切换影响。
- 一次性任务的 `scheduledAt` 也用系统本地 `getFullYear/Month/Date` 解析（`tasks.ts`），刻意不用 `APP_TIME_ZONE` 的 `getDateString`，避免跨夜边界非确定性顺序。
- 工具：`isDueNow` / `currentDueDateString` / `currentDueDayFor` / `recurrenceSummary` / `isRecurrenceFinishedAfter`（均在 `shared/src/recurrence.ts`）。

<a id="todo-recurrence-s3"></a>

## 3. 终止条件与代理式完成（`shared/src/occurrence.ts` + `lib/tasks.ts`）

模板**不承载任何完成态**（§9.2 起旧 `completeTask` 衍生/终结转化路径已退役）；完成、耗尽、到期日全部由 occurrence 账本承载：

- **完成模板 = 代理到「最新那一发」**：client `toggleTaskDone`（模板 root）与 server agent `done=true` 都先完成 active occurrence；无 active 时，server 只按 `materializeDue` 物化到期发，下一发在未来或已耗尽则回 409 `RULE_NOT_DUE`。client 是人的显式入口，会在 `materializeDue` 无到期发后继续按 `nextDueDate` 强制物化下一发并立即完成；只有规则已耗尽时 no-op。模板的 `done`/`lastDoneAt`/`completedCount` 永不推进（沦为纯遗留字段，读方一律不认）。
- **终结（耗尽）由账本判定**：`isRuleExhausted`——count 腿数「计入账本的已处理发」条数（skip 计入配额），until 腿看最新游标后是否再无发生。耗尽的模板**保留 `recurrence` 原样**，由 `listTasks` 按账本沉入 completed 桶（`completedAt=null`，排在有完成时刻的行之后），不再就地转化。
- **完成基准日 = occurrence 的 `scheduledAt`（应发生日）**：游标从已处理发序列推导（`nextDueDate`）；`completedAt` 记实际点击时刻（进已完成区/统计），两个字段语义分离。due basis 仍按应发生日顺延；completion basis 从实际完成时刻推，人工提前完成会把整条链提前。过期完成逐次追平（`materializeDue` 一次只补最早未处理一发）。
- **逾期保留**：`until` 已过但仍有逾期未完成发生时，留在“今天”区（`placement.ts` 的 `hasOutstandingUntilOccurrence`，legacy 兜底口径）。
- **模板复选框只做代理反馈**：重复模板复选框恒不长期勾选/不划线；有下一发（含未到期）即可点击，短暂显示已勾反馈并代理完成 occurrence。已耗尽无下一发时置灰。提前完成不加确认、不节流、不加“提前”徽标；事后靠 occurrence 的 `scheduledAt`（应发生日）与 `completedAt`（实际完成时刻）区分。
- **重锚 = 移锚点 + 删活跃发，历史发保留但不计入**：改 `recurrence` 或 `startAt` 视为重新锚定——`updateTask` 把 `startAt` 移到显式新值或当下，同事务级联删除该 rule 的活跃 pending occurrence 及其 children，再按新规则即时尝试物化。引擎只把 **`scheduledAt` 不早于锚点（`startAt` 本地日）** 的已处理发计入 count 配额与游标（`countedProcessedOccurrences`）；锚点前的历史发保留为账本事实但不再影响新周期（#4 方案 b）。锚点当天的发仍计入，故同日重锚不会重发同日、不撞确定性 id。规则/起始日未变则保留进度。转普通（`none`）或一次性排期（`scheduled`）也同事务清孤儿 occurrence。
- <a id="todo-recurrence-gate"></a>**物化闸：本会话没和服务器对过账就不物化**（`lib/tasks.ts` 的 `shouldDeferMaterialization`）。离线跨天的设备冷启动时本地账本可能落后好几天，而 `materializeDue` 是「逐次追平」的：它会把一个 **别的设备早已完成 / 跳过** 的日子当成「最早未处理的一发」重建出来。确定性 id 只保证不重复建行，**不保证状态一致**：这条幽灵发是 `done=false`，推上去被服务端完成语义守卫拦下（见 [sync 守卫如实回执](../sync.md#sync-guarded-preserved)），本地却仍是 pending，于是今天区永久挂着一条逾期红字发。
  闸的尺度：**云同步开着 且 本会话尚未对账**才拦（`hasSyncAttemptThisSession`，进程内状态、冷启动天然复位）。同步**失败也算对过账**（`regularSync` 的 finally 置位），离线设备不会被无限推迟；云同步没开时本地即唯一真相，直接放行。被闸挡下时记一笔**欠账**（`hasDeferredMaterialization`），`useSync` 在对账结束后（成功或失败）**只补跑欠账那一次**，否则单设备用户在切走又切回之前看不到今天的重复任务。**不能每轮同步都无条件补跑**：物化是 `tasks.filter()` 全表扫，塞在同步返回的关键路径上会打乱别的页面的时序（速记页「回到最新」的窗口竞争对这类插队敏感）。
- **跳到本次（一次放弃落下的发）**：逐次追平是默认行为；任务详情页在当前 pending 那发不是「最近一次 ≤ 今天」时给「跳到本次」。`planJumpToCurrent`（`lib/tasks/jumpToCurrent.ts`，纯函数）从当前发起模拟「跳过 → 下一发」直到下一发 > 今天或规则终结，本次可能是几天前（周规则）；`jumpRuleToCurrent`（`lib/tasks.ts`）在一个事务内把现存的待处理发改 `skipped`（update + skip op，与 `markOccurrenceSkipped` 同形），其余日期直接以 `skipped` 建行（不克隆子任务），最后照常物化本次。终态与逐次跳过相同，`count` 配额照常计入。受[物化闸](#todo-recurrence-gate)约束：闸未开时拒绝。不提供撤销——硬删发次会让游标回退、引擎按确定性 id 把它重新物化成未勾选，所以界面先确认、报清跳几次与从哪天起。
- **occurrence 物化 + today 切读（P3）**：`runMaterialization` 遍历重复规则，对无活跃 pending occurrence 的 rule 调 `materializeDue` 写一条 occurrence，并克隆模板当前 children 为 `parentId=occurrence.id` 的 occurrence children（确定性 id `${occ.id}:child:${templateChild.id}`，保留标题 / tags / 顺序，`done=false`、`completedAt=null` 起步，不继承模板子任务完成态）；children 仅在 occurrence **创建事务**内按确定性 id 克隆一次；模板 mid-cycle 新增的子任务**下一发**才带上；用户删除的 occurrence child **不会被补回**。（勾模板子任务仍会按确定性 id 兜底建镜像，那是 `toggleTaskDone` 的独立路径。）并发调用合并为模块级 in-flight Promise，写事务内二次检查。物化时机：冷启动 bootstrap、跨日 timer、focus、visibilitychange、规则重锚保存后、单发完成/删·跳后即时触发。`listTasks` 的 today 桶只含 pending occurrence（`ruleId!==null && !skipped && !done`），重复模板退 scheduled 管理区、不投影 today；skipped occurrence 不进活跃桶。
- **规则行子任务勾选映射**：scheduled 管理区展开重复模板时，模板子任务只提供标题 / 结构；复选框显示和点击代理到该 rule 名下 **active（未完成未跳过）那一发**的确定性 occurrence child。无 active 发（含最新一发已完成、下一发未物化的空档期——规则行代表下一发，子任务显示全新未勾）时复选框置灰；写入层 `toggleTaskDone` 的代理选发仍走 `latestOccurrenceForRule`（无 active 回看最新已处理发），但空档期 UI 已置灰不可达。目标 child 缺失时 `toggleTaskDone` 在同事务内按 `${occ.id}:child:${templateChild.id}` 兜底创建并写 `tasks/create` syncLog。模板子任务本体不承载完成态，历史脏 `done=true` 不再影响规则行显示，也不会污染未来物化。
- **单发动作**：勾 occurrence 无需新代码（`recurrence=null` 天然走 `toggleTaskDone` 非重复分支）。删·跳 = `markOccurrenceSkipped`（置 `skipped=true` 留痕、写 update syncLog，不删行让 P2 游标前进）；`TodoPage.remove` 对 `ruleId!==null` 的 occurrence 调 `markOccurrenceSkipped`，其余行走 `deleteTaskCascade` 级联删除。`done` / 已 `skipped` 的 occurrence 从详情抽屉删除同样走 `markOccurrenceSkipped` 留痕（保留 `done`/`completedAt` 不翻面）。撤勾 done occurrence（reopen）会在同事务删掉同 rule 后来物化的 active 发及其 children——它是这发完成的推进产物，删除后游标回退一格、保证同 rule 至多一条 active。
- **删除级联**：`deleteTaskCascade` 是「懂规则的删除」——删重复模板时连清其名下活跃 pending occurrence 及 children（done/skipped 历史发留作账本事实）；删模板子任务时连清活跃发里按确定性 id 物化的镜像子任务（done 历史发的快照不动）。全部同事务写 delete syncLog。
- `scheduleTask`/`unscheduleTask` 拒绝重复**模板**与 **occurrence**（换池/排期通道）：模板的排期由重复规则管理，server 端 schedule 端点回 409 `TASK_RECURRING_USE_RULE`；occurrence 的 `scheduledAt` 同时是账本应发生日游标，通道不受理，回 409 `TASK_OCCURRENCE_NOT_SCHEDULABLE`。`occurrence` 的改期是未来独立动词，届时需先把「排期」与「应发生日」拆成两个字段，**不在此禁之列**。

## 4. 预设门 UI（行为）

重复设置走“徽章 → 预设门 → 自定义整页”：

- 常用 每天/工作日/每周/每月/月末 一击写入；复杂规则进 `RecurrencePresetSheet` → `CustomRecurrencePage`（z=70 全屏）。
- 逾期重复模板从详情抽屉打开重复设置时，预设门和自定义页默认用今天作为锚点；从“今天”区把旧逾期改成“每天”等新规则时，会从今天重新开始，而不是继续显示旧到期日。
- `preserveHitDays`（`recurrencePresets.ts`）保留多周几/多月号/`byMonthday:[-1]` 月末，不因打开/完成而静默降级。
- `CustomRecurrencePage` UI 限制 `interval`/`count` 1..99（schema 允许 1..999，UI 更严）；时间滚轮用共享 `components/Wheel.tsx`，月号选择用 `components/ui/MonthCalendar.tsx`。这两个共享组件消费 [design-language](../design-language.md) token 与 `td-num` 数字角色；样式迁移不改变重复规则的取值、锚点或保存语义。
- “仅某天”预设通过 `applyRecurrenceChoice()` 一次写成普通排期任务（非重复）。
- **`ruleId` 与 `recurrence` 互斥，防线只在这层 UI**：occurrence 的重复编辑一律重定向到它的规则模板；孤儿 occurrence（`ruleId` 指向已不存在的模板）把可点入口降级为静态说明「重复规则已删除，不能在这里改」。降级是有意的——回退到 occurrence 自身会让保存把 `recurrence` 写进这一发，就地造出混合体行。写路径本身不设防：`updateTask` / `applyRecurrenceChoice` 不校验，sync tasks 域无 `validate`，故这条不变量由“不给入口”维持、不由代码强制。混合体行仍删得掉（`deleteTaskCascade` 兜底）、能自愈（预设门选“不重复”清掉 `recurrence`）。

## 5. 模块速查

| 入口 | 职责 |
|---|---|
| `shared/src/recurrence.ts` | `isDueNow`/`currentDueDateString`/`currentDueDayFor`/`recurrenceSummary`/`isRecurrenceFinishedAfter`（client `lib/tasks/recurrence.ts` 为 re-export 垫片） |
| `shared/src/occurrence.ts` | occurrence 物化引擎纯函数：`occurrenceId`/`materializeOccurrence`/`isRuleExhausted`/`nextDueDate`/`materializeDue`/`latestOccurrenceForRule`（零副作用；耗尽/游标通常只计入 `startAt` 锚点后的已处理发，completion 提前完成链可继续纳入锚点前的派生发；为 today 切读、代理式完成和规则行子任务代理提供地基） |
| `lib/tasks.ts`（P3 新增） | `runMaterialization`（遍历 rule → `materializeDue` → 写 occurrence + occurrence children，in-flight 合并）、`markOccurrenceSkipped`（删·跳这一发并即时物化下一发）、`toggleTaskDone`（pending occurrence 完成后即时物化下一发；重复模板 root 在无 active/到期发时可强制物化下一发并完成；规则模板子任务重定向到当前可代理 occurrence child）、`updateTask` 重锚级联删活跃 occurrence 并即时物化、`applyRecurrenceChoice` none/scheduled 清孤儿 |
| `lib/tasks/recurrencePresets.ts` | 预设↔Recurrence 映射 + `preserveHitDays` |
| `components/ui/MonthCalendar.tsx` | 月号选择日历 |
| `components/Wheel.tsx` | 共享时间滚轮（被重复规则等复用） |
| 预设门 UI | `pages/todo/{RecurrencePresetSheet,RecurrencePresetList,CustomRecurrencePage}.tsx`（covers 归 [todo](../todo.md)） |

**测试**：`shared/src/recurrence.test.ts`（由 client 迁入）、`lib/tasks/recurrencePresets.test.ts`、`lib/tasks.recurrenceChoice.test.ts`（点号文件，在 `lib/` 下不在 `lib/tasks/`）、`pages/todo/{RecurrencePresetSheet,CustomRecurrencePage}.test.tsx`、`components/ui/MonthCalendar.test.tsx`、`components/TimeRangeWheelPicker.test.ts`。

> `TimeRangeWheelPicker.test.ts` 指向的组件已改名为 `Wheel.tsx`（历史遗留），两组件名都可能在测试里出现。
