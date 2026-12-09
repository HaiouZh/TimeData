import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FEATURES } from "./featureUsage.ts";

// 未登记入口门禁（workbench-slim 阶段2 design §4）：新页面不登记 → 月报里永远看不到它、阶段5 无从判去留。
const SRC = fileURLToPath(new URL("../../", import.meta.url));
const routesSource = readFileSync(join(SRC, "components/app-shell/AppRoutes.tsx"), "utf8");
const routePaths = [...routesSource.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(?:ts|tsx)$/.test(name) && !/\.test\.(?:ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const usedActionKeys = new Set<string>();
for (const file of sourceFiles(SRC)) {
  for (const m of readFileSync(file, "utf8").matchAll(/countFeature(?:OncePerSession)?\(\s*"([^"]+)"/g)) {
    usedActionKeys.add(m[1] as string);
  }
}

describe("功能登记表：未登记入口门禁", () => {
  it("AppRoutes 的每个 path 都已登记", () => {
    expect(routePaths.length).toBeGreaterThan(20);
    const registered = new Set(FEATURES.map((f) => f.route).filter(Boolean));
    expect(routePaths.filter((p) => !registered.has(p))).toEqual([]);
  });

  it("登记的页面都还在 AppRoutes 里（删了页面要同步删登记）", () => {
    const live = new Set(routePaths);
    expect(FEATURES.filter((f) => f.route && !live.has(f.route)).map((f) => f.key)).toEqual([]);
  });

  it("源码里计数用到的键都已登记", () => {
    expect(usedActionKeys.size).toBeGreaterThan(0);
    const keys = new Set(FEATURES.map((f) => f.key));
    expect([...usedActionKeys].filter((k) => !keys.has(k))).toEqual([]);
  });

  it("登记的动作键都有计数调用（没人计的键月报里会被误判候删）", () => {
    expect(FEATURES.filter((f) => !f.route && !usedActionKeys.has(f.key)).map((f) => f.key)).toEqual([]);
  });

  it("键不重复、since 是合法日期、window 只取 30/90、min ≥ 1", () => {
    expect(new Set(FEATURES.map((f) => f.key)).size).toBe(FEATURES.length);
    for (const f of FEATURES) {
      expect(f.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(f.since))).toBe(false);
      expect([30, 90]).toContain(f.window);
      expect(f.min).toBeGreaterThanOrEqual(1);
      expect(f.label.length).toBeGreaterThan(0);
    }
  });
});
