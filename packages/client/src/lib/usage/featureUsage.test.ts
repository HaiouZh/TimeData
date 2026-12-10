import { describe, expect, it } from "vitest";
import type { RecoveryKV } from "../recovery/kv.ts";
import { type PendingReport, SYNC_LOG_DETAIL_MAX } from "../recovery/pendingReports.ts";
import { STORAGE_KEYS } from "../storageKeys.ts";
import {
  type UsageDeps,
  countFeature,
  countFeatureOncePerSession,
  featureKeyForPath,
  rollFeatureUsage,
} from "./featureUsage.ts";

function memoryKV(initial: Record<string, string> = {}): RecoveryKV & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    get: (key) => data[key] ?? null,
    set: (key, value) => {
      data[key] = value;
    },
    remove: (key) => {
      delete data[key];
    },
  };
}

function makeDeps(nowIso: string, kv = memoryKV()) {
  const stashed: PendingReport[] = [];
  let seq = 0;
  let current = new Date(nowIso);
  const deps: UsageDeps = {
    kv,
    now: () => current,
    stash: (report) => {
      stashed.push(report);
      return true;
    },
    newId: () => `id-${++seq}`,
    build: "b1",
    seen: new Set<string>(),
  };
  return {
    deps,
    kv,
    stashed,
    setNow: (iso: string) => {
      current = new Date(iso);
    },
  };
}

function stored(kv: RecoveryKV): Record<string, Record<string, number>> {
  return JSON.parse(kv.get(STORAGE_KEYS.featureUsage) ?? "{}");
}

function details(reports: PendingReport[]) {
  return reports.map((r) => JSON.parse(r.detail ?? "{}"));
}

// 本地正午，避开任何时区下的日界。
const DAY1 = "2026-12-09T12:00:00+08:00";
const DAY2 = "2026-12-10T12:00:00+08:00";

describe("功能计数：本地按天累计", () => {
  it("同一天同一键累加，不上报", () => {
    const { deps, kv, stashed } = makeDeps(DAY1);
    countFeature("todo.create", deps);
    countFeature("todo.create", deps);
    countFeature("todo.search", deps);
    expect(stashed).toHaveLength(0);
    expect(stored(kv)).toEqual({ "2026-12-09": { "todo.create": 2, "todo.search": 1 } });
  });

  it("跨天：只把昨天合成一条 feature_usage 上报并从本地删掉，今天的照常累计", () => {
    const { deps, kv, stashed, setNow } = makeDeps(DAY1);
    countFeature("todo.create", deps);
    countFeature("todo.create", deps);
    setNow(DAY2);
    countFeature("todo.search", deps);
    expect(stashed).toHaveLength(1);
    expect(stashed[0]?.action).toBe("feature_usage");
    expect(stashed[0]?.record_count).toBe(2);
    expect(details(stashed)[0]).toEqual({ v: 1, id: "id-1", day: "2026-12-09", b: "b1", c: { "todo.create": 2 } });
    expect(stored(kv)).toEqual({ "2026-12-10": { "todo.search": 1 } });
  });

  it("再滚一次不重复上报同一天", () => {
    const { deps, stashed, setNow } = makeDeps(DAY1);
    countFeature("todo.create", deps);
    setNow(DAY2);
    expect(rollFeatureUsage(deps)).toBe(1);
    expect(rollFeatureUsage(deps)).toBe(0);
    expect(stashed).toHaveLength(1);
  });

  it("今天的计数滚动时不动", () => {
    const { deps, kv, stashed } = makeDeps(DAY1);
    countFeature("todo.create", deps);
    expect(rollFeatureUsage(deps)).toBe(0);
    expect(stashed).toHaveLength(0);
    expect(stored(kv)).toEqual({ "2026-12-09": { "todo.create": 1 } });
  });

  it("存储里是坏 JSON / 非对象时当空处理，不抛", () => {
    for (const raw of ["{坏", "[1,2]", '"x"', '{"2026-12-08":"nope","2026-12-07":{"a":"x","b":2}}']) {
      const { deps, stashed } = makeDeps(DAY1, memoryKV({ [STORAGE_KEYS.featureUsage]: raw }));
      expect(() => countFeature("todo.create", deps)).not.toThrow();
      for (const d of details(stashed)) {
        for (const n of Object.values(d.c)) expect(typeof n).toBe("number");
      }
    }
  });

  it("存储读写抛错也不抛到调用方", () => {
    const broken: RecoveryKV = {
      get: () => {
        throw new Error("denied");
      },
      set: () => {
        throw new Error("denied");
      },
      remove: () => {
        throw new Error("denied");
      },
    };
    const { deps } = makeDeps(DAY1);
    expect(() => countFeature("todo.create", { ...deps, kv: broken })).not.toThrow();
    expect(() => rollFeatureUsage({ ...deps, kv: broken })).not.toThrow();
  });

  it("某天键多到 detail 超上限时拆成多条，每条不超上限、次数总和不变", () => {
    const day: Record<string, number> = {};
    for (let i = 0; i < 60; i += 1) day[`page.someRatherLongFeatureName${i}`] = 12345;
    const { deps, stashed } = makeDeps(
      DAY2,
      memoryKV({ [STORAGE_KEYS.featureUsage]: JSON.stringify({ "2026-12-09": day }) }),
    );
    rollFeatureUsage(deps);
    expect(stashed.length).toBeGreaterThan(1);
    for (const r of stashed) expect((r.detail ?? "").length).toBeLessThanOrEqual(SYNC_LOG_DETAIL_MAX);
    const merged: Record<string, number> = {};
    for (const d of details(stashed)) Object.assign(merged, d.c);
    expect(merged).toEqual(day);
    expect(new Set(details(stashed).map((d) => d.id)).size).toBe(stashed.length);
  });
});

describe("页面计数：每次打开应用每页最多 1 次", () => {
  it("同一键第二次不计", () => {
    const { deps, kv } = makeDeps(DAY1);
    countFeatureOncePerSession("page.todo", deps);
    countFeatureOncePerSession("page.todo", deps);
    countFeatureOncePerSession("page.overview", deps);
    expect(stored(kv)).toEqual({ "2026-12-09": { "page.todo": 1, "page.overview": 1 } });
  });

  it("路径按路由模式归到登记键：带参数的按模式，静态段优先于参数段", () => {
    expect(featureKeyForPath("/")).toBe("page.timeline");
    expect(featureKeyForPath("/goals")).toBe("page.goals");
    expect(featureKeyForPath("/overview")).toBe("page.overview");
    expect(featureKeyForPath("/goals/manage")).toBe("page.goalsManage");
    expect(featureKeyForPath("/goals/abc123")).toBe("page.goalDetail");
    expect(featureKeyForPath("/entries/e1/edit")).toBe("page.entryEdit");
    expect(featureKeyForPath("/todo/")).toBe("page.todo");
    expect(featureKeyForPath("/no-such-page")).toBeNull();
  });
});
