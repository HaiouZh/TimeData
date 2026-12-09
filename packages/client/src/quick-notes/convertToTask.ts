import type { Task } from "@timedata/shared";
import { db } from "../db/index.js";
import { createTaskForProject, removeGoalMember } from "../lib/goals.js";
import { updateQuickNote } from "../lib/quickNotes.js";
import { readTodoDefaultDestination } from "../lib/settings/todoDefaultDestinationSetting.js";
import { addTask, deleteTask } from "../lib/tasks.js";

/** 速记转任务的去处：默认去处（按 todo.defaultDestination.v1）或某个进行中的项目。 */
export type ConvertTarget = { kind: "default" } | { kind: "project"; goalId: string };

export interface QuickNoteConversion {
  noteId: string;
  taskId: string;
  /** 转进项目时为项目 id。 */
  goalId: string | null;
  /** "收件箱" | "今天" | 项目 title。 */
  targetLabel: string;
  /** 转换前的速记原文。 */
  previousText: string;
  /** 追加标记后的速记全文；撤销时只有当前正文仍等于它才回滚。 */
  markedText: string;
}

/** restored = 任务已删、速记回到原文；task-only = 速记已被改动或删除，只删了任务。 */
export type UndoConversionResult = "restored" | "task-only";

/**
 * 外层事务的表集合：createTaskForProject / addTask / updateQuickNote / removeGoalMember / deleteTask
 * 各自开的事务都会复用外层事务，前提是外层表集合是它们的超集——缺一张表 Dexie 会直接抛错。
 */
function conversionTables() {
  return [db.quickNotes, db.goals, db.goalLayoutPins, db.tasks, db.tracks, db.taskRelations, db.syncLog];
}

export function firstLineTitle(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "");
  if (line === undefined) throw new Error("速记内容为空");
  return line.trim();
}

export function appendConvertedMarker(text: string, targetLabel: string): string {
  return `${text}\n\n→ 已转任务（${targetLabel}）`;
}

export async function convertQuickNoteToTask(
  noteId: string,
  target: ConvertTarget,
  options: { now?: Date } = {},
): Promise<QuickNoteConversion> {
  // 事务外读完所有非 Dexie 前置：事务里 await 非 Dexie 的 promise 会让事务提前提交。
  const note = await db.quickNotes.get(noteId);
  if (!note) throw new Error("速记不存在");

  let targetLabel: string;
  let toInbox = true;
  if (target.kind === "default") {
    const dest = await readTodoDefaultDestination();
    toInbox = dest === "inbox";
    targetLabel = toInbox ? "收件箱" : "今天";
  } else {
    const goal = await db.goals.get(target.goalId);
    if (!goal || goal.kind !== "project" || goal.status !== "active") throw new Error("项目不存在或已归档");
    targetLabel = goal.title;
  }

  const title = firstLineTitle(note.text);
  const markedText = appendConvertedMarker(note.text, targetLabel);
  let task: Task | null = null;

  await db.transaction("rw", conversionTables(), async () => {
    task =
      target.kind === "default"
        ? await addTask({ title, toInbox, ...(options.now ? { now: options.now } : {}) })
        : await createTaskForProject(target.goalId, { title, ...(options.now ? { now: options.now } : {}) });
    // 不传 occurredAt：updateQuickNote 缺省保留原业务时间，速记不会跳到时间线末尾。
    await updateQuickNote(noteId, { text: markedText, ...(options.now ? { now: options.now } : {}) });
  });

  if (!task) throw new Error("转任务失败");
  return {
    noteId,
    taskId: (task as Task).id,
    goalId: target.kind === "project" ? target.goalId : null,
    targetLabel,
    previousText: note.text,
    markedText,
  };
}

export async function undoQuickNoteConversion(conv: QuickNoteConversion): Promise<UndoConversionResult> {
  let result: UndoConversionResult = "task-only";
  await db.transaction("rw", conversionTables(), async () => {
    // 先移出项目：只删任务会在 Goal.members 里留下悬空引用（项目区的幽灵成员）。
    if (conv.goalId !== null && (await db.goals.get(conv.goalId))) {
      await removeGoalMember(conv.goalId, { kind: "task", id: conv.taskId });
    }
    await deleteTask(conv.taskId);
    const note = await db.quickNotes.get(conv.noteId);
    // 撤销窗口里用户改过这条速记：回滚会覆盖新编辑，所以只删任务。
    if (note && note.text === conv.markedText) {
      await updateQuickNote(conv.noteId, { text: conv.previousText });
      result = "restored";
    }
  });
  return result;
}
