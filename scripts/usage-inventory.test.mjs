import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ITEMS, inventorySql, main, renderInventory } from "./usage-inventory.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** 从服务端 schema.ts 抠出全部建表语句——SQL 写错列名、或服务端改了列名，这条测试会红。 */
function serverCreateTables() {
  const source = readFileSync(join(ROOT, "packages", "server", "src", "db", "schema.ts"), "utf8");
  return [...source.matchAll(/CREATE TABLE IF NOT EXISTS [\s\S]*?\n\s*\);/g)].map((m) => m[0]);
}

async function openSqlite() {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(":memory:");
  } catch {
    return null;
  }
}

test("盘点 SQL 在服务端真实表结构上能跑，窗口与条件生效", async (t) => {
  const db = await openSqlite();
  if (!db) {
    t.skip("当前 node 没有 node:sqlite");
    return;
  }
  const creates = serverCreateTables();
  assert.ok(creates.length >= 10);
  for (const sql of creates) db.exec(sql);

  const now = Date.now();
  const iso = (daysAgo) => new Date(now - daysAgo * 86_400_000).toISOString();
  const insertTask = db.prepare(
    "INSERT INTO tasks (id, title, recurrence, tags, created_at, updated_at) VALUES (?, 't', ?, ?, ?, ?)",
  );
  insertTask.run("t1", null, "[]", iso(5), iso(1));
  insertTask.run("t2", '{"freq":"daily"}', '["a"]', iso(60), iso(40));
  insertTask.run("t3", null, "[]", iso(200), iso(200));
  db.prepare(
    "INSERT INTO goal_layout_pins (goal_id, node_kind, node_id, x, y, updated_at) VALUES ('g', 'task', 't1', 0, 0, ?)",
  ).run(iso(2));

  const rows = db.prepare(inventorySql()).all();
  assert.equal(rows.length, ITEMS.length);
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.deepEqual(
    { total: by.tasks.total, c30: by.tasks.c30, c90: by.tasks.c90, u30: by.tasks.u30, u90: by.tasks.u90 },
    { total: 3, c30: 1, c90: 2, u30: 1, u90: 2 },
  );
  assert.equal(by.tasks.last, iso(1));
  assert.equal(by.tasks_recurring.total, 1);
  assert.equal(by.tasks_tagged.total, 1);
  assert.equal(by.goal_layout_pins.c30, null);
  assert.equal(by.goal_layout_pins.u30, 1);
  assert.equal(by.quick_notes.total, 0);
});

test("renderInventory：每项一行，缺数据显示 —", () => {
  const out = renderInventory([{ key: "tasks", total: 3, c30: 1, c90: 2, u30: 1, u90: 2, last: "2027-01-01" }]);
  const rows = out.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| 功能"));
  assert.equal(rows.length, ITEMS.length);
  assert.match(out, /\| 任务（全部） \| 3 \| 1 \| 2 \| 1 \| 2 \| 2027-01-01 \|/);
  assert.match(out, /\| 速记 \| — \| — \| — \| — \| — \| — \|/);
});

test("main：多余参数与缺环境变量退 2", () => {
  const io = { error: () => {}, log: () => {} };
  assert.equal(main(["--x"], { TIMEDATA_PROD_SSH: "h", TIMEDATA_PROD_DB: "/d" }, io), 2);
  assert.equal(main([], {}, io), 2);
  let logged = "";
  const code = main(
    [],
    { TIMEDATA_PROD_SSH: "root@h", TIMEDATA_PROD_DB: "/d" },
    { error: () => {}, log: (m) => (logged = m) },
    {
      query: () => [],
    },
  );
  assert.equal(code, 0);
  assert.match(logged, /# 写入型功能盘点/);
});
