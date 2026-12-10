---
type: evergreen
title: 架构总览
covers:
  - package.json
  - pnpm-workspace.yaml
  - packages/shared/src/index.ts
  - packages/client/src/main.tsx
  - packages/client/src/startup.ts
  - packages/client/src/App.tsx
  - packages/client/src/components/app-shell/AppRoutes.tsx
  - packages/client/src/components/app-shell/DesktopSidebar.tsx
  - packages/client/src/components/app-shell/MobileBottomNav.tsx
  - packages/client/src/components/AndroidBackButtonHandler.tsx
  - packages/client/src/components/ErrorBoundary.tsx
  - packages/client/src/contexts/BottomNavContext.tsx
  - packages/client/src/contexts/SyncContext.tsx
  - packages/client/src/lib/navScroll.ts
  - packages/client/src/lib/navigation/documentTitle.ts
  - packages/client/src/lib/useIsWideScreen.ts
  - packages/client/src/hooks/useDocumentTitle.ts
  - packages/client/src/hooks/useFavicon.ts
  - packages/client/src/hooks/useHideBottomNavOnScroll.ts
  - packages/client/src/hooks/useNowMinute.ts
  - packages/client/src/hooks/useUnsavedChangesGuard.ts
  - packages/server/src/index.ts
  - packages/server/src/lib/errors.ts
  - packages/cli/src/index.ts
  - packages/mobile/capacitor.config.ts
  - packages/mobile/android/app/src/main/AndroidManifest.xml
contracts:
  - packages/client/src/components/app-shell/AppRoutes.tsx
last-reviewed: 2026-09-26
---

# 架构总览

> 这份文档是 TimeData 的系统地图：六个包的关系、主要数据流、启动顺序、关键约定和文档登记簿。
> 具体功能域的字段、页面、路由和测试不在这里展开，去对应 evergreen 子文档。

## 1. 一句话定位

TimeData 是个人时间记录 PWA：

- 本地优先：Web 端先写 IndexedDB，再异步同步。
- 自托管：服务端是 Hono + SQLite，负责最终校验、写入、同步账本和受控 API。
- 多入口：Web/PWA、CLI、Android / iOS 的 Capacitor 壳、Windows 的 Tauri 壳；授权 agent 只能经服务端受控 API 写入。
- 数据域：时间记录、分类/设置、速记、待办、任务轨道、目标层、统计/洞察、同步、备份。

**不做**：多用户、协作、SaaS、复杂权限、AI 直接写 DB 或备份/导出文件。

## 2. 六个包的职责与依赖

```text
shared  类型、schema、同步域登记簿、常量、跨端纯函数（occurrence 物化引擎 / 重复规则 / 日期助手 / 轨道看板信号 / 目标布局钉点 key helper）
   ▲
   ├── client  React + Dexie，本地优先 UI 与同步客户端
   ├── server  Hono + SQLite，鉴权、权威校验、同步账本、静态文件
   └── cli     Node CLI，server API 的受控封装

mobile   Capacitor Android / iOS 壳，webDir 指向 client/dist
desktop  Tauri Windows 壳，前端产物同样取 client/dist
```

依赖方向单向：`client` / `server` / `cli` 都依赖 `shared`，彼此不 import。它们靠 HTTP API、同步账本和共享类型契约协作。`mobile` 与 `desktop` 都不写业务逻辑，只包装前端构建产物与原生配置。

根 `package.json` 只做 workspace 脚本编排：构建先产出 `shared`，再并行跑 client/server/cli；测试允许 package 间有限并行并在最后串起根目录脚本测试；文档、UI、设计语言和测试卫生棘轮以 `check:*` 脚本集中暴露。包管理器由 `packageManager` 固定到 pnpm 11，`pnpm-workspace.yaml` 管 workspace、catalog 和原生依赖构建审批。本地命令细节见 [development/commands-and-testing](development/commands-and-testing.md)，CI 顺序见 [deployment](deployment.md)。

## 3. 总体数据流

### 3.1 本地优先写入

Web 端用户写入时，业务表 mutation 与 `syncLog(synced=0)` 必须在同一个 Dexie transaction 内完成。随后 `regularSync()` 把待同步变更 push 到 server，server 校验并分配 `sync_seq` / `updated_at`，其他设备按 seq pull。

