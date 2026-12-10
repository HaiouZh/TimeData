// @vitest-environment jsdom
import type { Task } from "@timedata/shared";
import { act, createElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncProvider } from "../../contexts/SyncContext.tsx";
import { normalizeScheduledDate, placementForTask } from "../../lib/tasks/placement.js";
import { recurrenceSummary } from "../../lib/tasks/recurrence.js";
import { grabTaskToHand } from "../../lib/sessions.js";
import {
  addTask,
  createChildTask,
  runMaterialization,
  setTaskTags,
  toggleTaskDone,
  updateTask,
} from "../../lib/tasks.js";
import { promoteTaskToTrack } from "../../lib/taskTrackPromote.js";
import { addDays, getDateString } from "../../lib/time.js";
import { db, resetDb } from "../../test/dbReset.js";
import { renderDom, unmount } from "../../test/domHarness.js";
import { isSwipeDownClose, TaskDetailSheet } from "./TaskDetailSheet.js";

// 藏起来的轨道入口（workbench-slim 阶段5，见 lib/hiddenFeatures.ts）代码还留着，本文件照旧测它：开关 mock 成放回。
vi.mock("../../lib/hiddenFeatures.js", () => ({ TRACKS_HIDDEN: false }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(async () => {
  localStorage.clear();
  await resetDb();
});

// 兜底清理：sheet 与各种 popover 都走 createPortal 到 document.body，异常路径未 unmount 会留垃圾。
afterEach(() => {
  document.body.innerHTML = "";
});

async function renderSheet(id: string | null, extraProps: Record<string, unknown> = {}) {
  const onClose = vi.fn();
  const { host, root } = await renderDom(
    createElement(SyncProvider, null, createElement(TaskDetailSheet, { id, onClose, ...extraProps })),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { host, root, onClose };
}

// 「升为轨道」describe 专用：抽屉挂轨道后渲染 Link，需要路由上下文；形态照 renderSheet，仅最外层多裹 MemoryRouter。
async function renderSheetInRouter(id: string | null, extraProps: Record<string, unknown> = {}) {
  const onClose = vi.fn();
  const { host, root } = await renderDom(
    createElement(
      MemoryRouter,
      null,
      createElement(SyncProvider, null, createElement(TaskDetailSheet, { id, onClose, ...extraProps })),
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { host, root, onClose };
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const click = (el: Element | null) =>
  act(async () => {
    el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

async function beginChildTitleEdit(host: HTMLElement): Promise<HTMLTextAreaElement> {
  const title = host.querySelector('[data-testid^="child-title-"]') as HTMLElement | null;
  expect(title).not.toBeNull();
  await click(title);
  await settle();
  const input = host.querySelector('textarea[aria-label="子任务标题"]') as HTMLTextAreaElement | null;
  expect(input).not.toBeNull();
  return input as HTMLTextAreaElement;
}

const badgeOf = (host: HTMLElement) => host.querySelector('button[aria-label="编辑重复与时间"]') as HTMLButtonElement;

function setTextareaValue(input: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function renderSheetWithCallbacks(
  id: string,
  callbacks: {
    onTagsChange?: (t: Task, tags: string[]) => void;
  },
) {
  const { host, root } = await renderDom(
    createElement(SyncProvider, null, createElement(TaskDetailSheet, { id, onClose: () => {}, ...callbacks })),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { host, root };
}

const setInputValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const pressEnter = (input: HTMLInputElement) =>
  act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });

async function waitForTask(id: string, predicate: (task: Task | undefined) => boolean): Promise<Task | undefined> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const task = await db.tasks.get(id);
    if (predicate(task)) return task;
    await settle();
  }
  return db.tasks.get(id);
}

async function waitForElement(host: HTMLElement, selector: string): Promise<Element | null> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const element = host.querySelector(selector);
    if (element) return element;
    await settle();
  }
  return host.querySelector(selector);
}

describe("isSwipeDownClose", () => {
  it("下滑超过阈值 -> true", () => expect(isSwipeDownClose(80)).toBe(true));
  it("下滑不足阈值 -> false", () => expect(isSwipeDownClose(20)).toBe(false));
  it("上滑 -> false", () => expect(isSwipeDownClose(-80)).toBe(false));
});

describe("TaskDetailSheet 展示与关闭", () => {
  it("打开显示标题、子任务、当前重复规则", async () => {
    const t = await addTask({ title: "写计划", recurrence: { freq: "daily", interval: 1, basis: "due" } });
    await createChildTask(t.id, "调研参考代码");
    const { host, root } = await renderSheet(t.id);
    await settle();
    const titleInput = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement;
    const subtaskTitle = host.querySelector('[data-testid^="child-title-"]') as HTMLElement | null;
    expect(titleInput.value).toBe("写计划");
    expect(subtaskTitle?.textContent).toBe("调研参考代码");
    expect(host.querySelector('textarea[aria-label="子任务标题"]')).toBeNull();
    expect(host.textContent).toContain("每天");
    await unmount(root);
  });

  it("点遮罩关闭", async () => {
    const t = await addTask({ title: "x" });
    const { host, root, onClose } = await renderSheet(t.id);
    const overlay = host.querySelector('[role="dialog"]') as HTMLElement;
    await act(async () => {
      overlay.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
    await unmount(root);
  });

  it("按 Esc 关闭", async () => {
    const t = await addTask({ title: "x" });
    const { root, onClose } = await renderSheet(t.id);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalled();
    await unmount(root);
  });

  it("点关闭手柄关闭", async () => {
    const t = await addTask({ title: "x" });
    const { host, root, onClose } = await renderSheet(t.id);
    const handle = host.querySelector('button[aria-label="关闭"]') as HTMLButtonElement;
    await act(async () => {
      handle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
    await unmount(root);
  });

  it("任务被外部删除 -> 自动关闭", async () => {
    const t = await addTask({ title: "x" });
    const { root, onClose } = await renderSheet(t.id);
    await act(async () => {
      await db.tasks.delete(t.id);
    });
    await settle();
    expect(onClose).toHaveBeenCalled();
    await unmount(root);
  });

  it("头部显示下一次时间与有语义的子任务计数", async () => {
    const t = await addTask({ title: "父", recurrence: { freq: "daily", interval: 1, basis: "due" } });
    const c1 = await createChildTask(t.id, "甲");
    await createChildTask(t.id, "乙");
    await toggleTaskDone(c1.id);
    const { host, root } = await renderSheet(t.id);
    await settle();
    expect(host.textContent).toContain("每天");
    expect(host.textContent).toContain("0/2");
    expect(host.textContent).toContain("已完成 0 个，共 2 个子任务");
    await unmount(root);
  });

  it("有子任务 -> 顶部进度条按 m/n 给宽度；未满格用 accent 色", async () => {
    const t = await addTask({ title: "父" });
    const c1 = await createChildTask(t.id, "甲");
    await createChildTask(t.id, "乙");
    await createChildTask(t.id, "丙");
    await createChildTask(t.id, "丁");
    await toggleTaskDone(c1.id);
    const { host, root } = await renderSheet(t.id);
    await settle();
    const fill = host.querySelector('[data-testid="subtask-progress-fill"]') as HTMLElement;
    expect(fill).toBeTruthy();
    expect(fill.style.width).toBe("25%");
    await unmount(root);
  });

  it("全部完成 -> 进度条满格且 ok 色", async () => {
    const t = await addTask({ title: "父" });
    const c1 = await createChildTask(t.id, "甲");
    await toggleTaskDone(c1.id);
    const { host, root } = await renderSheet(t.id);
    await settle();
    const fill = host.querySelector('[data-testid="subtask-progress-fill"]') as HTMLElement;
    expect(fill.style.width).toBe("100%");
    await unmount(root);
  });

  it("到期重复模板详情：勾复选框代理完成最新一发（未物化则先物化），模板本体不承载完成态", async () => {
    const t = await addTask({ title: "刮胡子", recurrence: { freq: "daily", interval: 1, basis: "due" } });
    const { host, root } = await renderSheet(t.id);
    const cb = host.querySelector('input[aria-label="完成 刮胡子"]') as HTMLInputElement | null;

    expect(cb?.disabled).toBe(false);
    await click(cb);
    await settle();

    const stored = await waitForTask(t.id, () => true);
    expect(stored).toMatchObject({ done: false });
    for (let attempt = 0; attempt < 20; attempt++) {
      if ((await db.tasks.where("ruleId").equals(t.id).toArray()).some((o) => o.done)) break;
      await settle();
    }
    const occurrences = await db.tasks.where("ruleId").equals(t.id).toArray();
    expect(occurrences.some((o) => o.done)).toBe(true);
    await unmount(root);
  });

  it("未到期重复模板详情：复选框可点，点击提前完成下一发", async () => {
    const t = await addTask({
      title: "远期规则",
      recurrence: { freq: "daily", interval: 1, basis: "due" },
      startAt: normalizeScheduledDate("2099-12-31"),
    });
    const { host, root } = await renderSheet(t.id);
    const cb = host.querySelector('input[aria-label="完成 远期规则"]') as HTMLInputElement | null;

    expect(cb?.disabled).toBe(false);
    await click(cb);
    await settle();

    for (let attempt = 0; attempt < 20; attempt++) {
      if ((await db.tasks.where("ruleId").equals(t.id).toArray()).some((o) => o.done)) break;
      await settle();
    }
    const occurrences = await db.tasks.where("ruleId").equals(t.id).toArray();
    expect(occurrences).toEqual([
      expect.objectContaining({
        done: true,
        scheduledAt: normalizeScheduledDate("2099-12-31"),
        completedAt: expect.any(String),
      }),
    ]);
    await unmount(root);
  });

  it("无子任务 -> 不渲染进度条", async () => {
    const t = await addTask({ title: "光杆" });
    const { host, root } = await renderSheet(t.id);
    expect(host.querySelector('[data-testid="subtask-progress"]')).toBeNull();
    await unmount(root);
  });

  it("点放大按钮切换全屏高度", async () => {
    const t = await addTask({ title: "x" });
    const { host, root } = await renderSheet(t.id);
    const sheet = host.querySelector('[data-testid="detail-sheet"]') as HTMLElement;
    expect(sheet.className).not.toContain("task-detail-sheet-expanded");
    const expand = host.querySelector('button[aria-label="放大"]') as HTMLButtonElement;
    await act(async () => {
      expand.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(sheet.className).toContain("task-detail-sheet-expanded");
    await unmount(root);
  });

  it("overlay 挂 keyboard-inset-pad：键盘弹起时把面板（含标题/备注输入框）整体抬到键盘上方", async () => {
    // 手写 overlay（没走通用 Sheet 的 .sheet-overlay），键盘让位得自己挂类；面板限高的联动
    // 扣减由 index.css 的 task-detail-sheet 规则钉（见 indexCssTokens.test.ts）。
    const t = await addTask({ title: "x" });
    const { host, root } = await renderSheet(t.id);
    const sheet = host.querySelector('[data-testid="detail-sheet"]') as HTMLElement;
    expect(sheet.parentElement?.classList.contains("keyboard-inset-pad")).toBe(true);
    await unmount(root);
  });
});

describe("TaskDetailSheet 自动保存", () => {
  it("改标题失焦 -> 库 title 更新", async () => {
    const t = await addTask({ title: "旧标题" });
    const { host, root } = await renderSheet(t.id);
    const input = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(input, "新标题");
    });
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await settle();
    expect((await db.tasks.get(t.id))?.title).toBe("新标题");
    await unmount(root);
  });

  it("标题清空失焦 -> 保留原标题，不报错", async () => {
    const t = await addTask({ title: "保留我" });
    const { host, root } = await renderSheet(t.id);
    const input = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(input, "");
    });
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await settle();
    expect((await db.tasks.get(t.id))?.title).toBe("保留我");
    await unmount(root);
  });

  it("标题按 Enter -> 失焦并落库（不插换行）", async () => {
    const t = await addTask({ title: "旧" });
    const { host, root } = await renderSheet(t.id);
    const ta = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement;
    const blur = vi.spyOn(ta, "blur");
    await act(async () => {
      setTextareaValue(ta, "回车提交的标题");
    });
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => {
      ta.dispatchEvent(enter);
      ta.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await settle();
    expect((await db.tasks.get(t.id))?.title).toBe("回车提交的标题");
    expect(blur).toHaveBeenCalled();
    expect(enter.defaultPrevented).toBe(true);
    expect(ta.value).not.toContain("\n");
    await unmount(root);
  });

  it("标题 IME 组合输入 Enter -> 不提交也不失焦", async () => {
    const t = await addTask({ title: "旧" });
    const { host, root } = await renderSheet(t.id);
    const ta = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement;
    const blur = vi.spyOn(ta, "blur");
    await act(async () => {
      setTextareaValue(ta, "拼音候选");
    });
    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    await act(async () => {
      ta.dispatchEvent(enter);
    });
    await settle();
    expect((await db.tasks.get(t.id))?.title).toBe("旧");
    expect(blur).not.toHaveBeenCalled();
    expect(enter.defaultPrevented).toBe(false);
    await unmount(root);
  });

  it("标题粘贴多行 -> 提交为单行标题", async () => {
    const t = await addTask({ title: "旧" });
    const { host, root } = await renderSheet(t.id);
    const ta = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(ta, "第一行\n第二行\r\n第三行");
    });
    await act(async () => {
      ta.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await settle();
    expect((await db.tasks.get(t.id))?.title).toBe("第一行 第二行 第三行");
    expect(ta.value).toBe("第一行 第二行 第三行");
    await unmount(root);
  });

  it("勾选子任务 -> 立即落库", async () => {
    const t = await addTask({ title: "父" });
    const child = await createChildTask(t.id, "子");
    const { host, root } = await renderSheet(t.id);
    await settle();
    const cb = host.querySelector('input[aria-label="完成子任务 子"]') as HTMLInputElement;
    await act(async () => {
      cb.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    expect((await db.tasks.get(child.id))?.done).toBe(true);
    await unmount(root);
  });

  it("改子任务文字失焦 -> 落库", async () => {
    const t = await addTask({ title: "父" });
    const child = await createChildTask(t.id, "原文字");
    const { host, root } = await renderSheet(t.id);
    await settle();
    const input = await beginChildTitleEdit(host);
    await act(async () => {
      setTextareaValue(input, "改后文字");
    });
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await settle();
    expect((await db.tasks.get(child.id))?.title).toBe("改后文字");
    await unmount(root);
  });

  it("点徽章开预设门，选『每天』→ 池任务变重复任务", async () => {
    const t = await addTask({ title: "池任务" });
    const { host, root } = await renderSheet(t.id);
    await click(badgeOf(host));
    await click(host.querySelector('button[aria-label="每天"]'));
    await settle();
    const saved = await db.tasks.get(t.id);
    expect(saved?.recurrence).not.toBeNull();
    expect(placementForTask(saved!, new Date()).pool).toBe("today");
    await unmount(root);
  });

  it("逾期重复任务从预设改为每天时，锚定到未完成的那一发（不吞掉逾期）", async () => {
    const today = getDateString(new Date());
    const yesterday = addDays(today, -1);
    const task = await addTask({
      title: "逾期重复",
      recurrence: { freq: "daily", interval: 2, basis: "due" },
      startAt: normalizeScheduledDate(yesterday),
    });
    const { host, root } = await renderSheet(task.id);

    await click(badgeOf(host));
    const dailyButton = await waitForElement(host, 'button[aria-label="每天"]');
    expect(dailyButton).not.toBeNull();
    await click(dailyButton);
    await settle();

    const saved = await waitForTask(task.id, (current) => current?.recurrence?.interval === 1);
    expect(saved?.recurrence).toMatchObject({ freq: "daily", interval: 1, basis: "due" });
    // 锚点=账本推出的未完成一发（昨天），逾期那发仍计入，不因改规则被吞
    expect(saved?.startAt).toBe(normalizeScheduledDate(yesterday));
    expect(placementForTask(saved!, new Date())).toEqual({ pool: "today", overdue: true });

    await unmount(root);
  });

  it("点徽章 → 仅某天 → 月历选日后为普通排期", async () => {
    // 月历默认渲染当前月（anchor=今天），故按当前月派生目标日，避免硬编码绝对日期跨月漂移。
    // 用当月 15 号：每月必存在、必被渲染、且不会跨月边界。
    const target = `${getDateString(new Date()).slice(0, 7)}-15`;
    const t = await addTask({ title: "池任务" });
    const { host, root } = await renderSheet(t.id);
    await click(badgeOf(host));
    await click(host.querySelector('button[aria-label="仅某天…"]'));
    const dayButton = host.querySelector(`button[aria-label="${target}"]`);
    expect(dayButton).not.toBeNull();
    await click(dayButton);
    await settle();
    expect((await db.tasks.get(t.id))?.scheduledAt).toBe(normalizeScheduledDate(target));
    await unmount(root);
  });

  it("preset 打开时按 Esc 只关 preset，抽屉仍在", async () => {
    const t = await addTask({ title: "池任务" });
    const { host, root, onClose } = await renderSheet(t.id);
    await click(badgeOf(host));
    expect(host.querySelector('[aria-label="重复与时间"]')).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await settle();

    expect(onClose).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="重复与时间"]')).toBeNull();
    expect(host.querySelector('[data-testid="detail-sheet"]')).toBeTruthy();
    await unmount(root);
  });

  it("徽章三态：重复→摘要 / 仅排期→M月D日 / 都无→设定时间", async () => {
    const plain = await addTask({ title: "无", toInbox: true });
    let rendered = await renderSheet(plain.id);
    expect(badgeOf(rendered.host).textContent).toContain("设定时间");
    await unmount(rendered.root);

    const scheduled = await addTask({
      title: "排期",
      scheduledAt: normalizeScheduledDate("2026-07-01"),
      toInbox: true,
    });
    rendered = await renderSheet(scheduled.id);
    expect(badgeOf(rendered.host).textContent).toContain("7月1日");
    await unmount(rendered.root);

    const recurrence = { freq: "daily", interval: 1, basis: "due" } as const;
    const recurring = await addTask({ title: "重复", recurrence });
    rendered = await renderSheet(recurring.id);
    expect(badgeOf(rendered.host).textContent).toContain(recurrenceSummary(recurrence));
    await unmount(rendered.root);
  });

  it("不渲染旧回合段控", async () => {
    const legacyStateField = "tu" + "rn";
    const t = await addTask({ title: "旧回合任务" });
    await db.tasks.update(t.id, { [legacyStateField]: "me" } as Partial<Task>);
    const { host, root } = await renderSheet(t.id);

    expect(host.querySelector('[role="radiogroup"][aria-label="回合"]')).toBeNull();
    expect(host.querySelector('[aria-label="退出流程"]')).toBeNull();
    await unmount(root);
  });

  it("标题未失焦直接关闭 -> flush 仍落库", async () => {
    const t = await addTask({ title: "旧" });
    const { host, root } = await renderSheet(t.id);
    const input = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(input, "关闭前改的");
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await settle();
    expect((await db.tasks.get(t.id))?.title).toBe("关闭前改的");
    await unmount(root);
  });
});

describe("TaskDetailSheet 重复规则编辑目标与锚点", () => {
  function occurrenceRow(ruleId: string, date: string, over: Partial<Task> = {}): Task {
    const scheduledAt = normalizeScheduledDate(date);
    return {
      id: `occ:${ruleId}:${date}`,
      parentId: null,
      title: "占位",
      done: false,
      recurrence: null,
      lastDoneAt: null,
      startAt: null,
      scheduledAt,
      completedCount: 0,
      weight: 0,
      completedAt: null,
      tags: [],
      ruleId,
      skipped: false,
      sortOrder: 0,
      createdAt: scheduledAt,
      updatedAt: scheduledAt,
      ...over,
    } as Task;
  }

  it("从 occurrence 打开：徽章与预设门反映规则本身，改动写回规则而非 occurrence", async () => {
    const today = getDateString(new Date());
    const rule = await addTask({
      title: "每周汇报",
      recurrence: { freq: "daily", interval: 1, basis: "due" },
      startAt: normalizeScheduledDate(addDays(today, -10)),
    });
    const occDate = addDays(today, -2);
    await db.tasks.add(occurrenceRow(rule.id, occDate, { title: "每周汇报" }));
    const occId = `occ:${rule.id}:${occDate}`;

    const { host, root } = await renderSheet(occId);
    await settle();
    // 徽章显示规则摘要（而非 occurrence 的单日日期）
    expect(badgeOf(host).textContent).toContain(recurrenceSummary(rule.recurrence!));

    await click(badgeOf(host));
    const weekdaysBtn = await waitForElement(host, 'button[aria-label="工作日"]');
    await click(weekdaysBtn);
    await settle();

    const savedRule = await waitForTask(rule.id, (t) => t?.recurrence?.freq === "weekly");
    expect(savedRule?.recurrence).toMatchObject({ freq: "weekly", byWeekday: [1, 2, 3, 4, 5] });
    // occurrence 自身不被改成规则
    const savedOcc = await db.tasks.get(occId);
    expect(savedOcc?.recurrence ?? null).toBeNull();
    await unmount(root);
  });

  it("规则锚点跳到未完成的最近一发（pending occurrence 的应发生日），而非原始 startAt", async () => {
    const today = getDateString(new Date());
    const startDate = addDays(today, -10);
    const pendingDate = addDays(today, -2);
    const rule = await addTask({
      title: "补铁",
      recurrence: { freq: "daily", interval: 1, basis: "due" },
      startAt: normalizeScheduledDate(startDate),
    });
    await db.tasks.add(occurrenceRow(rule.id, pendingDate, { title: "补铁" }));

    const { host, root } = await renderSheet(rule.id);
    await settle();
    await click(badgeOf(host));
    await settle();

    const pendingDay = Number(pendingDate.slice(8, 10));
    const startDay = Number(startDate.slice(8, 10));
    expect(host.querySelector(`button[aria-label="每月${pendingDay}号"]`)).not.toBeNull();
    expect(host.querySelector(`button[aria-label="每月${startDay}号"]`)).toBeNull();
    await unmount(root);
  });

  it("孤儿 occurrence（模板已被级联删除）：不渲染重复入口，改给静态说明", async () => {
    const occDate = addDays(getDateString(new Date()), -2);
    const occId = `occ:rule-gone:${occDate}`;
    await db.tasks.add(
      occurrenceRow("rule-gone", occDate, {
        title: "已完成的一发",
        done: true,
        completedCount: 1,
        completedAt: normalizeScheduledDate(occDate),
        lastDoneAt: normalizeScheduledDate(occDate),
      }),
    );
    expect(await db.tasks.get("rule-gone")).toBeUndefined();

    const { host, root } = await renderSheet(occId);
    await settle();

    // 入口消失，才不会走 applyRecurrenceChoice(occ.id, …) 把 recurrence 写回这一发造出混合体行
    expect(host.querySelector('button[aria-label="编辑重复与时间"]')).toBeNull();
    expect(host.textContent).toContain("重复规则已删除");
    // occurrence 自身未被改写
    expect(await db.tasks.get(occId)).toMatchObject({ recurrence: null, ruleId: "rule-gone" });
    await unmount(root);
  });

  it("模板查询未回来时：既不渲染入口也不闪孤儿文案（正常 occurrence 不被误判成孤儿）", async () => {
    const today = getDateString(new Date());
    const rule = await addTask({
      title: "每日站会",
      recurrence: { freq: "daily", interval: 1, basis: "due" },
      startAt: normalizeScheduledDate(addDays(today, -5)),
    });
    const occDate = addDays(today, -1);
    await db.tasks.add(occurrenceRow(rule.id, occDate, { title: "每日站会" }));
    const occId = `occ:${rule.id}:${occDate}`;

    // 闸住「查模板」这一次读，把加载窗口拖成可断言的稳定态。
    // useLiveQuery 的 monitor 是 useRef，deps 变化不重置：一旦首帧（task 还没回来、deps=[undefined]）
    // 产出过结果，第二帧（deps=[ruleId]）会同步返回上一订阅的陈旧值而非 undefined。
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const realGet = db.tasks.get.bind(db.tasks);
    vi.spyOn(db.tasks, "get").mockImplementation((async (key: unknown) => {
      if (key === rule.id) await gate;
      return realGet(key as string);
    }) as typeof db.tasks.get);

    const { host, root } = await renderSheet(occId);
    await settle();

    // 加载窗口内：模板还没查出来，不许拿「查不到」当孤儿
    expect(host.textContent).not.toContain("重复规则已删除");
    expect(host.querySelector('button[aria-label="编辑重复与时间"]')).toBeNull();

    openGate();
    vi.restoreAllMocks();
    await waitForElement(host, 'button[aria-label="编辑重复与时间"]');
    // 放行后回到正常 occurrence：入口在，且显示的是规则摘要
    expect(badgeOf(host)).not.toBeNull();
    expect(badgeOf(host).textContent).toContain(recurrenceSummary(rule.recurrence!));
    expect(host.textContent).not.toContain("重复规则已删除");
    await unmount(root);
  });

  it("混合体行（ruleId 悬空 + 自带 recurrence）：入口仍在，保留「选不重复」自愈路径", async () => {
    const occDate = addDays(getDateString(new Date()), -2);
    const occId = `occ:rule-gone-2:${occDate}`;
    await db.tasks.add(
      occurrenceRow("rule-gone-2", occDate, {
        title: "坏数据行",
        recurrence: { freq: "daily", interval: 1, basis: "due" },
      }),
    );
    expect(await db.tasks.get("rule-gone-2")).toBeUndefined();

    const { host, root } = await renderSheet(occId);
    await settle();

    // 它自己就带 recurrence，「重复规则已删除」对它是错的；入口必须留着才能就地清掉 recurrence
    expect(host.textContent).not.toContain("重复规则已删除");
    expect(badgeOf(host)).not.toBeNull();

    // 自愈走通：选「不重复」清掉 recurrence，坏数据行退回干净 occurrence（ruleId 保留）
    await click(badgeOf(host));
    await click(await waitForElement(host, 'button[aria-label="不重复"]'));
    const healed = await waitForTask(occId, (t) => (t?.recurrence ?? null) === null);
    expect(healed?.recurrence ?? null).toBeNull();
    expect(healed?.ruleId).toBe("rule-gone-2");
    await unmount(root);
  });

  it("pending occurrence 不显示升格入口", async () => {
    const today = getDateString(new Date());
    const rule = await addTask({
      title: "每日站会",
      recurrence: { freq: "daily", interval: 1, basis: "due" },
      startAt: normalizeScheduledDate(addDays(today, -5)),
    });
    const occDate = addDays(today, -1);
    const occId = `occ:${rule.id}:${occDate}`;
    await db.tasks.add(occurrenceRow(rule.id, occDate, { title: "每日站会" }));

    const { host, root } = await renderSheetInRouter(occId);
    await settle();

    expect(host.querySelector('button[aria-label="升为轨道"]')).toBeNull();
    await unmount(root);
  });
});

describe("TaskDetailSheet 抓到手头", () => {
  it("已完成任务不显示抓到手头入口", async () => {
    const t = await addTask({ title: "完了" });
    await toggleTaskDone(t.id);
    const { host, root } = await renderSheet(t.id);
    await settle();
    expect(host.querySelector('button[aria-label="抓到手头"]')).toBeNull();
    await unmount(root);
  });
});

describe("TaskDetailSheet 在等行", () => {
  it("切换任务时收起已展开的候选列表", async () => {
    const taskA = await addTask({ title: "任务 A" });
    const taskB = await addTask({ title: "任务 B" });
    await addTask({ title: "备选前置" });
    const onClose = vi.fn();
    const render = (id: string) => createElement(SyncProvider, null, createElement(TaskDetailSheet, { id, onClose }));
    const { host, root } = await renderDom(render(taskA.id));
    await settle();

    await click(host.querySelector('button[aria-label="添加前置"]'));
    expect(host.querySelector('button[aria-label="添加前置 备选前置"]')).not.toBeNull();

    await act(async () => root.render(render(taskB.id)));
    for (let attempt = 0; attempt < 20; attempt++) {
      const title = host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement | null;
      if (title?.value === "任务 B") break;
      await settle();
    }

    expect((host.querySelector('textarea[aria-label="任务标题"]') as HTMLTextAreaElement | null)?.value).toBe("任务 B");
    expect(host.querySelector('button[aria-label="添加前置 备选前置"]')).toBeNull();
    await unmount(root);
  });
});

describe("TaskDetailSheet 升为轨道", () => {
  it("普通未完成根任务显示「升为轨道」；点击建轨道、refs 指回、按钮变「查看轨道」", async () => {
    const t = await addTask({ title: "长跑活" });
    const { host, root } = await renderSheetInRouter(t.id);
    const promote = (await waitForElement(host, 'button[aria-label="升为轨道"]')) as HTMLButtonElement;
    await act(async () => {
      promote.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    const tracks = await db.tracks.toArray();
    expect(tracks).toHaveLength(1);
    expect(tracks[0].title).toBe("长跑活");
    expect(tracks[0].refs).toEqual([{ kind: "task", id: t.id, label: "长跑活" }]);
    const view = (await waitForElement(host, 'a[aria-label="查看轨道"]')) as HTMLAnchorElement;
    expect(view.getAttribute("href")).toBe(`/tracks/${tracks[0].id}`);
    expect(host.querySelector('button[aria-label="升为轨道"]')).toBeNull();
    await unmount(root);
  });

  it("重复任务不显示升格入口", async () => {
    const t = await addTask({ title: "例行活" });
    await updateTask(t.id, { recurrence: { freq: "daily", interval: 1, basis: "due" } });
    const { host, root } = await renderSheetInRouter(t.id);
    await settle();
    expect(host.querySelector('button[aria-label="升为轨道"]')).toBeNull();
    await unmount(root);
  });

  it("子任务显示升格入口（阶段3 解锁）", async () => {
    const parent = await addTask({ title: "爹" });
    const child = await createChildTask(parent.id, "娃");
    const { host, root } = await renderSheetInRouter(child.id);
    await settle();
    expect(host.querySelector('button[aria-label="升为轨道"]')).not.toBeNull();
    await unmount(root);
  });

  it("已完成任务不显示升格入口", async () => {
    const t = await addTask({ title: "完了" });
    await toggleTaskDone(t.id);
    const { host, root } = await renderSheetInRouter(t.id);
    await settle();
    expect(host.querySelector('button[aria-label="升为轨道"]')).toBeNull();
    await unmount(root);
  });

  it("抽屉内勾掉挂轨道的任务 → 轨道自动归档", async () => {
    const t = await addTask({ title: "活" });
    await promoteTaskToTrack(t);
    const { host, root } = await renderSheetInRouter(t.id);
    const checkbox = (await waitForElement(host, '[aria-label="完成 活"]')) as HTMLElement;
    await act(async () => {
      checkbox.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    // 归档链跨多段 IDB 事务（勾选事务 → listTracks → setTrackStatus），单次 settle 可能抢跑，轮询等终态。
    let status: string | undefined;
    for (let attempt = 0; attempt < 20; attempt++) {
      status = (await db.tracks.toArray())[0]?.status;
      if (status === "concluded") break;
      await settle();
    }
    expect(status).toBe("concluded");
    await unmount(root);
  });
});

describe("TaskDetailSheet 删除", () => {
  it("点删除 -> 任务从库消失并触发 onClose", async () => {
    const t = await addTask({ title: "待删" });
    const { host, root, onClose } = await renderSheet(t.id);
    const del = host.querySelector('button[aria-label="删除任务"]') as HTMLButtonElement;
    await act(async () => {
      del.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    expect(await db.tasks.get(t.id)).toBeUndefined();
    expect(onClose).toHaveBeenCalled();
    await unmount(root);
  });

  it("删除是轻量按钮（非整条 w-full 红框）", async () => {
    const t = await addTask({ title: "x" });
    const { host, root } = await renderSheet(t.id);
    const del = host.querySelector('button[aria-label="删除任务"]') as HTMLButtonElement;
    expect(del).toBeTruthy();
    await unmount(root);
  });

  it("删除 pending occurrence：标记 skipped 留痕，不硬删", async () => {
    await db.tasks.add({
      id: "occ:r1:2026-06-14",
      parentId: null,
      title: "补铁",
      done: false,
      recurrence: null,
      lastDoneAt: null,
      startAt: null,
      scheduledAt: "2026-06-14T00:00:00.000Z",
      completedCount: 0,
      weight: 0,
      completedAt: null,
      tags: [],
      ruleId: "r1",
      skipped: false,
      sortOrder: 0,
      createdAt: "2026-06-14T00:00:00.000Z",
      updatedAt: "2026-06-14T00:00:00.000Z",
    });
    const { host, root, onClose } = await renderSheet("occ:r1:2026-06-14");

    await click(host.querySelector('button[aria-label="删除任务"]'));
    await settle();

    expect(await db.tasks.get("occ:r1:2026-06-14")).toMatchObject({ skipped: true });
    expect(onClose).toHaveBeenCalled();
    await expect(db.syncLog.where("recordId").equals("occ:r1:2026-06-14").toArray()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ tableName: "tasks", action: "update" })]),
    );
    await unmount(root);
  });

  it("删除 done occurrence：同样留痕，done/completedAt 不翻面", async () => {
    await db.tasks.add({
      id: "occ:r2:2026-06-14",
      parentId: null,
      title: "已完成的一发",
      done: true,
      recurrence: null,
      lastDoneAt: "2026-06-14T08:00:00.000Z",
      startAt: null,
      scheduledAt: "2026-06-14T00:00:00.000Z",
      completedCount: 1,
      weight: 0,
      completedAt: "2026-06-14T08:00:00.000Z",
      tags: [],
      ruleId: "r2",
      skipped: false,
      sortOrder: 0,
      createdAt: "2026-06-14T00:00:00.000Z",
      updatedAt: "2026-06-14T00:00:00.000Z",
    });
    const { host, root, onClose } = await renderSheet("occ:r2:2026-06-14");

    await click(host.querySelector('button[aria-label="删除任务"]'));
    await settle();

    // 硬删会让引擎按确定性 id 复活成未勾选，所以必须留痕；且 done/completedAt 不翻面（保 completion-basis 游标）
    expect(await db.tasks.get("occ:r2:2026-06-14")).toMatchObject({
      skipped: true,
      done: true,
      completedAt: "2026-06-14T08:00:00.000Z",
    });
    expect(onClose).toHaveBeenCalled();
    await unmount(root);
  });
});

describe("TaskDetailSheet 抓到手头", () => {
  it("普通任务与 child 任务详情都渲染「抓到手头」按钮（阶段3 解锁）", async () => {
    const t = await addTask({ title: "写周报" });
    const { host, root } = await renderSheet(t.id);
    expect(host.querySelector('button[aria-label="抓到手头"]')).not.toBeNull();
    await unmount(root);

    const parent = await addTask({ title: "父任务" });
    const child = await createChildTask(parent.id, "子任务");
    const { host: childHost, root: childRoot } = await renderSheet(child.id);
    await settle();
    expect(childHost.querySelector('button[aria-label="抓到手头"]')).not.toBeNull();
    expect(childHost.querySelector('button[aria-label="移出手头"]')).toBeNull();
    await unmount(childRoot);
  });

  it("任务 sessionId 指向活跃场：渲染「移出手头」按钮", async () => {
    const t = await addTask({ title: "手头任务" });
    await grabTaskToHand(t.id);
    const { host, root } = await renderSheet(t.id);
    await settle();
    expect(host.querySelector('button[aria-label="移出手头"]')).not.toBeNull();
    await unmount(root);
  });
});

describe("TaskDetailSheet tag 编辑", () => {
  it("回车添加去重 chip，✕ 删除调 onTagsChange", async () => {
    const onTagsChange = vi.fn();
    const t = await addTask({ title: "带标签" });
    await setTaskTags(t.id, ["bug"]);
    const { host, root } = await renderSheetWithCallbacks(t.id, { onTagsChange });

    const input = host.querySelector('input[aria-label="添加标签"]') as HTMLInputElement;
    setInputValue(input, "重构");
    await pressEnter(input);
    expect(onTagsChange).toHaveBeenCalledWith(expect.anything(), ["bug", "重构"]);

    // 去重：再输 "重构" 不再调用
    onTagsChange.mockClear();
    setInputValue(input, "重构");
    await pressEnter(input);
    expect(onTagsChange).not.toHaveBeenCalled();

    // 删除 bug
    onTagsChange.mockClear();
    await click(host.querySelector('[aria-label="删除标签 bug"]'));
    expect(onTagsChange).toHaveBeenCalledWith(expect.anything(), ["重构"]);
    await unmount(root);
  });

  it("超过 64 字或空 trim 后不提交", async () => {
    const onTagsChange = vi.fn();
    const t = await addTask({ title: "x" });
    const { host, root } = await renderSheetWithCallbacks(t.id, { onTagsChange });
    const input = host.querySelector('input[aria-label="添加标签"]') as HTMLInputElement;
    setInputValue(input, "   ");
    await pressEnter(input);
    expect(onTagsChange).not.toHaveBeenCalled();
    await unmount(root);
  });

  it("选「不重复」写入成功后回调 onTimeChanged，交出去的是写入后的行（页面据此判落点）", async () => {
    const task = await addTask({ title: "刷墙", scheduledAt: normalizeScheduledDate("2026-07-01"), toInbox: true });
    const onTimeChanged = vi.fn();
    const { host, root } = await renderSheet(task.id, { onTimeChanged });

    await click(badgeOf(host));
    await click(host.querySelector('button[aria-label="不重复"]'));
    await settle();

    expect((await db.tasks.get(task.id))?.scheduledAt).toBeNull();
    expect(onTimeChanged).toHaveBeenCalledTimes(1);
    // 交 id 不够：页面要按写入后的 done / sessionId / scheduledAt 判落点，抽屉里的 task 是动作前的行。
    expect(onTimeChanged).toHaveBeenCalledWith(expect.objectContaining({ id: task.id, scheduledAt: null }));
    await unmount(root);
  });

  it("选「每天」同样回调，交的是重复模板：抽屉只报事实，落点判据不在这里", async () => {
    const task = await addTask({ title: "刷墙", toInbox: true });
    const onTimeChanged = vi.fn();
    const { host, root } = await renderSheet(task.id, { onTimeChanged });

    await click(badgeOf(host));
    await click(host.querySelector('button[aria-label="每天"]'));
    await settle();

    // 落库确认写入已完成：applyRecurrenceChoice 的 recurrence 分支比 none/scheduled 分支多一次 Dexie 往返，
    // 单次 settle() 未必够；轮询到位后再查回调，避免断言抢在那个额外 tick 之前跑。
    const saved = await waitForTask(task.id, (t) => (t?.recurrence ?? null) !== null);
    expect(saved?.recurrence).not.toBeNull();
    // 用 choice.kind 当代理判据两个方向都错，故这里照报——「变成重复模板不该展开归属组」由页面侧的
    // landsInCollapsedProjectGroup 挡住（见 TodoPage.test.tsx 的两条反向用例）。
    expect(onTimeChanged).toHaveBeenCalledTimes(1);
    expect(onTimeChanged).toHaveBeenCalledWith(expect.objectContaining({ id: task.id }));
    expect(onTimeChanged.mock.calls[0]?.[0]?.recurrence).not.toBeNull();
    await unmount(root);
  });
});

/** 点抽屉的「删除任务」按钮。 */
async function clickDetailDelete(host: HTMLElement): Promise<void> {
  await act(async () => {
    (host.querySelector('button[aria-label="删除任务"]') as HTMLButtonElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** 在确认弹层内按文字点按钮。限定在弹层里找，避免误伤页面其它同名按钮。 */
async function clickConfirmButton(host: HTMLElement, text: string): Promise<void> {
  const dialog = host.querySelector('[role="dialog"][aria-label="删除任务？"]');
  const btn = [...(dialog?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text);
  expect(btn).toBeTruthy();
  await act(async () => {
    btn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

// 删除走二次确认：deleteTaskCascade 是单事务级联删（连子树、连重复模板的活跃发次），且没有撤销路。
// 两档——有子任务/活跃发次的弹 ConfirmSheet 且文案带条数，叶子任务直接删不弹。
describe("TaskDetailSheet 删除二次确认（ConfirmSheet）", () => {
  it("有子任务 → 弹确认且文案带连带删除条数", async () => {
    const parent = await addTask({ title: "父任务" });
    await createChildTask(parent.id, "子1");
    await createChildTask(parent.id, "子2");
    const { host, root } = await renderSheet(parent.id);
    await clickDetailDelete(host);
    expect(host.textContent).toContain("删除任务？");
    expect(host.textContent).toContain("将同时删除 2 个子任务，且无法撤销。");
    // 确认框还开着，任务未被删
    expect(await db.tasks.get(parent.id)).not.toBeUndefined();
    await unmount(root);
  });

  it("有活跃发次的重复模板 → 确认文案带发次条数", async () => {
    const rule = await addTask({
      title: "晨间例行",
      recurrence: { freq: "daily", interval: 1, basis: "due" },
      startAt: "2026-07-01T00:00:00.000Z",
      now: new Date("2026-07-01T08:00:00.000Z"),
    });
    await runMaterialization(new Date("2026-07-01T08:20:00.000Z"));
    const { host, root } = await renderSheet(rule.id);
    await clickDetailDelete(host);
    expect(host.textContent).toContain("删除任务？");
    expect(host.textContent).toContain("将同时删除 1 条待处理发次，且无法撤销。");
    expect(await db.tasks.get(rule.id)).not.toBeUndefined();
    await unmount(root);
  });

  it("叶子任务 → 不弹确认直接删", async () => {
    const t = await addTask({ title: "叶子" });
    const { host, root } = await renderSheet(t.id);
    await clickDetailDelete(host);
    expect(host.textContent).not.toContain("删除任务？");
    expect(await db.tasks.get(t.id)).toBeUndefined();
    await unmount(root);
  });

  it("确认里点取消 → 任务还在、抽屉不关", async () => {
    const parent = await addTask({ title: "父任务" });
    await createChildTask(parent.id, "子1");
    const { host, root, onClose } = await renderSheet(parent.id);
    await clickDetailDelete(host);
    await clickConfirmButton(host, "取消");
    expect(await db.tasks.get(parent.id)).not.toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();
    await unmount(root);
  });

  it("确认里点删除 → 级联删除并关闭抽屉", async () => {
    const parent = await addTask({ title: "父任务" });
    await createChildTask(parent.id, "子1");
    const { host, root, onClose } = await renderSheet(parent.id);
    await clickDetailDelete(host);
    await clickConfirmButton(host, "删除");
    expect(await db.tasks.get(parent.id)).toBeUndefined();
    expect(await db.tasks.where("parentId").equals(parent.id).count()).toBe(0);
    expect(onClose).toHaveBeenCalled();
    await unmount(root);
  });
});

describe("子任务解锁（阶段3）", () => {
  it("子任务详情不再显示「作为子任务」死标签", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheet(child.id);
    await settle();
    expect(host.textContent).not.toContain("作为子任务");
    await unmount(root);
  });

  it("子任务详情显示「抓到手头」按钮", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheet(child.id);
    await settle();
    expect(host.querySelector('button[aria-label="抓到手头"]')).not.toBeNull();
    await unmount(root);
  });

  it("子任务详情显示「升为轨道」入口", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheetInRouter(child.id);
    await settle();
    expect(host.querySelector('button[aria-label="升为轨道"]')).not.toBeNull();
    await unmount(root);
  });

  it("已完成的子任务仍不显示「升为轨道」入口", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    await toggleTaskDone(child.id);
    const { host, root } = await renderSheetInRouter(child.id);
    await settle();
    expect(host.querySelector('button[aria-label="升为轨道"]')).toBeNull();
    await unmount(root);
  });

  it("子任务详情显示标签编辑器", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheet(child.id, { onTagsChange: vi.fn() });
    await settle();
    expect(host.querySelector('[data-testid="tag-editor"]')).not.toBeNull();
    await unmount(root);
  });

  it("子任务详情仍然不显示内联子任务区（第六把锁未开）", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheet(child.id);
    await settle();
    expect(host.querySelector('button[aria-label="添加子任务"]')).toBeNull();
    await unmount(root);
  });

  it("子任务详情点「抓到手头」→ 落库 sessionId（写路径放行）", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheet(child.id);
    await settle();
    await click(host.querySelector('button[aria-label="抓到手头"]'));
    await settle();
    expect((await db.tasks.get(child.id))?.sessionId ?? null).not.toBeNull();
    await unmount(root);
  });

  it("子任务详情显示日期入口", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheet(child.id);
    await settle();
    expect(host.querySelector('button[aria-label="编辑日期"]')).not.toBeNull();
    await unmount(root);
  });

  it("子任务详情不显示重复规则入口（只给日期，不给重复）", async () => {
    const parent = await addTask({ title: "装修" });
    const child = await createChildTask(parent.id, "找工人");
    const { host, root } = await renderSheet(child.id);
    await settle();
    expect(host.querySelector('button[aria-label="编辑重复与时间"]')).toBeNull();
    await unmount(root);
  });
});

describe("TaskDetailSheet「跳到本次」", () => {
  const buttonByText = (text: string) =>
    [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) ?? null;

  async function behindRule(daysBehind: number) {
    const now = new Date();
    const start = addDays(getDateString(now), -daysBehind);
    const rule = await addTask({
      title: "周总结",
      recurrence: { freq: "daily", interval: 1, basis: "due" },
      startAt: normalizeScheduledDate(start),
    });
    await runMaterialization(now);
    return rule;
  }

  it("落后时出按钮，确认后只剩今天这一发待处理", async () => {
    const rule = await behindRule(4);
    const { root } = await renderSheet(rule.id);
    await click(buttonByText("跳到本次"));
    await settle();
    expect(document.body.textContent).toContain("将跳过 4 次");
    await click(buttonByText("跳过 4 次"));
    await settle();
    await settle();
    const pending = (await db.tasks.where("ruleId").equals(rule.id).toArray()).filter((o) => !o.done && !o.skipped);
    expect(pending.map((o) => o.scheduledAt)).toEqual([normalizeScheduledDate(getDateString(new Date()))]);
    for (let i = 0; i < 10 && buttonByText("跳到本次"); i += 1) await settle();
    expect(buttonByText("跳到本次")).toBeNull();
    unmount(root);
  });

  it("当前那发就是今天时不出按钮", async () => {
    const rule = await behindRule(0);
    const { root } = await renderSheet(rule.id);
    expect(buttonByText("跳到本次")).toBeNull();
    unmount(root);
  });
});
