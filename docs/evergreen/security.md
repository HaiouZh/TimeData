---
type: evergreen
title: 安全与凭据处理
covers:
  - packages/client/src/pages/settings/SettingsServerPage.tsx
  - packages/client/src/lib/safeStorage.ts
  - packages/client/src/lib/storageKeys.ts
  - packages/client/vite.config.ts
  - packages/server/src/env.ts
  - packages/server/src/middleware/auth.ts
  - packages/server/src/middleware/requestAudit.ts
  - packages/server/src/middleware/rateLimit.ts
  - packages/server/src/middleware/bodyLimit.ts
  - packages/server/src/lib/requestLog.ts
  - packages/server/src/lib/requestMeta.ts
  - packages/server/src/lib/confirm-token.ts
  - packages/server/src/routes/sync.ts
  - packages/server/src/routes/syncLog.ts
  - packages/server/src/routes/admin/index.ts
  - packages/server/src/routes/admin/requestLogs.ts
  - packages/server/src/middleware/totp.ts
  - packages/server/src/lib/totp.ts
  - packages/server/src/lib/totpStore.ts
  - packages/server/src/lib/knownIps.ts
  - packages/server/src/lib/geoip.ts
  - packages/server/src/lib/chinaGeo.ts
  - packages/server/src/lib/ipScope.ts
  - packages/server/src/routes/admin/totp.ts
  - packages/client/src/lib/totpChallenge.ts
  - packages/client/src/components/TotpPromptDialog.tsx
  - packages/client/src/pages/settings/SettingsTotpSection.tsx
  - packages/client/src/lib/adminNewIps.ts
  - packages/client/src/lib/geoLabel.ts
  - scripts/gen-china-geo.mjs
contracts:
  - packages/server/src/middleware/auth.ts
  - packages/server/src/middleware/totp.ts
  - packages/client/src/lib/storageKeys.ts
last-reviewed: 2026-09-26
---

# 安全与凭据处理

## 客户端服务器 Token

客户端服务器设置页会把同步 API Token 保存在本机浏览器存储中，使用既有 key `timedata_api_token`。这个 key 是已存在的本地配置契约，改名需要迁移计划与兼容处理。

设置页必须明确提示用户：Token 会保存在本机浏览器存储中，只应在可信设备上保存服务器 Token。当前实现不引入 sessionStorage，也不在页面刷新后自动丢弃 Token。

`storageKeys.ts` 是全部 localStorage key 的唯一登记处（完整清单读该文件，此处不复述）。按**存了什么**分四档，安全影响各不相同：

| 档 | 内容 | 敏感度 |
|---|---|---|
| 凭据与连接 | `apiToken`（见上两段）、`apiUrl` | **敏感**：明文存本机 |
| **用户内容** | **`quickNoteComposerDraft`**（速记页）、**`captureComposerDraft`**（桌面速记浮窗）—— 用户尚未发出的速记正文 | **含用户内容**：纯本地，不进同步域、不进备份 |
| 业务 id 引用 | `sleepCategoryId`（睡眠分类 id） | 引用 id，不含内容 |
| 同步游标 / 诊断 / UI 偏好 | `lastSyncedSeq`、`clockSkewMs`、`syncFailureCount`、`syncPhaseTimings`、`schemaNormalizationVersion`、`reloadTombstone` / `pendingReports` / `droppedReports` / `lastColdStart` / `lastHiddenAt` / `schedulerProbes`（冷启动、打开会话与调度器看门狗的观测记录与计数，只有耗时数字与归因标签）、`keyboardMotion` / `keyboardProbe` / `keyboardDebug`（键盘动画的实测时长与调参 override、探针开关与剩余采样数、读数浮层开关——纯数字、布尔与曲线名）、`featureUsage`（功能计数：日期 → 功能键 → 次数，键名是登记表里的固定字符串）、各页分栏比例与折叠态、`goalsViewMode`、`galaxyEngine`（`/goals/manage` 星图用确定性还是本地 settle 引擎）等 | 不含用户内容、不含凭据 |

