import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aggregate,
  daysBetween,
  loadFeatures,
  main,
  parseArgs,
  renderReport,
  usageSql,
  verdict,
} from "./usage-report.mjs";

let nextId = 1;
const row = (detail, device = "iPhone") => ({
  id: nextId++,
  timestamp: "2026-12-10 08:00:00",
  device,
  action: "feature_usage",
  detail: JSON.stringify(detail),
});
const rep = (id, day, c, device) => row({ v: 1, id, day, b: "b1", c }, device);

const TODAY = "2027-03-20";
const features = [
  { key: "page.overview", label: "全貌", since: "2026-12-09", window: 90, min: 3, route: "/goals" },
  { key: "todo.create", label: "底栏新建", since: "2026-12-09", window: 30, min: 3 },
  { key: "page.fresh", label: "新页", since: "2027-03-01", window: 90, min: 3, route: "/fresh" },
];

test("daysBetween 按日历天算", () => {
  assert.equal(daysBetween("2026-12-31", "2027-01-01"), 1);
  assert.equal(daysBetween("2027-03-20", "2027-03-20"), 0);
});

test("parseArgs：默认 90，夹在 30~365，坏参数报错", () => {
  assert.deepEqual(parseArgs([]), { days: 90 });
  assert.deepEqual(parseArgs(["--days", "7"]), { days: 30 });
  assert.deepEqual(parseArgs(["--days", "999"]), { days: 365 });
  assert.throws(() => parseArgs(["--days", "x"]));
  assert.throws(() => parseArgs(["--foo"]));
});

test("usageSql 只取 feature_usage，并多取 2 天余量", () => {
  const sql = usageSql(90);
  assert.match(sql, /action = 'feature_usage'/);
  assert.match(sql, /-92 days/);
});

test("aggregate：按 id 去重，30/90 天分窗，最后使用日取最大，today 当天与 90 天外不算", () => {
  const rows = [
    rep("a", "2027-03-19", { "todo.create": 2, "page.overview": 1 }, "iPhone"),
    rep("a", "2027-03-19", { "todo.create": 2, "page.overview": 1 }, "iPhone"), // 重投
    rep("b", "2027-01-10", { "page.overview": 5 }, "PC"),
    rep("c", "2027-03-20", { "todo.create": 9 }, "PC"), // 今天：不该出现（还没滚出来才对）
    rep("d", "2026-12-01", { "page.overview": 100 }, "PC"), // 109 天前
    row({ v: 2, id: "e", day: "2027-03-18", c: { "todo.create": 50 } }), // 未知版本
    rep("f", "2027-03-18", { "todo.create": -3, "page.overview": "x" }, "PC"), // 坏值
  ];
  const agg = aggregate(rows, { today: TODAY });
  assert.equal(agg.removed, 1);
  assert.deepEqual(
    { ...agg.byKey.get("todo.create"), devices: [...agg.byKey.get("todo.create").devices] },
    { n30: 2, n90: 2, last: "2027-03-19", devices: ["iPhone"] },
  );
  const overview = agg.byKey.get("page.overview");
  assert.equal(overview.n30, 1);
  assert.equal(overview.n90, 6);
  assert.equal(overview.last, "2027-03-19");
  assert.equal(agg.devices.size, 2);
});

test("verdict：登记不满窗口 → 数据不足（哪怕 0 次）；窗口内 < min → 候删；否则留", () => {
  assert.equal(verdict(features[2], undefined, TODAY), "数据不足");
  assert.equal(verdict(features[0], { n30: 0, n90: 2 }, TODAY), "候删");
  assert.equal(verdict(features[0], { n30: 0, n90: 3 }, TODAY), "留");
  assert.equal(verdict(features[1], { n30: 2, n90: 50 }, TODAY), "候删"); // 30 天窗口只看 n30
});

test("verdict 窗口边界：登记满 window 天才开始判", () => {
  const f = { ...features[0], since: "2026-12-20" };
  assert.equal(verdict(f, undefined, "2027-03-19"), "数据不足"); // 89 天
  assert.equal(verdict(f, undefined, "2027-03-20"), "候删"); // 90 天
});

test("renderReport：候删排最前，未登记的键单列", () => {
  const agg = aggregate(
    [rep("a", "2027-03-10", { "todo.create": 5, "old.key": 4 }, "PC"), rep("b", "2027-02-01", { "page.overview": 1 })],
    { today: TODAY },
  );
  const out = renderReport(features, agg, { today: TODAY, days: 90 });
  const tableRows = out.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| 结论"));
  assert.match(tableRows[0], /^\| 候删 \| 全貌 /);
  assert.match(tableRows[1], /^\| 数据不足 \| 新页 /);
  assert.match(tableRows[2], /^\| 留 \| 底栏新建 \| `todo.create` \| 5 \| 5 \| 2027-03-10 /);
  assert.match(out, /- `old.key`：90 天 4 次/);
});

test("真登记表能被读到且每项字段齐全", () => {
  const list = loadFeatures();
  assert.ok(list.length > 20);
  for (const f of list) assert.ok(f.key && f.label && f.since && f.window && f.min);
});

test("main：缺环境变量退 2；正常时把查询结果渲染出来", () => {
  const errors = [];
  const logs = [];
  const io = { error: (m) => errors.push(m), log: (m) => logs.push(m) };
  assert.equal(main([], {}, io), 2);
  assert.equal(main([], { TIMEDATA_PROD_SSH: "-oProxyCommand=x", TIMEDATA_PROD_DB: "/db" }, io), 2);
  let seenSql = "";
  const code = main([], { TIMEDATA_PROD_SSH: "root@host", TIMEDATA_PROD_DB: "/db" }, io, {
    query: (_t, _db, sql) => {
      seenSql = sql;
      return [rep("z", "2027-03-19", { "todo.create": 3 })];
    },
    today: TODAY,
    features,
  });
  assert.equal(code, 0);
  assert.match(seenSql, /feature_usage/);
  assert.match(logs.at(-1), /\| 留 \| 底栏新建 /);
});
