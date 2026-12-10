import type { Goal, Task } from "@timedata/shared";
import { useLiveQuery } from "dexie-react-hooks";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Checkbox } from "../../components/ui/Checkbox.js";
import { PageHeader } from "../../components/ui/PageHeader.js";
import { db } from "../../db/index.js";
import { addGoal, createTaskForProject, updateGoal } from "../../lib/goals.js";
import { toggleTaskDone } from "../../lib/tasks.js";
import { countFeature } from "../../lib/usage/featureUsage.js";

/**
 * 目标页 `/goals`（workbench-slim 阶段4）：每个项目一张卡，拆步骤、勾步骤、归档。
 * 只用 `Goal(kind="project")` + `members`，不另立数据。原全貌天空挪到 `/overview`、星图藏起来。
 * 每天的推力在待办页顶部「目标下一步」，这页只负责「建目标、拆步骤」。
 */

interface GoalCard {
  goal: Goal;
  pending: Task[];
  doneCount: number;
}

function EnterInput({
  placeholder,
  ariaLabel,
  onSubmit,
}: {
  placeholder: string;
  ariaLabel: string;
  onSubmit: (text: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  async function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    try {
      await onSubmit(text);
    } catch {
      setDraft((current) => (current === "" ? text : current));
    }
  }
  return (
    <input
      aria-label={ariaLabel}
      value={draft}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => void onKeyDown(event)}
      className="min-w-0 w-full rounded-ctl bg-surface-hover px-2 py-1.5 text-ink outline-none placeholder:text-ink-3"
    />
  );
}

async function loadCards(): Promise<{ active: GoalCard[]; archived: Goal[] }> {
  // 裸行读：老行可能缺 status / members 默认值（同项目区的读法，见 project-zone.md §2）。
  const goals = ((await db.goals.toArray()) as Goal[]).filter((g) => g.kind === "project");
  goals.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
  const taskIds = goals.flatMap((g) => (g.members ?? []).filter((m) => m.kind === "task").map((m) => m.id));
  const rows = await db.tasks.bulkGet(taskIds);
  const byId = new Map<string, Task>();
  for (const row of rows) if (row) byId.set(row.id, row);
  const active: GoalCard[] = [];
  const archived: Goal[] = [];
  for (const goal of goals) {
    if ((goal.status ?? "active") === "archived") {
      archived.push(goal);
      continue;
    }
    const members = (goal.members ?? []).flatMap((m) => {
      const task = m.kind === "task" ? byId.get(m.id) : undefined;
      return task ? [task] : [];
    });
    active.push({
      goal,
      pending: members.filter((t) => !t.done),
      doneCount: members.filter((t) => t.done).length,
    });
  }
  return { active, archived };
}

export default function GoalBoardPage() {
  const data = useLiveQuery(loadCards, [], null);
  const [params] = useSearchParams();
  const focusId = params.get("goal");
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  // 每个深链只滚一次：data 随每次勾选 / 拆步刷新，跟着它滚会让用户在别的卡上操作时被拽回去。
  const scrolledForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId || !data || scrolledForRef.current === focusId) return;
    const card = cardRefs.current.get(focusId);
    if (!card) return;
    scrolledForRef.current = focusId;
    card.scrollIntoView?.({ block: "center" });
  }, [focusId, data]);

  async function guard(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
      setError(null);
    } catch (err) {
      setError((err as Error).message);
      throw err;
    }
  }

  return (
    <div className="min-h-full bg-page text-ink">
      <PageHeader title="目标" />
      <div className="mx-auto w-full max-w-2xl space-y-3 px-4 pb-8">
        <EnterInput
          placeholder="新目标…"
          ariaLabel="新目标"
          onSubmit={(title) =>
            guard(async () => {
              await addGoal({ title, kind: "project" });
              countFeature("goals.create");
            })
          }
        />
        {error && <p className="td-text-caption text-danger">{error}</p>}
        {data && data.active.length === 0 && (
          <p className="rounded-card bg-surface px-3 py-6 text-center td-text-label text-ink-3">
            还没有目标。写一个长期想做成的事，再拆出第一步。
          </p>
        )}
        {data?.active.map(({ goal, pending, doneCount }) => (
          <section
            key={goal.id}
            aria-label={`目标 ${goal.title}`}
            ref={(el) => {
              if (el) cardRefs.current.set(goal.id, el);
              else cardRefs.current.delete(goal.id);
            }}
            className={`space-y-1 rounded-card bg-surface p-3 ${focusId === goal.id ? "ring-1 ring-accent" : ""}`}
          >
            <div className="flex items-center gap-2">
              <h2 className="min-w-0 flex-1 truncate td-text-label font-medium text-ink">{goal.title}</h2>
              {doneCount > 0 && <span className="td-text-caption text-ink-3">已完成 {doneCount}</span>}
              <button
                type="button"
                onClick={() => void guard(() => updateGoal(goal.id, { status: "archived" })).catch(() => {})}
                className="rounded-ctl px-2 py-1 td-text-caption text-ink-3 hover:bg-surface-hover hover:text-ink"
              >
                归档
              </button>
            </div>
            {pending.length === 0 && <p className="td-text-caption text-ink-3">还没拆下一步</p>}
            <ul>
              {pending.map((task) => (
                <li key={task.id}>
                  <Checkbox
                    dense
                    checked={false}
                    label={task.title}
                    onChange={() => void guard(() => toggleTaskDone(task.id)).catch(() => {})}
                  />
                </li>
              ))}
            </ul>
            <EnterInput
              placeholder="拆一步…"
              ariaLabel={`给目标 ${goal.title} 拆一步`}
              onSubmit={(title) =>
                guard(async () => {
                  await createTaskForProject(goal.id, { title });
                  countFeature("goals.addStep");
                })
              }
            />
          </section>
        ))}
        {data && data.archived.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="rounded-ctl px-2 py-1 td-text-caption text-ink-3 hover:bg-surface-hover"
            >
              {showArchived ? "收起" : "已归档"} {data.archived.length}
            </button>
            {showArchived && (
              <ul className="mt-1 space-y-0.5">
                {data.archived.map((goal) => (
                  <li key={goal.id} className="flex items-center gap-2 px-2 py-1">
                    <span className="min-w-0 flex-1 truncate td-text-label text-ink-3">{goal.title}</span>
                    <button
                      type="button"
                      onClick={() => void guard(() => updateGoal(goal.id, { status: "active" })).catch(() => {})}
                      className="rounded-ctl px-2 py-1 td-text-caption text-accent-ink hover:bg-surface-hover"
                    >
                      恢复
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
