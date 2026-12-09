#!/usr/bin/env node
/**
 * 写入型功能一次性盘点（workbench-slim 阶段2，design §4）。
 *
 * 只读生产库，对服务端各域表统计近 30 / 90 天新建数、改动数与最后改动时间，回答「这个功能还有没有人在写」。
 * 纯端上数据（日记等）不在服务端，靠功能计数（usage-report.mjs）覆盖。
 * 取数复用 ios-report.mjs 的 ssh + `sqlite3 -readonly -json` 一条路。
 *
 * 用法：
 *   TIMEDATA_PROD_SSH=<ssh 目标> TIMEDATA_PROD_DB=<生产库路径> node scripts/usage-inventory.mjs
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runRemoteQuery } from "./ios-report.mjs";
import { validateSshTarget } from "./kbd-report.mjs";

/** created 为 null = 该表没有建表时间列（只看改动）。where 只写死在这里，不接外部输入。 */
export const ITEMS = [
  { key: "quick_notes", label: "速记", table: "quick_notes", created: "created_at", updated: "updated_at" },
  { key: "tasks", label: "任务（全部）", table: "tasks", created: "created_at", updated: "updated_at" },
  {
    key: "tasks_recurring",
    label: "重复任务",
    table: "tasks",
    created: "created_at",
    updated: "updated_at",
    where: "recurrence IS NOT NULL AND recurrence != ''",
  },
  {
    key: "tasks_tagged",
    label: "带标签任务",
    table: "tasks",
    created: "created_at",
    updated: "updated_at",
    where: "tags != '[]'",
  },
  {
    key: "goals_project",
    label: "项目",
    table: "goals",
    created: "created_at",
    updated: "updated_at",
    where: "kind = 'project'",
  },
  {
    key: "goals_other",
    label: "目标（非项目）",
    table: "goals",
    created: "created_at",
    updated: "updated_at",
    where: "kind != 'project'",
  },
  {
    key: "goal_layout_pins",
    label: "全貌布局（拖动位置）",
    table: "goal_layout_pins",
    created: null,
    updated: "updated_at",
  },
  { key: "task_relations", label: "依赖关系", table: "task_relations", created: "created_at", updated: "updated_at" },
  { key: "tracks", label: "轨道", table: "tracks", created: "created_at", updated: "updated_at" },
  { key: "track_steps", label: "轨道步骤", table: "track_steps", created: "created_at", updated: "updated_at" },
  {
    key: "track_milestones",
    label: "轨道里程碑",
    table: "track_milestones",
    created: "created_at",
    updated: "updated_at",
  },
  { key: "sessions", label: "专注会话", table: "sessions", created: "created_at", updated: "updated_at" },
  { key: "time_entries", label: "时间记录", table: "time_entries", created: "created_at", updated: "updated_at" },
  { key: "categories", label: "分类", table: "categories", created: "created_at", updated: "updated_at" },
];

function within(col, days) {
  return `SUM(CASE WHEN julianday(${col}) >= julianday('now','-${days} days') THEN 1 ELSE 0 END)`;
}

export function inventorySql(items = ITEMS) {
  return items
    .map((it, i) => {
      const c30 = it.created ? within(it.created, 30) : "NULL";
      const c90 = it.created ? within(it.created, 90) : "NULL";
      return (
        `SELECT ${i} AS ord, '${it.key}' AS key, COUNT(*) AS total, ${c30} AS c30, ${c90} AS c90,` +
        ` ${within(it.updated, 30)} AS u30, ${within(it.updated, 90)} AS u90, MAX(${it.updated}) AS last` +
        ` FROM ${it.table}${it.where ? ` WHERE ${it.where}` : ""}`
      );
    })
    .join(" UNION ALL ")
    .concat(" ORDER BY ord");
}

const num = (v) => (v === null || v === undefined ? "—" : String(v));

export function renderInventory(rows, items = ITEMS) {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const lines = [
    "# 写入型功能盘点",
    "",
    "| 功能 | 总条数 | 30 天新建 | 90 天新建 | 30 天改动 | 90 天改动 | 最后改动 |",
    "|---|---:|---:|---:|---:|---:|---|",
  ];
  for (const it of items) {
    const r = byKey.get(it.key);
    lines.push(
      `| ${it.label} | ${num(r?.total)} | ${num(r?.c30)} | ${num(r?.c90)} | ${num(r?.u30)} | ${num(r?.u90)} | ${r?.last ?? "—"} |`,
    );
  }
  return lines.join("\n");
}

export function main(argv = process.argv.slice(2), env = process.env, io = console, deps = {}) {
  if (argv.length > 0) {
    io.error(`未知参数：${argv[0]}`);
    return 2;
  }
  const dbPath = env.TIMEDATA_PROD_DB;
  if (!env.TIMEDATA_PROD_SSH || !dbPath) {
    io.error("需要环境变量 TIMEDATA_PROD_SSH（ssh 目标）与 TIMEDATA_PROD_DB（生产库路径）");
    return 2;
  }
  let target;
  try {
    target = validateSshTarget(env.TIMEDATA_PROD_SSH);
  } catch (error) {
    io.error(String(error?.message ?? error));
    return 2;
  }
  const query = deps.query ?? runRemoteQuery;
  io.log(renderInventory(query(target, dbPath, inventorySql())));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main();
}
