import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProjectWithMembers } from "../lib/goals.js";
import { addQuickNote, updateQuickNote } from "../lib/quickNotes.js";
import { setTodoDefaultDestination } from "../lib/settings/todoDefaultDestinationSetting.js";
import { addTask } from "../lib/tasks.js";
import { db, resetDb } from "../test/dbReset.js";
import { convertQuickNoteToTask, undoQuickNoteConversion } from "./convertToTask.js";

const ORIGINAL = "整理动效文章\nhttps://example.com/a";

beforeEach(async () => {
  await resetDb();
  await setTodoDefaultDestination("inbox");
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function seedNote(text = ORIGINAL) {
  return addQuickNote(text, { occurredAt: "2026-12-01T08:00:00.000Z", now: new Date("2026-12-01T08:00:00.000Z") });
}

async function seedProject(title = "2021以前账单整理") {
  const seed = await addTask({ title: "已有成员" });
  return createProjectWithMembers({ title, taskIds: [seed.id] });
}

describe("convertQuickNoteToTask", () => {
  it("转换后速记 occurredAt 不变、末尾追加标记", async () => {
    const note = await seedNote();
    const conv = await convertQuickNoteToTask(note.id, { kind: "default" });

    const after = await db.quickNotes.get(note.id);
    const task = await db.tasks.get(conv.taskId);
    expect(after?.occurredAt).toBe("2026-12-01T08:00:00.000Z");
    expect(after?.text).toBe(`${ORIGINAL}\n\n→ 已转任务（收件箱）`);
    expect(task?.title).toBe("整理动效文章");
    expect(conv.targetLabel).toBe("收件箱");
  });

  it("首行为空时标题取第一个非空行", async () => {
    const note = await seedNote();
    await db.quickNotes.put({ ...note, text: "   \nhttps://example.com/a" });

    const conv = await convertQuickNoteToTask(note.id, { kind: "default" });
    expect((await db.tasks.get(conv.taskId))?.title).toBe("https://example.com/a");
  });

  it("默认去处为 today 时标记写今天", async () => {
    await setTodoDefaultDestination("today");
    const note = await seedNote();

    const conv = await convertQuickNoteToTask(note.id, { kind: "default" });
    expect(conv.targetLabel).toBe("今天");
    expect((await db.quickNotes.get(note.id))?.text.endsWith("→ 已转任务（今天）")).toBe(true);
  });

  it("转进项目：任务是项目成员、标记写项目名", async () => {
    const goal = await seedProject();
    const note = await seedNote();

    const conv = await convertQuickNoteToTask(note.id, { kind: "project", goalId: goal.id });
    const after = await db.goals.get(goal.id);
    expect(conv.goalId).toBe(goal.id);
    expect(after?.members).toContainEqual({ kind: "task", id: conv.taskId });
    expect((await db.quickNotes.get(note.id))?.text.endsWith("→ 已转任务（2021以前账单整理）")).toBe(true);
  });

  it("标记写入失败时任务也不落（原子）", async () => {
    const note = await seedNote();
    const before = await db.tasks.count();
    vi.spyOn(db.quickNotes, "put").mockRejectedValueOnce(new Error("boom"));

    await expect(convertQuickNoteToTask(note.id, { kind: "default" })).rejects.toThrow();
    expect(await db.tasks.count()).toBe(before);
    expect((await db.quickNotes.get(note.id))?.text).toBe(ORIGINAL);
  });
});

describe("undoQuickNoteConversion", () => {
  it("undo 恢复原文并删除任务", async () => {
    const note = await seedNote();
    const conv = await convertQuickNoteToTask(note.id, { kind: "default" });

    expect(await undoQuickNoteConversion(conv)).toBe("restored");
    expect(await db.tasks.get(conv.taskId)).toBeUndefined();
    expect((await db.quickNotes.get(note.id))?.text).toBe(conv.previousText);
  });

  it("转进项目再撤销后项目成员里没有该任务", async () => {
    const goal = await seedProject();
    const note = await seedNote();
    const conv = await convertQuickNoteToTask(note.id, { kind: "project", goalId: goal.id });

    await undoQuickNoteConversion(conv);
    const after = await db.goals.get(goal.id);
    expect(after?.members.some((member) => member.id === conv.taskId)).toBe(false);
    expect(await db.tasks.get(conv.taskId)).toBeUndefined();
  });

  it("undo 时速记已被改过则只删任务不回滚正文", async () => {
    const note = await seedNote();
    const conv = await convertQuickNoteToTask(note.id, { kind: "default" });
    await updateQuickNote(note.id, { text: "我改过了" });

    expect(await undoQuickNoteConversion(conv)).toBe("task-only");
    expect((await db.quickNotes.get(note.id))?.text).toBe("我改过了");
    expect(await db.tasks.get(conv.taskId)).toBeUndefined();
  });
});