时间记录与时间轴见 [timeline](timeline.md)；速记见 [quick-notes](quick-notes.md)；待办见 [todo](todo.md)；任务轨道见 [tracks](tracks.md)；目标层见 [goals](goals.md)；全貌见 [overview](overview.md)；分类与设置见 [categories-settings](categories-settings.md)。

### 3.2 服务端受控写入

CLI、agent 等脚本入口都必须经 server API 或 server 内部受控服务写入。server 是最终裁判：时间合法性、分类存在性、重叠、认证、同步序列和时间戳都由 server 判定或分配。

CLI 写时间记录见 [cli](cli.md) 与 [timeline](timeline.md)；agent 投递速记见 [quick-notes](quick-notes.md)；agent 回写任务见 [todo](todo.md)；agent 写任务轨道见 [tracks](tracks.md)。

### 3.3 同步与备份

同步使用服务端 `sync_seq` 账本模型，每台设备只保存一个 `sinceSeq` 读数。普通同步先查本地未同步日志：有待上传直接 push+pull；无待上传才向云端预检 latestSeq 判定 no-op 或补拉。设备端自动快照已退役（[ADR 0015](../adr/0015-remove-client-auto-snapshots.md)）。同步不是备份，恢复备份不会自动覆盖服务器。

同步机制见 [sync](sync.md)，备份格式和恢复规则见 [backup](backup.md)。

### 3.4 统计与终端视图

统计页只读 `timeEntries/categories/settings`，写入仅限 UI 设置。时间统计与洞察见 [stats-insights](stats-insights.md)。**没有健康数据**：本仓不含体征与跑步数据——没有页面、没有采集管线、没有表与同步域（决策见 [ADR 0024](../adr/0024-retire-health-subsystem.md) 与 [ADR 0031](../adr/0031-delete-health-data-layer.md)）；这类数据由独立项目 run-track 承担。

## 4. 启动顺序

### 4.1 服务端

`packages/server/src/index.ts`：

1. 创建 Hono app。
2. 装安全响应头、CORS、body limit。
3. 暴露 `/api/health` 与 `/api/version`。
4. `/api/*` 的 request audit 先注册，之后才给 `/api/health` 与 `/api/version` 打 `tokenTier: "public"` 标记——两个公开端点同样进审计；再挂 scoped agent auth 与 Bearer auth，未配置 `AUTH_TOKEN` 默认 fail-closed。
5. 装 sync/admin rate limit。
6. 注册业务路由：agent 任务回写、agent 轨道 ingest、categories、entries、quick-notes、tasks、sync、export、update、data、diary、admin（含 sync logs / request logs）。
7. 服务静态前端产物与 SPA fallback。
8. `initializeDatabase()` 建表、补列、播种默认分类、处理一次性迁移；随后 `reconcileInterruptedUpdate()` 收拾上一次自更新留下的锁与状态（失败只 warn，不阻断启动），再 `runUtcResetIfNeeded()` 跑一次性 UTC 归零闸。
9. 清理旧 server backup，按需跑每日备份并注册每日备份定时器。
10. 监听 `PORT`。

<a id="architecture-s4-2"></a>

### 4.2 Web 客户端

`packages/client/src/main.tsx`：

