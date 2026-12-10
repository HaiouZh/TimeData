import type { Goal, Task } from "@timedata/shared";
import { describe, expect, it } from "vitest";
import type { TodoProjectGroup } from "./goalMembership.js";
import { goalNextSteps } from "./goalNextSteps.js";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

function task(id: string, updatedDaysAgo: number): Task {
  return { id, title: id, updatedAt: daysAgo(updatedDaysAgo) } as Task;
}

function group(patch: Partial<TodoProjectGroup> & { goalId: string }): TodoProjectGroup {
  return {
    goalTitle: `目标 ${patch.goalId}`,
    tasks: [],
    doneCount: 0,
    recentDoneCount: 0,
    memberCount: 0,
    pendingChildByMember: new Map(),
    blockedByMember: new Map(),
    ...patch,
  };
}

function goal(id: string, patch: Partial<Goal> = {}): Goal {
  return {
    id,
    title: id,
    kind: "project",
    status: "active",
    members: [],
    prerequisites: [],
    createdAt: daysAgo(1),
    updatedAt: daysAgo(1),
    ...patch,
  } as Goal;
}

describe("goalNextSteps", () => {
  it("项目区没有的空项目也列出来（还没拆下一步），归档的、主题的不列，已在项目区的不重复", () => {
    const steps = goalNextSteps(
      [group({ goalId: "有步骤", tasks: [task("a", 1)] })],
      [goal("有步骤"), goal("空项目"), goal("已归档", { status: "archived" }), goal("主题", { kind: "theme" })],
      NOW,
    );
    expect(steps.map((s) => [s.goalId, s.next?.id ?? null])).toEqual([
      ["有步骤", "a"],
      ["空项目", null],
    ]);
  });

  it("下一步取排好序的第一个未完成步骤", () => {
    const [step] = goalNextSteps([group({ goalId: "g", tasks: [task("先做", 1), task("后做", 1)] })], [], NOW);
    expect(step?.next?.id).toBe("先做");
  });

  it("没有未完成步骤 → next 为 null，不标一周没动（零步骤的新目标）", () => {
    expect(goalNextSteps([group({ goalId: "g" })], [], NOW)[0]).toMatchObject({ next: null, stale: false });
  });

  it("近 7 天没完成、步骤也都没改过 → 一周没动", () => {
    expect(goalNextSteps([group({ goalId: "g", tasks: [task("a", 8), task("b", 30)] })], [], NOW)[0]?.stale).toBe(true);
  });

  it("刚拆好步骤（7 天内改过）不算没动，哪怕还没完成过", () => {
    expect(goalNextSteps([group({ goalId: "g", tasks: [task("a", 30), task("b", 2)] })], [], NOW)[0]?.stale).toBe(
      false,
    );
  });

  it("近 7 天完成过成员 → 不算没动", () => {
    expect(goalNextSteps([group({ goalId: "g", tasks: [task("a", 30)], recentDoneCount: 1 })], [], NOW)[0]?.stale).toBe(
      false,
    );
  });
});