两个 `…ComposerDraft` 是仅有的把用户正文落到 localStorage 的 key——清本机数据、共享设备场景要按"含用户内容"对待，不能套用"UI 偏好无所谓"的判断。两者是**各自独立的 key**（共用会让浮窗里打了一半的话凭空出现在速记页）。

`resetLocalDataToDefaults`（「清空本地数据」）会在清空各表的同时一并清除这两个 `…ComposerDraft` 草稿 key，未发出的速记正文不会残留在本机。

待办翻牌「已过目表」在同步 `settings` key `todo.gravity.review.v1`，只保存任务 id 到 ISO 时间戳，不保存任务正文或 Token；轨道看板信号词表也走同步 `settings` 表，不放在本地 storage key 里。

`schemaNormalizationVersion`（`timedata_schema_normalization_version`）是纯本地、不同步、非敏感的版本闸，只记录客户端 schema 归一 pass 已跑到的版本号。

Android 原生环境保持 HTTPS-only：`packages/mobile/capacitor.config.ts` 的 `server.cleartext: false` / `android.allowMixedContent: false` 与 Manifest 的 `android:usesCleartextTraffic="false"` 共同禁止明文 API 请求。服务器设置页在原生环境会拒绝保存 `http://` API 地址，并提示用户改用 HTTPS 反向代理地址；Web/PWA 环境不做这层 Android 专属拦截。壳（Android `https://localhost`、iOS `capacitor://localhost`、桌面版 Tauri）的 origin 由服务端代码内置放行而非部署者手填，理由与安全论证见 [ADR 0030](../adr/0030-shell-origins-allowed-by-server-code.md)：这些 origin 只有本机安装的壳能占据，而真正的恶意本地应用根本不受 CORS 约束，守 API 的是 Bearer token。设置页仍提示自托管用户，服务端版本早于该改动时要把 origin 填进 `ALLOWED_ORIGINS`；配置位置与验证方法见 [deployment/configuration](deployment/configuration.md) §1。同一份放行判定还被 `Timing-Allow-Origin` 复用：放行的 origin 才拿得到跨域请求的计时细分，**只暴露耗时、不暴露内容**，且回显具体 origin 不用 `*`。判定写在 `cors.ts` 的 `resolveAllowedOrigin` 一处，CORS 与计时共用——各抄一份会漂成「CORS 放行了、计时没放行」或反过来。

## 服务端认证与审计

未设置 `AUTH_TOKEN` 时，所有受保护的普通 `/api/*` 请求默认返回 HTTP 500；`/api/health` 和 `/api/version` 仍保持公开。只有显式设置 `ALLOW_UNAUTHENTICATED_DEV=1` 时，开发环境才会放行未带 token 的 `/api/*` 请求，并且每个进程只打印一次警告。生产部署必须设置 `AUTH_TOKEN`，不再依赖 `NODE_ENV=production` 才 fail-closed。

`AGENT_TOKEN` 是可选窄域令牌，只被 `/api/agent/*` 的 `scopedAuthMiddleware` 接受。该作用域同时接受 master `AUTH_TOKEN` 和 `AGENT_TOKEN`；该作用域覆盖 `POST /api/agent/tasks/:id/status` 任务状态、备注（创建独立子任务 child `Task`）和 tags 回写，`/api/agent/tracks*` 任务轨道 ingest（建轨道、append 步骤、闭合当前步、改轨道状态/元信息），以及 `GET /api/agent/tracks/context` 与 `/api/agent/tracks/:id/context` 的**只读上下文拉取**（active tracks、track、steps、recentSteps、boardSignals）——它不只是写入通道。`AGENT_TOKEN` 不能访问 sync、force-push、admin、export、data reset 或 update。`AUTH_TOKEN` 与 `AGENT_TOKEN` 都缺失且未显式开发旁路时，scoped auth 同样 fail-closed。

