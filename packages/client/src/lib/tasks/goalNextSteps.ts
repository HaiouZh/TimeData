import type { Goal, Task } from "@timedata/shared";
import type { TodoProjectGroup } from "./goalMembership.js";

/** 「一周没动」的窗口（天）。 */
export const GOAL_STALE_DAYS = 7;

export interface GoalNextStep {
  goalId: string;
  goalTitle: string;
  /** 排第一的未完成步骤（`group.tasks` 已按项目区规则排好序：手头优先、被挡住的沉底）；没有 → null。 */
  next: Task | null;
  /** 有未完成步骤，但近 7 天既没完成过成员、未完成成员也都没改过。零步骤的新目标不算。 */
  stale: boolean;
}

/**
 * 待办页顶部「目标下一步」的投影（workbench-slim 阶段4）。输入用全量 `buckets.projects`，不随筛选裁剪。
 *
 * `goals` 补上项目区没有的那些：项目区只给「至少有一个可解析成员」的项目建组（project-zone 契约），
 * 刚建、还没拆步骤的目标不在里面——而它恰恰最需要被提醒「还没拆下一步」。排在有步骤的后面，按建立先后。
 * 传裸行即可（老行可能缺 status / members），这里只认 kind=project 且 status 为 active（缺省视作 active）。
 */
export function goalNextSteps(
  projects: readonly TodoProjectGroup[],
  goals: readonly Pick<Goal, "id" | "title" | "kind" | "status" | "createdAt">[],
  now: Date,
): GoalNextStep[] {
  const cutoff = now.getTime() - GOAL_STALE_DAYS * 86_400_000;
  const grouped = new Set(projects.map((group) => group.goalId));
  const empty = goals
    .filter((g) => g.kind === "project" && (g.status ?? "active") === "active" && !grouped.has(g.id))
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))
    .map((g): GoalNextStep => ({ goalId: g.id, goalTitle: g.title, next: null, stale: false }));
  const withSteps = projects.map((group) => {
    const next = group.tasks[0] ?? null;
    const touchedRecently = group.tasks.some((t) => Date.parse(t.updatedAt) >= cutoff);
    return {
      goalId: group.goalId,
      goalTitle: group.goalTitle,
      next,
      stale: group.tasks.length > 0 && group.recentDoneCount === 0 && !touchedRecently,
    };
  });
  return [...withSteps, ...empty];
}
