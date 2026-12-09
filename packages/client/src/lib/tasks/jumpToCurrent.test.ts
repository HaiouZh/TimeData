import type { Recurrence, Task } from "@timedata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { markSyncAttempted, resetSyncAttempt } from "../../sync/engine.js";
import { db, resetDb } from "../../test/dbReset.js";
import { setCloudSyncEnabled } from "../cloudSyncSetting.js";
import { addTask, jumpRuleToCurrent, markOccurrenceSkipped, runMaterialization } from "../tasks.js";
import { planJumpToCurrent } from "./jumpToCurrent.js";
import { localDateOf } from "./placement.js";

beforeEach(resetDb);
afterEach(() => {
  setCloudSyncEnabled(false);
  resetSyncAttempt();
});

/** 本地日期 2026-06-dd 的上午 10 点（避开日界）。2026-06-01 是周一。 */
const day = (d: number, hour = 10) => new Date(2026, 5, d, hour);

async function makeRule(recurrence: Recurrence, startDay: number): Promise<Task> {
  return addTask({ title: "周总结", recurrence, startAt: localDateOf(day(startDay)), now: day(startDay, 6) });
}

async function occurrencesOf(ruleId: string): Promise<Task[]> {
  return db.tasks.where("ruleId").equals(ruleId).toArray();
}

const dateOf = (o: Task) => o.scheduledAt?.slice(0, 10);

describe("planJumpToCurrent：算出要跳哪几天、本次是哪天", () => {
  it("每日规则落后 5 天 → 跳过前 5 天，本次是今天", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due" }, 1);
    await runMaterialization(day(1));
    const plan = planJumpToCurrent(rule, await occurrencesOf(rule.id), day(6));
    expect(plan).toEqual({
      skipDates: ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"],
      targetDate: "2026-06-06",
    });
  });

  it("每周一的规则、今天周三 → 本次是本周一，不是下周一", async () => {
    const rule = await makeRule({ freq: "weekly", interval: 1, byWeekday: [1], basis: "due" }, 1);
    await runMaterialization(day(1));
    const plan = planJumpToCurrent(rule, await occurrencesOf(rule.id), day(24));
    expect(plan).toEqual({ skipDates: ["2026-06-01", "2026-06-08", "2026-06-15"], targetDate: "2026-06-22" });
  });

  it("当前那发就是本次 → null（不出按钮）", async () => {
    const rule = await makeRule({ freq: "weekly", interval: 1, byWeekday: [1], basis: "due" }, 1);
    await runMaterialization(day(3));
    expect(planJumpToCurrent(rule, await occurrencesOf(rule.id), day(3))).toBeNull();
  });

  it("count 规则中途耗尽 → 停在最后一发", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due", count: 3 }, 1);
    await runMaterialization(day(1));
    const plan = planJumpToCurrent(rule, await occurrencesOf(rule.id), day(10));
    expect(plan).toEqual({ skipDates: ["2026-06-01", "2026-06-02"], targetDate: "2026-06-03" });
  });

  it("没有待处理的发次 → null", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due" }, 1);
    expect(planJumpToCurrent(rule, [], day(10))).toBeNull();
  });
});

describe("jumpRuleToCurrent：一个事务内写入", () => {
  it("落下的发次都标跳过、只剩本次待处理；原 pending 那发写 skip 日志", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due" }, 1);
    await runMaterialization(day(1));
    const plan = await jumpRuleToCurrent(rule.id, { now: day(4) });
    expect(plan.targetDate).toBe("2026-06-04");

    const occs = await occurrencesOf(rule.id);
    const pending = occs.filter((o) => !o.done && !o.skipped);
    expect(pending.map(dateOf)).toEqual(["2026-06-04"]);
    expect(
      occs
        .filter((o) => o.skipped)
        .map(dateOf)
        .sort(),
    ).toEqual(["2026-06-01", "2026-06-02", "2026-06-03"]);

    const first = occs.find((o) => dateOf(o) === "2026-06-01");
    const logs = await db.syncLog
      .where("recordId")
      .equals(first?.id ?? "")
      .toArray();
    expect(logs.some((l) => l.action === "update" && l.op?.type === "skip")).toBe(true);
    const middle = occs.find((o) => dateOf(o) === "2026-06-02");
    const middleLogs = await db.syncLog
      .where("recordId")
      .equals(middle?.id ?? "")
      .toArray();
    expect(middleLogs.map((l) => l.action)).toEqual(["create"]);
  });

  it("终态与逐次跳过一致（之后照常逐次推进）", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due" }, 1);
    await runMaterialization(day(1));
    await jumpRuleToCurrent(rule.id, { now: day(4) });
    const pending = (await occurrencesOf(rule.id)).find((o) => !o.done && !o.skipped);
    await markOccurrenceSkipped(pending?.id ?? "", { now: day(5) });
    const next = (await occurrencesOf(rule.id)).filter((o) => !o.done && !o.skipped);
    expect(next.map(dateOf)).toEqual(["2026-06-05"]);
  });

  it("已经是本次 → 报错且不写", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due" }, 1);
    await runMaterialization(day(1));
    const before = await db.syncLog.count();
    await expect(jumpRuleToCurrent(rule.id, { now: day(1) })).rejects.toThrow("已经是本次");
    expect(await db.syncLog.count()).toBe(before);
  });

  it("本会话还没和服务器对过账（物化闸未开）→ 拒绝且零写入", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due" }, 1);
    await runMaterialization(day(1));
    setCloudSyncEnabled(true);
    resetSyncAttempt();
    const before = await db.syncLog.count();
    await expect(jumpRuleToCurrent(rule.id, { now: day(6) })).rejects.toThrow("还没和服务器对过账");
    expect(await db.syncLog.count()).toBe(before);
    expect((await occurrencesOf(rule.id)).filter((o) => o.skipped)).toHaveLength(0);

    markSyncAttempted();
    await expect(jumpRuleToCurrent(rule.id, { now: day(6) })).resolves.toMatchObject({ targetDate: "2026-06-06" });
  });

  it("中间某天的发次已从别的设备同步来（待处理）→ 改成跳过，不重复建", async () => {
    const rule = await makeRule({ freq: "daily", interval: 1, basis: "due" }, 1);
    await runMaterialization(day(1));
    const occs = await occurrencesOf(rule.id);
    const synced = { ...(occs[0] as Task), id: `occ:${rule.id}:2026-06-02`, scheduledAt: localDateOf(day(2)) };
    await db.tasks.add(synced);
    await jumpRuleToCurrent(rule.id, { now: day(4) });
    const all = await occurrencesOf(rule.id);
    expect(all.filter((o) => dateOf(o) === "2026-06-02")).toHaveLength(1);
    expect(all.find((o) => dateOf(o) === "2026-06-02")?.skipped).toBe(true);
    expect(all.filter((o) => !o.done && !o.skipped).map(dateOf)).toEqual(["2026-06-04"]);
  });
});
