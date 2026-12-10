---
type: evergreen
title: 目标层 · 目标页与「目标下一步」
covers:
  - packages/client/src/pages/goals/GoalBoardPage.tsx
  - packages/client/src/lib/tasks/goalNextSteps.ts
  - packages/client/src/pages/todo/GoalNextStepsBlock.tsx
  - packages/client/src/lib/hiddenFeatures.ts
contracts:
  - packages/client/src/lib/tasks/goalNextSteps.ts
  - packages/client/src/lib/hiddenFeatures.ts
last-reviewed: 2026-12-10
---

# 目标层 · 目标页与「目标下一步」

> [goals](../goals.md) 的子文档。主导航「目标」（`/goals`）是长期目标的日常入口：建目标、拆步骤；每天的推力放在待办页顶部「目标下一步」。
> 本文讲：目标页能做什么、顶部那一行的口径、被藏入口的开关。
> 不讲：`Goal` schema 与 `members` 契约（母文档）、项目区分组投影（[project-zone](../project-zone.md)）、星图画布（[goals/canvas](canvas.md)）。

## 承上启下

- **上游**：只读写 `Goal(kind="project")` 与它的 `members`，不另立数据。拆一步走 `createTaskForProject`，与项目区组内新建同一条写入路径（任务进收件箱位、同事务挂成员）。
- **下游**：拆出的步骤就是普通项目成员，照常出现在待办页项目区、参与 roll-up 与同步。
- **邻居**：[project-zone](../project-zone.md) 产出 `buckets.projects`，「目标下一步」直接消费它；功能计数登记表（[commands-and-testing](../development/commands-and-testing.md)）收 `page.goals`、`goals.create`、`goals.addStep`、`todo.goalNextStep`。

## 1. 目标页 `/goals`

- 只列 `kind="project"`；`theme` 目标在星图里管。按建立先后排。
- 每张卡：标题、未完成步骤（可勾）、已完成数、「拆一步…」输入框、归档。已归档的折在底部，可恢复。
- `?goal=<id>` 深链滚到并描边那张卡；id 不存在或已归档时页面照常。待办页项目区「打开」走这条深链。
- 读 `db.goals` 裸行（同项目区口径，老行可能缺 `status` / `members`，缺省视作 active / 空）。

## 2. 待办页顶部「目标下一步」

纯函数 `goalNextSteps(projects, goals, now)`：

- 每个进行中项目一行。有步骤的取 `buckets.projects` 组内排第一的未完成成员（组内已按项目区规则排好：手头优先、被前置挡住的沉底）；项目区不给零成员项目建组，这些由 `goals` 补上、`next = null`、排在后面，界面显示「还没拆下一步」。
- 「一周没动」：有未完成步骤、近 7 天（`GOAL_STALE_DAYS`）没完成过成员、未完成成员也都没改过。零步骤的项目不标。
- 输入是全量 `buckets.projects`，**不随待办筛选裁剪**——筛选是找任务，不该让目标从推力里消失。
- 没有进行中项目时整块不渲染。点步骤开任务详情，点项目名或「还没拆下一步」去目标页对应卡。

<a id="goals-board-s3"></a>

## 3. 被藏的入口

`lib/hiddenFeatures.ts` 的 `TRACKS_HIDDEN` 是「先藏、满一个月按计数决定真删或放回」的开关。藏 = 拿掉入口，代码、路由、数据都留着（`/tracks*`、`/overview`、`/goals/manage`、`/goals/:id` 深链仍可开）。

- 导航登记表（`navRegistry`）里直接没有轨道与全貌天空；`/tracks*`、`/overview` 深链的导航高亮归「目标」。存量导航配置里的 `/tracks` 按未知路由丢弃。
- 开关管散在页面里的入口：待办页轨道桶、任务详情与项目区两处「升为轨道」、设置页「轨道看板信号」。
- 被藏代码自己的测试把开关 mock 成 `false` 照跑，保证放回时代码没烂。