服务端在 `/api/*` 上挂载 best-effort 请求审计中间件，写入 SQLite 运维表 `api_request_logs`。审计记录只保存 timestamp、method、去 query 的 path、HTTP status、结果分类、token tier、IP、User-Agent、`X-TimeData-Client` 归一值、粗略设备标签和耗时；不保存 body、Authorization header 或完整 query string。成功的 `/api/health` 探活整段跳过审计（既不写行也不触发裁剪）——容器健康检查每 30 秒一次，记录下来只会挤占保留窗口；`/api/health` 返回 4xx/5xx 时仍照常记录。认证中间件只把本次请求的 `tokenTier` 放入 Hono context：公开端点为 `public`，master token 为 `master`，agent token 为 `agent`，开发旁路为 `dev_bypass`，缺失/错误 token 分别为 `missing` / `invalid`。

`GET /api/admin/request-logs` 是 master-only 只读接口，复用 admin 限流，支持按 `status`、`outcome`、`tokenTier`、`clientHint` 和 `limit` 筛选。设置页的「服务端数据洞察」会展示请求审计和权限矩阵，`AGENT_TOKEN` 不可访问该接口。IP 只用于展示和人工排查；如果反向代理没有先清洗 `X-Forwarded-For` / `X-Real-IP`，审计里的 IP 不能作为安全裁判。

`GET /api/sync/stream` 是受保护的只读 SSE 通道，也挂在同一 `/api/*` Bearer 鉴权之后。客户端不用原生 `EventSource`，而是通过 fetch 读取 `ReadableStream`，因此 token 仍放在 `Authorization` header 中，不会进入 URL、反向代理访问日志或浏览器地址栏。`bump` 事件在条数与字节上限内直接携带 `fromSeq + changes` 快路径载荷，**其中就是业务记录正文**（时间记录、速记文本、分类名称都可能在内）；超过任一上限才退化成只带 `latestSeq` 游标。这条通道的机密性完全靠 Bearer 鉴权兜住，不能因为"只是游标"而放宽。

## 速率限制与请求体上限

鉴权之外还有两层中间件保护服务端：

- **速率限制**（`middleware/rateLimit.ts`）：按 token 标识对 `/api/sync/*`、`/api/admin/*` 与 `POST /api/update` 分别限流，60 秒滑窗，超限返回 HTTP 429；`/api/admin/sync-logs` 与 `/api/admin/request-logs` 复用 admin 限流。update 一档只挂精确路径不带 `/*`，故状态轮询 `/api/update/status` 不受限（理由见 §TOTP 危险操作锁末段）。
- **请求体上限**（`middleware/bodyLimit.ts`）：`/api/*` 请求体超限返回 HTTP 413；`Content-Length` 超限快速拒绝，无/未知长度的 body 先读取计数再判定。

窗口次数与上限字节由 `SYNC_RATE_MAX` / `ADMIN_RATE_MAX` / `UPDATE_RATE_MAX` / `MAX_BODY_BYTES` 调整，**默认值与完整说明见 [deployment/configuration](deployment/configuration.md) 环境变量表（数值单一来源）**。多实例部署时限流计数当前是单进程内存结构。

## force-push 临时 Token

`/api/sync/force-push/prepare` 发放 5 分钟有效的内存确认 token。`/api/sync/force-push` 会先用 shared runtime schema 校验核心同步表请求形状（categories、timeEntries、quickNotes、tasks，以及可选 settings；quickNotes 可携带 `source` / `sourceLabel` 展示元数据和 `pinned` 置顶状态；tasks 不携带目标归属字段），畸形 JSON 或字段类型错误直接返回 `invalid_request`，不会进入确认 token 消费；任务轨道、`goals` 与 `goal_layout_pins` 当前不在 force-push 请求范围内。确认覆盖只把五个覆盖域的快照转成差异应用，非覆盖域业务行、tombstone 与 seq 保持原样；这不引入新的请求字段或权限。请求形状合法后才校验确认短语和一次性 token：成功消费后立即失效，过期、缺失或复用都会被拒绝。