1. 检查 `#root` 挂载点并先渲染 React 根。
2. `<AppUpdateProvider>`、`ErrorBoundary`、`RouterProvider`、`SyncProvider`、`BottomNavProvider`、`TrackAttentionProvider`、`OffsiteBackupProvider`、`AppShell` 依次包裹（`TrackAttentionProvider` 用 `useTrackAttentionCount` 把轨道「待我处理」回手计数下发给导航 badge，见 [tracks](tracks.md#tracks-s5)；默认 0，只渲染导航壳的单测不触 db。`OffsiteBackupProvider` 拉异地冷备状态，异常时给导航「设置」入口挂红点，见 [backup](backup.md) §6.5；默认 null，不发请求）。
3. `runStartupTasks()` 在后台串行执行 `seedDefaultCategories()`、`migrateLocalSettingsToDexie()`、`runSchemaNormalizationIfNeeded()` 与 occurrence materialization；失败只记录到控制台，不卸载已经渲染的应用。
4. 应用根用 `createBrowserRouter` + `RouterProvider`（data router，`useBlocker` 的硬前提），单条 `path: "*"` 的 splat route 承载 `SyncProvider → BottomNavProvider → TrackAttentionProvider → OffsiteBackupProvider → AppShell` 这层包裹，路由声明仍全部活在 `AppRoutes` 的 `<Routes>` 子树里；有未保存修改的页面用 `hooks/useUnsavedChangesGuard`（`useBlocker` 拦站内换页 + `beforeunload` 拦关页/刷新）统一拦截离开。该 splat route 还挂了 `errorElement: <RouteErrorFallback />`——RR 对根路由（`index === 0`）总会包一层内部 boundary，不给 `errorElement` 会落回 RR 自带的未翻译兜底页且这层在 `App()` 里 `<ErrorBoundary>` 之下、页面渲染错误冒不上去；`RouteErrorFallback`（`components/ErrorBoundary.tsx`）与类组件 `ErrorBoundary` 共用同一套兜底 UI，保证行为不因迁到 data router 而倒退。Router 注册时间轴、速记、待办、目标页、轨道、全貌、目标管理与详情、时间统计、设置、记录编辑及搜索（`/search`，时间记录搜索，见 [timeline](timeline.md#timeline-s11)）路由；AppShell 按 `1024px` viewport 断点分流：窄屏 / APK 渲染底部纯图标导航并继续使用 `nav.visibleTabs.v1`，数组内入口显示在底栏，数组外入口由 `/settings/more` 动态承接，不保留移动端三点菜单；宽屏渲染左侧固定侧栏（图标 + `td-text-caption` 文字标签，不是纯图标）并使用 `nav.desktopSidebar.v1` 的排序 / 更多收纳配置。导航配置只保存 route / placement，不保存颜色。两套主导航按钮都必须有 `aria-label`，active 形态只用 `accent` / `surface` / `border` token。`/goals` 是目标页（见 [goals/board](goals/board.md)），原全貌在 `/overview`（见 [overview](overview.md)）；轨道、全貌、星图与目标详情的入口藏起，路由保留；目标管理 `/goals/manage` 是宽窄分流壳：宽屏默认全局星图只读总览，窄屏默认列表，并允许手动切换；`/tracks` 与 `/tracks/:id` 包在 `TracksShell` 布局路由里（宽屏调度台常驻左列的 master-detail，右栏随路由出空态/详情；窄屏纯透传，见 [tracks](tracks.md#tracks-s8)）。目标管理 `/goals/manage`、目标详情 `/goals/:id` 与轨道详情 `/tracks/:id` 在窄屏隐藏底部导航，宽屏仍保留桌面侧栏。设置子路由包含更多功能、导航、轨道行动标签、统计布局、服务端/数据/管理等入口，具体归属见各主题文档。路由组件一律经 `React.lazy` 分包，且每个 import 都裹一层 `lib/recovery/lazyRegistry` 的 `trackLazyLoad` 登记在途：一个 chunk 在 iOS 挂起期间被掐断而永不 settle，会让它所在的 transition 永远挂着、并把其后所有 transition 一起拖住，登记之后看门狗判定卡死时能直接点名是哪个页面在等（见 [iOS 壳 · 调度器韧性](ios/scheduler-resilience.md)）。裸 `lazy(() => import(…))` 绕开这张表，结构闸 `appRoutesLazyTracking.test.ts` 守着这一条。
5. `SyncProvider` 在云同步开启且配置完整时维护 SSE 连接，并向模块级 `syncScheduler` 注册 executor；写入、SSE bump、回前台、隐藏前 flush、重连成功、失败退避与 60 秒兜底等触发统一经调度器驱动普通同步。成功热路径仍保持 300ms 防抖、2s max-wait 和无插队时单 push 请求；失败（含 pull-only）按上限指数退避，生命周期预检与 executor/SSE run 都按 generation 隔离。详见 [sync/realtime-and-scheduler](sync/realtime-and-scheduler.md)。

### 4.3 CLI

`packages/cli/src/index.ts`：

1. 解析 argv 与配置。
2. 对命令参数做体验侧校验。
3. 调 server API。
4. 格式化输出给人或脚本。

CLI 不直接读写 SQLite。命令面见 [cli](cli.md)。

### 4.4 原生壳（Android / iOS）

`packages/mobile/capacitor.config.ts` 指向 `../client/dist`，两平台共用。原生工程只承载壳、权限、图标和 Capacitor 插件配置；业务逻辑仍在 client。

两平台在**原生工程的入库方式**上不对称：Android 工程在 `packages/mobile/android/` 随仓库走，改完直接提交；iOS 工程不入库，由 CI 现场 `cap add ios` 生成，原生定制只能表达成 `packages/mobile/scripts/ios/patch-ios.rb` 里的补丁步骤。代价是 iOS 侧改动本机验不了，只能 CI 出包后侧载装机人工确认。两个壳的发布链路与平台细节见各自主题 [android](android.md) 与 [ios](ios.md)。

### 4.5 iOS 壳：页面栈与边缘返回

**主内容区**的渲染路径上 iOS 与其余平台只有一处分叉：`AppShell` 按 `Capacitor.getPlatform() === "ios"` 二选一，iOS 渲染保留式页面栈 `components/app-shell/KeptRouteStack.tsx`——钻进子页时上一页不卸载，留在 DOM 里供边缘返回手势（`components/EdgeSwipeBack.tsx`）露出；其余平台仍是单份 `<main>` + `<Routes>`，分叉之外零差异。栈的五条不变式、推进纯函数、保留层灭声与手势状态机见 [ios/page-stack](ios/page-stack.md)；构建链路与原生补丁见 [ios](ios.md)（工程为何不入库见 §4.4）。

`AppShell` 里另有一处与主内容区无关的平台条件：`lib/desktop/shell.ts` 的 `isDesktopShell()` 决定挂不挂 `components/desktop/DesktopBridge.tsx`（桌面壳的全局热键桥与打点反馈层，Tauri API 只在其内部动态 import，三端 bundle 不加载）。该 gate 与设置页「桌面设置」入口是桌面专属代码在 client 里的全部落点，见 [desktop](desktop.md)。

### 4.6 iOS 壳：调度器死锁

WebKit 在 App 后台期间网络进程断连时会把页面里所有 `MessagePort` 永久清空且不重建，React 调度器自建的排队信道从此哑掉：**凡走调度器的更新一起瘫**（路由导航、liveQuery 回流），而点击里直接改 state 走微任务通道、照常生效——现场是「弹层点得开、底栏 tab 点不动」。修法是信道归应用管：`index.html` 的内联脚本在 `scheduler` 求值前定义 `setImmediate`，`main.tsx` 一开头 `installSchedulerTransportPolicy()` 接管，回前台发现端口死了就换新信道；判据、三态策略与看门狗兜底见 [ios/scheduler-resilience](ios/scheduler-resilience.md)。

## 5. 关键约定

1. **写入边界**：Web 本地写 Dexie；脚本/AI/agent 经 server API；server 内部受控服务可写 SQLite 并追加 `sync_seq`。禁止直接编辑 SQLite / IndexedDB / syncLog / Backup / JSONL / CSV。
2. **服务端最终裁判**：client / CLI 校验只为体验，不能让 server 跳过权威校验。
3. **时间一律 UTC ISO**：存储和传输都带 `Z`，展示再转本地。
4. **SQL snake_case，JS camelCase**：手工映射，没有 ORM。
5. **同步域登记簿封闭**：新增域必须改 `packages/shared/src/syncDomains.ts` 和 `packages/server/src/sync/domains.ts`，见 [ADR 0012](../adr/0012-sync-ledger-and-domain-registry.md)。
6. **SyncPushReasonCode 封闭**：扩展必须同步 server validation、client engine 和文档。
7. **Sync ≠ Backup**：同步是多设备一致性，备份是防误删。
8. **错误响应形态按层分组，不是全局统一**——消费方不能假定所有 `/api/*` 失败都是同一个形状：
   - `{ok:false,error:{code,message,details?}}`（`server/src/lib/errors.ts` 的 `errorJson`）：业务路由用，`code` 取自 `ErrorCode` 表。
   - 中间件各用各的：auth 返裸 `{error:"Unauthorized"}`，rateLimit 返 `{error:"rate_limited",message,retryAfterSec}` 并带 `Retry-After` 头，bodyLimit 返自己的 payload-too-large 体。
   - `ErrorCode` 表里有成员没有 `errorJson` 调用点（语义由中间件另一形状承载，或只有 CLI 侧在用同名码），**表内成员不等于服务端会发出的码集**；逐条缘由记在该文件的类型注释里。

<a id="architecture-s6"></a>

## 6. 文档登记簿

文档准入、详略、主题轴（域/模块/设计语言/横切）判定树、`covers` 多对多归属和骨架模板见 [_docs-guide](_docs-guide.md)；拆分与体量阈值见 [_docs-guide/splitting](_docs-guide/splitting.md)。本登记簿只列**主题文档**；主题膨胀后外提的子文档由各自主题文档在“子文档索引”里登记，不在此重复。

| 文档 | 类型 | 职责 |
|---|---|---|
| [_docs-guide](_docs-guide.md) | 横切 | evergreen 写作准入、详略、组织和骨架模板；拆分与检查分别见子文档 |
| [architecture](architecture.md) | 横切 | 系统地图、六包关系、启动顺序、文档登记簿 |
| [data-model](data-model.md) | 横切 | 跨域数据契约、全表索引脉、同步信封、时间/ID/映射约定 |
| [development](development.md) | 横切 | 开发流程、测试分层、工程约定 |
| [deployment](deployment.md) | 横切 | 部署、环境变量、Docker、自更新 |
| [security](security.md) | 横切 | 鉴权、token、CORS、安全边界 |
| [cli](cli.md) | 横切 | CLI 命令面、参数校验、输出契约 |
| [sync](sync.md) | 域 | 同步账本、域登记簿、push/pull、冲突、force-push |
| [backup](backup.md) | 域 | Backup 格式、导出/导入、服务端备份、恢复边界 |
| [timeline](timeline.md) | 域 | 时间记录、时间轴、跨夜、时间选择、相邻合并 |
| [quick-notes](quick-notes.md) | 域 | 速记表、聊天式速记页、CLI 只读、agent 投递 |
| [diary](diary.md) | 域 | 日记 vault 文件、路径模板展开与安全校验、mtime 并发守卫、有序列表续号 |
| [todo](todo.md) | 域 | 待办任务、重复规则、子任务、agent 状态回写 |
| [project-zone](project-zone.md) | 域 | 项目区与归属轴：两份 goal→task 索引、分组投影、收件箱排他、归属变更 touch 不变量、呈现契约 |
| [tracks](tracks.md) | 域 | 任务轨道、轨道步骤、状态线数据地基、agent ingest |
| [goals](goals.md) | 域 | 目标层、Task/Track 成员引用、项目完成度、主题 7 天活跃度、前置关系 |
| [overview](overview.md) | 域 | 全貌 `/overview`（藏起，无入口）：速记、待办、轨道、目标汇成一片天空或清单，星的口径与分团、暗处、状态章、入口框 |
| [stats-insights](stats-insights.md) | 域 | 时间统计、洞察模块、统计布局和趋势设置 |
| [admin](admin.md) | 运维 | `/settings/admin-insights` 只读管理洞察 API、健康检查、异常筛选和基础分析 |
| [categories-settings](categories-settings.md) | 域 | 分类 schema、分类管理、排序/颜色/删除、sleep/punch 分类设置 |
| [android](android.md) | 模块 | Android 壳：签名 APK workflow、Capacitor / Gradle 契约、安全配置、APK 更新入口与移动端排错 |
| [ios](ios.md) | 模块 | iOS 壳：CI 现场生成工程与未签名 IPA、原生补丁、装机与数据边界、页面栈与调度器韧性（子文档） |
| [desktop](desktop.md) | 模块 | Windows 桌面壳：窗口托盘、开机自启、速记浮窗与双窗口、全局热键与打点（子文档）、数据边界、配置闸、NSIS 构建发布 |
| [design-language](design-language.md) | 设计 | 语义颜色 token、字体与排版角色、圆角/边框/阴影、自绘控件库、Phosphor 图标、设计语言棘轮 |

## 7. 不在这份文档里的事

- 具体字段 schema、页面细节、路由细节和测试清单。
- 本地过程文档、spec、plan、review；这些在 `docs_local/**`。
- ADR 正文；ADR 仅追加，不在 architecture 复述。
