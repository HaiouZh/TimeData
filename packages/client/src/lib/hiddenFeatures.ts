/**
 * workbench-slim 阶段5「先藏一个月」的开关（2026-12-10 起藏，满一个月按计数决定真删还是放回）。
 *
 * 藏 = 拿掉入口，代码、路由、数据都留着：`/tracks`、`/tracks/:id`、`/overview`、`/goals/manage`、`/goals/:id`
 * 深链仍能打开。导航里的入口直接从登记表删了；这里只管散在页面里、删了会连带一串测试的入口——
 * 待办页的轨道桶、两处「升为轨道」、设置页的「轨道看板信号」。
 *
 * 放回就把它改成 false。被藏代码自己的测试把它 mock 成 false 照跑，免得藏着的代码烂掉。
 */
export const TRACKS_HIDDEN: boolean = true;
