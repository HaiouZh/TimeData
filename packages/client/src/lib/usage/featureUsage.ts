import { matchPath } from "react-router";
import { CURRENT_BUILD_ID } from "../frontendUpdate.js";
import { type RecoveryKV, defaultRecoveryKV } from "../recovery/kv.js";
import { type PendingReport, SYNC_LOG_DETAIL_MAX, stashPendingReport } from "../recovery/pendingReports.js";
import { newReportId } from "../recovery/reportId.js";
import { STORAGE_KEYS } from "../storageKeys.js";
import { getDateString } from "../time.js";
import featureList from "./features.json";

/**
 * 功能计数器（workbench-slim 阶段2）。登记表在 features.json（报告脚本也读它），
 * 本地按「日期 → 键 → 次数」累计，今天之前的每一天合成 `feature_usage` 上报、随同步进服务端 sync_logs。
 * 计数是旁路观测：任何异常都吞掉，不能影响界面。
 */
export interface FeatureDef {
  key: string;
  label: string;
  /** 登记日 YYYY-MM-DD，判死线从这天起算。 */
  since: string;
  window: 30 | 90;
  /** 窗口内少于这个次数 → 月报列为候删。 */
  min: number;
  /** 有 = 页面（AppRoutes 的 path 模式）；无 = 动作。 */
  route?: string;
}

export const FEATURES: readonly FeatureDef[] = featureList as FeatureDef[];

export const FEATURE_USAGE_ACTION = "feature_usage";

export interface UsageDeps {
  kv: RecoveryKV;
  now: () => Date;
  stash: (report: PendingReport) => boolean;
  newId: () => string;
  build: string;
  /** 本次打开应用里已计过的页面键。 */
  seen: Set<string>;
}

const defaultDeps: UsageDeps = {
  kv: defaultRecoveryKV,
  now: () => new Date(),
  stash: (report) => stashPendingReport(report),
  newId: () => newReportId(),
  build: CURRENT_BUILD_ID,
  seen: new Set<string>(),
};

type DayCounts = Record<string, number>;
type UsageStore = Record<string, DayCounts>;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function readStore(kv: RecoveryKV): UsageStore {
  const raw = kv.get(STORAGE_KEYS.featureUsage);
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const store: UsageStore = {};
  for (const [day, counts] of Object.entries(parsed as Record<string, unknown>)) {
    if (!DAY_RE.test(day) || typeof counts !== "object" || counts === null || Array.isArray(counts)) continue;
    const clean: DayCounts = {};
    for (const [key, n] of Object.entries(counts as Record<string, unknown>)) {
      if (typeof n === "number" && Number.isFinite(n) && n > 0) clean[key] = Math.floor(n);
    }
    if (Object.keys(clean).length > 0) store[day] = clean;
  }
  return store;
}

function writeStore(kv: RecoveryKV, store: UsageStore): void {
  if (Object.keys(store).length === 0) kv.remove(STORAGE_KEYS.featureUsage);
  else kv.set(STORAGE_KEYS.featureUsage, JSON.stringify(store));
}

function makeDetail(deps: UsageDeps, day: string, counts: DayCounts): string {
  return JSON.stringify({ v: 1, id: deps.newId(), day, b: deps.build, c: counts });
}

/** 一天的计数切成若干块，每块序列化后不超过服务端 detail 上限。 */
function chunkDay(deps: UsageDeps, day: string, counts: DayCounts): PendingReport[] {
  const reports: PendingReport[] = [];
  let chunk: DayCounts = {};
  const flush = () => {
    const keys = Object.keys(chunk);
    if (keys.length === 0) return;
    const total = keys.reduce((sum, k) => sum + (chunk[k] ?? 0), 0);
    reports.push({ action: FEATURE_USAGE_ACTION, detail: makeDetail(deps, day, chunk), record_count: total });
    chunk = {};
  };
  for (const [key, n] of Object.entries(counts)) {
    const next = { ...chunk, [key]: n };
    // 用占位 id 量长度：真 id 由 newReportId 生成、长度固定，占位取同长。
    const probe = JSON.stringify({ v: 1, id: "x".repeat(24), day, b: deps.build, c: next });
    if (probe.length > SYNC_LOG_DETAIL_MAX && Object.keys(chunk).length > 0) {
      flush();
      chunk = { [key]: n };
    } else {
      chunk = next;
    }
  }
  flush();
  return reports;
}

/** 把今天之前的每一天合成上报并从本地删掉。返回上报条数。 */
export function rollFeatureUsage(deps: UsageDeps = defaultDeps): number {
  try {
    const today = getDateString(deps.now());
    const store = readStore(deps.kv);
    let sent = 0;
    let changed = false;
    for (const day of Object.keys(store).sort()) {
      if (day >= today) continue;
      for (const report of chunkDay(deps, day, store[day] ?? {})) {
        deps.stash(report);
        sent += 1;
      }
      delete store[day];
      changed = true;
    }
    if (changed) writeStore(deps.kv, store);
    return sent;
  } catch {
    return 0;
  }
}

export function countFeature(key: string, deps: UsageDeps = defaultDeps): void {
  try {
    rollFeatureUsage(deps);
    const today = getDateString(deps.now());
    const store = readStore(deps.kv);
    const day = store[today] ?? {};
    day[key] = (day[key] ?? 0) + 1;
    store[today] = day;
    writeStore(deps.kv, store);
  } catch {
    // 旁路观测，失败就当没计。
  }
}

export function countFeatureOncePerSession(key: string, deps: UsageDeps = defaultDeps): void {
  if (deps.seen.has(key)) return;
  deps.seen.add(key);
  countFeature(key, deps);
}

/** 路径 → 页面登记键。多个模式都匹配时取参数段最少的（`/goals/manage` 优先于 `/goals/:id`）。 */
export function featureKeyForPath(pathname: string): string | null {
  let best: { key: string; params: number } | null = null;
  for (const f of FEATURES) {
    if (!f.route || !matchPath({ path: f.route, end: true }, pathname)) continue;
    const params = (f.route.match(/:/g) ?? []).length;
    if (!best || params < best.params) best = { key: f.key, params };
  }
  return best?.key ?? null;
}
