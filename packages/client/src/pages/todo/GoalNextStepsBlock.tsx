import type { Task } from "@timedata/shared";
import type { GoalNextStep } from "../../lib/tasks/goalNextSteps.js";

interface Props {
  steps: readonly GoalNextStep[];
  onOpenTask: (task: Task) => void;
  onOpenGoal: (goalId: string) => void;
}

/**
 * 待办页顶部「目标下一步」（workbench-slim 阶段4）：每个进行中项目露出排第一的那一步，
 * 推力放在每天都会打开的这一页。没有进行中项目时整块不渲染。
 */
export function GoalNextStepsBlock({ steps, onOpenTask, onOpenGoal }: Props) {
  if (steps.length === 0) return null;
  return (
    <section aria-label="目标下一步" className="rounded-card p-1.5">
      <h2 className="px-1.5 pb-1 td-text-label font-medium text-ink">目标下一步</h2>
      <ul className="space-y-0.5">
        {steps.map((step) => (
          <li
            key={step.goalId}
            className="flex min-w-0 items-center gap-2 rounded-ctl px-1.5 py-1 hover:bg-surface-hover"
          >
            <button
              type="button"
              onClick={() => onOpenGoal(step.goalId)}
              className="max-w-[40%] shrink-0 truncate td-text-caption text-ink-3 hover:text-ink"
            >
              {step.goalTitle}
            </button>
            {step.next ? (
              <button
                type="button"
                onClick={() => step.next && onOpenTask(step.next)}
                className="min-w-0 flex-1 truncate text-left td-text-label text-ink"
              >
                {step.next.title}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenGoal(step.goalId)}
                className="min-w-0 flex-1 truncate text-left td-text-label text-ink-3"
              >
                还没拆下一步
              </button>
            )}
            {step.stale && <span className="shrink-0 td-text-caption text-warn">一周没动</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