`lib/confirm-token.ts` 提供内存短时 token store：32 字节 base64url token、TTL 到期剪枝、consume 后立即删除。它用于数据重置这类危险操作的二次确认；多实例部署前不能把这种 token store 当成跨实例共享状态。

服务端会把 force-push token 的 prepare、过期拒绝、普通拒绝和最终应用写入 `sync_logs`，用于追踪高风险覆盖操作。最终应用经正常 resolver 追加只增 `sync_seq` 并让 `sync_state` commit hash 失效待重算，但不会把确认 token 或请求 token 写入状态摘要。当前 token store 仍是单进程内存结构，多实例部署前必须迁移到 SQLite 或外部存储。

## 同步日志管理接口

`/api/admin/sync-logs` 复用 admin 限流，支持读取、写入和清空服务端 `sync_logs`。写入请求会用 Zod 校验单条或最多 100 条批量日志；读取的 `limit` 会限制在 1-500；清空日志必须显式发送 `X-Confirm: true` 头，否则返回 412。

`/api/admin/request-logs` 复用同一 admin 保护面，只读查询 `api_request_logs`，用于排查认证失败、限流和 client hint 分布。它不提供清空端点；服务端通过保留窗口和最大行数做自动裁剪。

`/api/admin/offsite-backup` 只读宿主机 cron 写在数据目录的 `backup_runs.jsonl` 并返回冷备判定，路径固定、不接受参数（见 [backup](backup.md) §6.5）。`/api/admin/backups/*` 与 `/api/admin/backup-config` 同样只在 admin/master token 下可用。备份列表是读操作；备份删除、日备触发和备份配置修改是明确的管理写操作。删除端点只接受 manifest id 或备份目录内已存在的 `.db` basename，最终路径必须解析在 `getBackupDir()` 之下，拒绝带 `/`、`\`、`..` 的路径参数，避免 URL 解码后的 id 逃逸备份目录。

## TOTP 危险操作锁

绑定 TOTP(RFC 6238,Google Authenticator 兼容)后,以下操作必须携带 `X-TOTP-Code` 头(当期 6 位码或 `xxxx-xxxx` 恢复码):`GET /api/export`、`/api/data/*` 重置、`POST /api/sync/force-push/prepare`、`DELETE /api/admin/backups/:id`、备份配置写入。判断标准:一次性带走大量隐私 / 改变防线本身 / 不可逆毁数据。

两条按请求体内容分流的闸(不是路由级中间件,需读完 body 才知道该不该拦,统一走 `middleware/totp.ts` 导出的 `verifyTotpForRequest`):

- **全量 pull**——`POST /api/sync/pull` 的 `sinceSeq` 为 `0`/`null` 时等价于一次性导出全部数据,必须验码;`sinceSeq > 0` 的增量同步照常放行,零打扰。参数 schema 校验先于此闸,故缺 `sinceSeq` 键仍是 400。
- **批量删除 push**——`POST /api/sync/push` 的 `changes` 中 `action === "delete"` 条数超过 `PUSH_BULK_DELETE_TOTP_THRESHOLD`(50)时要求验码。闸在幂等回放命中之后、实际 apply 之前:重放命中只回放缓存响应,不再验码。被拦时写 `sync_logs` 的 `push_bulk_delete_totp_blocked` / `pull_full_totp_blocked`。

`/api/update` 刻意不锁 TOTP——它只能触发 Watchtower 拉服务端环境变量定死的镜像源,滥用上限是骚扰性重启。挡在前面的是 Bearer 鉴权、`update.lock` 互斥(重复触发返回 409)与限流三层。**限流只盖触发端点 `POST /api/update`,不盖 `GET /api/update/status`**:客户端发起更新后按固定间隔轮询状态直到终态,两者共用配额会让客户端把自己的进度显示打成 429。缺码返回 401 `totp_required`,错码 401 `totp_invalid`;**未绑定时全部放行**(渐进启用)。

绑定走 `/api/admin/totp`(master-only):`setup` 生成密钥与 10 个一次性恢复码(只下发这一次,恢复码只存 sha256 哈希),`confirm` 验码落库,`disable` 需当期码或恢复码。密钥存服务端 SQLite `totp_config` 单行表。

防锁死三层:①绑定时同一二维码扫进至少两处(手机验证器 + 电脑验证器/密码管理器);②恢复码存入密码管理器;③**服务器逃生舱**——SSH 登服务器后对业务库执行 `DELETE FROM totp_config; DELETE FROM totp_recovery_codes;` 并重启容器,即回到未绑定语义可重新绑定。攻击者只持有 API token 上不了服务器,此通道仅属于运维者。

客户端弹码链路在 `lib/totpChallenge.ts`:先裸调,遇 401 `totp_required` 才弹码重试(最多 3 次)。`sync/engine.ts` 的全量 pull(`fetchSyncPullResponse` 判 `sinceSeq` falsy)与全部 push(`submitPushBatch`,批量删除闸触发时才会真弹码,requestId 不变故重试仍幂等)均包在其中。弹窗宿主 `TotpPromptDialog` 挂在 App 根部,以模块级 setter 注册命令式 prompt;绑定/停用界面在 `SettingsTotpSection`。用户在弹码框点取消抛 `TotpCancelledError` 而非原始 401,调用方据此静默收敛——取消不是失败,不显示错误文案。

密钥纪律(零代码防线):master `AUTH_TOKEN` 只存自己设备的客户端,绝不进对话记录、脚本配置或公开平台;一切 agent/脚本场合只用窄域 `AGENT_TOKEN`。

## 陌生来源提醒

<a id="security-new-ip-alert"></a>

`known_ip_scopes` 表按 token tier(master/agent/dev_bypass)隔离记录见过的**来源范围**，主键 `(token_tier, scope_key)`。`scope_key` 由 `lib/ipScope.ts` 的 `computeIpScope` 算出，两套键并存、前缀不同因而不碰撞：**中国**（内置段表命中）走 `asn:<asn>|cn:<省>:<市>`，缺市退 `asn:<asn>|cn:<省>`（香港等 5802 个段只有省没有市，缺这档会掉进最宽的 asn 档）；**国外**仍走 GeoLite2 的 `asn:<asn>|geo:<cityGeonameId>`（城市档用 `geoname_id` 而非地名，理由见 [ADR 0025](../adr/0025-new-ip-alert-scoped-by-asn-and-city.md)）。中国档用归一后的中文省市名做键而非数字 id——内置表是固定版本、跨版本稳定，且键带 `cn:` 前缀、只用于中国，「同名不同国」碰撞不成立（[ADR 0028](../adr/0028-china-geo-from-builtin-ip2region-table.md)）。省市皆无或 ASN 缺失时退 `asn:<asn>` / `net:<网段前缀>`。收敛到范围而非精确 IP 是因为动态 IP 与 VPN 出口下按精确 IP 永远确认不完——代价是同运营商同城换 IP 不再报警，取舍见 ADR 0025。

`net:` 档的前缀由 `networkPrefix` 算，共四种形态：合法 IPv4 取 /24；合法 IPv6 取展开并去前导零后的 /64；真正的 IPv4-mapped / IPv4-compatible 形式（`::ffff:a.b.c.d`、`::a.b.c.d`）按内嵌 IPv4 的 /24；**不是合法 IP 的字符串按整串当前缀**（键即 `net:<原始串>`）。前置闸是 `node:net` 的 `isIP`，与 `geoip.ts` 的 `maxmind.validate` 是同一把闸——IP 取自 `X-Real-IP` / `X-Forwarded-For`，是外部可控字符串，这条兜底保证不同来源绝不被静默并成一个键（宁可对同一个来源多报一次）。

归属地由 `lib/geoip.ts` 合成两个数据源得到：**内置中国段表**（`lib/chinaGeo.ts` 二分查找 `assets/china-geo.bin`，约 750KB、随镜像发布）与 GeoLite2 离线库（City + ASN）。`lookupGeo` 先查中国段表——命中即中国（`country: "中国"`、省、市、运营商全取自带数据，ASN 号仍取自 GeoLite2-ASN）；未命中原样走 GeoLite2，地名取 `names["zh-CN"] ?? names.en ?? null`。国外路径不碰中国表。`lookupGeo` 在 IP 非法、两个 mmdb 都缺失且中国表未命中、或两个数据源都查不到该 IP 时返回 null（缺 mmdb 但中国表在时，中国 IP 仍有省市、ASN 为 null）。**单缺一个 mmdb 不是整体降级**：缺 City 库时 `asn` 仍有值，国外收敛落在 `asn:<asn>` 档（不是 `net:` 档），界面显示「位置未知」加运营商名；缺 ASN 库时国外收敛退回 `net:` 档，界面照常显示地名。`getGeoipReadiness()` 报告三个数据源各自是否就绪（city / asn / chinaTable），洞察页在任一为 false 时显示提示条，写明缺哪个、收敛退化到哪一档；半加载态的收敛范围比全就绪时宽。中国表缺文件或损坏时按「未命中」降级不报错，服务照常工作。请求日志的归属地不落库，`queryRequestLogs` 返回时实时查，展示走 `geoDisplayCity`（省市拼串，省是市的前缀时只出一个——直辖市不会打出「北京 北京市」）。中国表的生成与数据来源见 `assets/README.md` 与 [ADR 0028](../adr/0028-china-geo-from-builtin-ip2region-table.md)。

两个 reader 由 `readFileSync` 把整库读进内存常驻（City ≈ 60 MB + ASN ≈ 9 MB，合计约 70 MB RSS），**不是 mmap 按需读盘**：`lookupGeo` 必须同步（`requestAudit` 在 finally 里同步调用），而 maxmind 的 `openSync` 是 `() => never`、`open` 是异步，只剩 `Reader(Buffer)` 同步构造器一条路。这条路拿不到 `maxmind.open()` 内部挂的 LRU，所以 Reader 显式收一个解码缓存（`createDecodeCache`，满 10000 条整体清空），否则每次查询都要重新解码数据段。加载结果（含失败）缓存在模块级，库文件放入或替换后要重启进程才生效。

请求审计写入时同步判定，首见范围的日志行落 `is_new_ip=1`。`GET /api/admin/request-logs/new-ips` 返回 `{ newIps, geoip: { city, asn, chinaTable } }`——未确认的新范围列表加三个数据源的就绪状态（`chinaTable` 为中国段表；老客户端不认识该字段时按就绪处理），`POST .../new-ips/acknowledge`（body `{tokenTier, scopeKey}`）消化；设置页「服务端数据洞察」顶部展示提醒卡并标黄相关日志行。确认只是把该行 `acknowledged` 置 1：**无 TTL、无复报**，该 tier 下该 `scope_key` 此后永不再进未确认列表。**只提醒不拦截**——用户换网/出差 IP 常变，强拦截首先挡住本人；真拦截仍只依赖限流。public/missing/invalid/unknown tier 与空 IP 不记录。IP 可信度同请求审计一节：依赖反向代理清洗转发头。**归属地是按 IP 段推测的大致位置，不是定位，不可作为安全证据。**

## PWA API 缓存边界

Web PWA 只预缓存静态资源（JS、CSS、HTML、图标和图片）。`/api/**` 请求通过 Workbox `NetworkOnly` runtime caching 显式走网络，避免同步、导出、更新和管理接口被 service worker 返回陈旧响应。

前端构建产物里的 `version.json` 只是无凭据的静态 buildId 信号，不属于 `/api/**`，也不包含用户数据或 token。它刻意不进 Workbox precache，客户端以 `cache: "no-store"` 拉取它来判断网页前端是否需要刷新；命中新版本后执行的 service worker 注销和 Cache Storage 清理只影响浏览器静态资源缓存，不修改 IndexedDB、同步队列、备份或服务器数据。
