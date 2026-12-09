import { localDateString, nextDueDate, normalizeScheduledDate, occurrenceId, type Task } from "@timedata/shared";

/** 「跳到本次」的计划：要标跳过的应发生日（含当前 pending 那发），以及跳完后留下的本次。 */
export interface JumpPlan {
  skipDates: string[];
  targetDate: string;
}

const MAX_SKIPS = 2000;

/**
 * 从当前 pending 那发起模拟「跳过它 → 下一发」，直到下一发 > 今天或规则终结。
 * 本次 = 最近一次 ≤ 今天的应发生日（周规则可能是几天前）。无 pending、或当前就是本次 → null。
 * 纯函数：只读传入的发次，模拟用的跳过行不落库。
 */
export function planJumpToCurrent(rule: Task, occurrences: Task[], now: Date): JumpPlan | null {
  if (rule.recurrence == null) return null;
  const active = occurrences.find((o) => o.ruleId === rule.id && !o.done && !o.skipped && o.scheduledAt != null);
  if (!active?.scheduledAt) return null;
  const today = localDateString(now);
  const processed = occurrences.filter((o) => o.ruleId === rule.id && (o.done || o.skipped));
  const skipDates: string[] = [];
  let current = active.scheduledAt.slice(0, 10);
  while (current < today && skipDates.length < MAX_SKIPS) {
    const simulated: Task = {
      ...active,
      id: occurrenceId(rule.id, current),
      scheduledAt: normalizeScheduledDate(current),
      skipped: true,
    };
    const next = nextDueDate(rule, [...processed, simulated], now);
    if (next == null || next > today) break;
    skipDates.push(current);
    processed.push(simulated);
    current = next;
  }
  return skipDates.length > 0 ? { skipDates, targetDate: current } : null;
}
