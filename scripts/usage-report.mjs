#!/usr/bin/env node
/**
 * 功能月报（workbench-slim 阶段2，design §4）。
 *
 * 只读生产库出报告，不写任何东西。取数复用 ios-report.mjs 的 ssh + `sqlite3 -readonly -json` 一条路，
 * 只取 `action = 'feature_usage'`（端上按天合成的功能计数，detail = {v:1,id,day,b,c:{键:次数}}）。
 * 按 id 去重后按键汇总近 30 / 90 天次数与最后使用日，对照登记表 packages/client/src/lib/usage/features.json 给结论：
 *   登记未满一个 window → 数据不足；window 内次数 < min → 候删；否则 → 留。
 * 「数据里有、登记表没有」的键单列（旧包上报的、或已删掉的功能）。
 *
 * 用法：
 *   TIMEDATA_PROD_SSH=<ssh 目标> TIMEDATA_PROD_DB=<生产库路径> node scripts/usage-report.mjs [--days 90]
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dedupeLogs, runRemoteQuery } from "./ios-report.mjs";
import { validateSshTarget } from "./kbd-report.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FEATURES_PATH = join(ROOT, "packages", "client", "src", "lib", "usage", "features.json");
const DAYS_MIN = 30;
const DAYS_MAX = 365;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function loadFeatures(path = FEATURES_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function parseArgs(argv) {
  let days = 90;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--days") {
      const raw = argv[i + 1];
      i += 1;
      if (!/^\d+$/.test(raw ?? "")) throw new Error(`--days 要一个整数，收到：${String(raw)}`);
      days = Math.min(DAYS_MAX, Math.max(DAYS_MIN, Number(raw)));
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  return { days };
}

/** 上报晚于使用日（次日打开才滚出来），多取 2 天余量，按 detail.day 再精确截断。 */
export function usageSql(days) {
  return (
    "SELECT id, timestamp, device, action, detail FROM sync_logs" +
    ` WHERE timestamp >= datetime('now','-${days + 2} days') AND action = 'feature_usage'` +
    " ORDER BY id"
  );
}

/** 两个 YYYY-MM-DD 之间相差的天数（b − a）。 */
export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function localToday(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 汇总：键 → {n30, n90, last, devices}。只算 today 之前 1~90 天的使用日。 */
export function aggregate(rows, { today }) {
  const { kept, removed } = dedupeLogs(rows);
  const byKey = new Map();
  const devices = new Set();
  let reports = 0;
  for (const row of kept) {
    const p = row.parsed;
    if (p?.v !== 1 || typeof p.day !== "string" || !DAY_RE.test(p.day) || typeof p.c !== "object" || p.c === null) {
      continue;
    }
    const age = daysBetween(p.day, today);
    if (age < 1 || age > 90) continue;
    reports += 1;
    if (row.device) devices.add(row.device);
    for (const [key, n] of Object.entries(p.c)) {
      if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) continue;
      const entry = byKey.get(key) ?? { n30: 0, n90: 0, last: null, devices: new Set() };
      entry.n90 += n;
      if (age <= 30) entry.n30 += n;
      if (!entry.last || p.day > entry.last) entry.last = p.day;
      if (row.device) entry.devices.add(row.device);
      byKey.set(key, entry);
    }
  }
  return { byKey, removed, reports, devices };
}

export function verdict(feature, entry, today) {
  if (daysBetween(feature.since, today) < feature.window) return "数据不足";
  const count = feature.window === 30 ? (entry?.n30 ?? 0) : (entry?.n90 ?? 0);
  return count < feature.min ? "候删" : "留";
}

const VERDICT_ORDER = { 候删: 0, 数据不足: 1, 留: 2 };

export function renderReport(features, agg, { today, days }) {
  const rows = features.map((f) => {
    const e = agg.byKey.get(f.key);
    return { f, e, v: verdict(f, e, today) };
  });
  rows.sort(
    (a, b) =>
      VERDICT_ORDER[a.v] - VERDICT_ORDER[b.v] || (a.e?.n90 ?? 0) - (b.e?.n90 ?? 0) || a.f.key.localeCompare(b.f.key),
  );
  const lines = [
    `# 功能月报（截至 ${today}，取近 ${days} 天上报）`,
    "",
    `有效上报 ${agg.reports} 条（去重 ${agg.removed} 条），设备 ${agg.devices.size} 台。`,
    "",
    "| 结论 | 功能 | 键 | 30 天 | 90 天 | 最后使用 | 判死线 |",
    "|---|---|---|---:|---:|---|---|",
  ];
  for (const { f, e, v } of rows) {
    lines.push(
      `| ${v} | ${f.label} | \`${f.key}\` | ${e?.n30 ?? 0} | ${e?.n90 ?? 0} | ${e?.last ?? "—"} | ${f.window} 天 < ${f.min} 次（${f.since} 起）|`,
    );
  }
  const known = new Set(features.map((f) => f.key));
  const unknown = [...agg.byKey.entries()].filter(([k]) => !known.has(k));
  lines.push("", "## 数据里有、登记表没有的键", "");
  if (unknown.length === 0) lines.push("无。");
  for (const [k, e] of unknown) lines.push(`- \`${k}\`：90 天 ${e.n90} 次，最后 ${e.last}`);
  return lines.join("\n");
}

export function main(argv = process.argv.slice(2), env = process.env, io = console, deps = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    io.error(String(error?.message ?? error));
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
  const today = deps.today ?? localToday();
  const features = deps.features ?? loadFeatures();
  const rows = query(target, dbPath, usageSql(args.days));
  io.log(renderReport(features, aggregate(rows, { today }), { today, days: args.days }));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main();
}
