// @vitest-environment jsdom

import { act, createElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, resetDb } from "../../test/dbReset.js";
import { click, renderDom, unmount } from "../../test/domHarness.js";
import GoalBoardPage from "./GoalBoardPage.js";

let mountedRoot: Awaited<ReturnType<typeof renderDom>>["root"] | null = null;

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  if (mountedRoot) await unmount(mountedRoot);
  mountedRoot = null;
  await resetDb();
});

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => boolean, describeFailure: () => string): Promise<void> {
  for (let index = 0; index < 30; index++) {
    if (check()) return;
    await settle();
  }
  throw new Error(describeFailure());
}

function inputByLabel(host: HTMLElement, label: string): HTMLInputElement {
  const input = host.querySelector(`input[aria-label="${label}"]`);
  if (!(input instanceof HTMLInputElement)) throw new Error(`missing input: ${label}`);
  return input;
}

async function typeAndEnter(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | null {
  return [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) ?? null;
}

async function seedGoal(id: string, title: string, status: "active" | "archived" = "active"): Promise<void> {
  await db.goals.add({
    id,
    title,
    kind: "project",
    status,
    members: [],
    prerequisites: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
}

async function render() {
  const { host, root } = await renderDom(createElement(MemoryRouter, null, createElement(GoalBoardPage)));
  mountedRoot = root;
  return host;
}

describe("GoalBoardPage", () => {
  it("新目标建成项目目标，卡上提示还没拆下一步", async () => {
    const host = await render();
    await typeAndEnter(inputByLabel(host, "新目标"), "B站科普");
    await waitFor(
      () => host.textContent?.includes("B站科普") ?? false,
      () => host.textContent ?? "",
    );
    expect(host.textContent).toContain("还没拆下一步");
    await expect(db.goals.toArray()).resolves.toEqual([
      expect.objectContaining({ title: "B站科普", kind: "project", status: "active" }),
    ]);
  });

  it("拆一步：写成目标成员（不是掉进收件箱的普通任务），卡上看得到", async () => {
    await seedGoal("g1", "笔记库");
    const host = await render();
    await waitFor(
      () => host.querySelector('input[aria-label="给目标 笔记库 拆一步"]') !== null,
      () => host.textContent ?? "",
    );
    await typeAndEnter(inputByLabel(host, "给目标 笔记库 拆一步"), "整理索引");
    await waitFor(
      () => host.textContent?.includes("整理索引") ?? false,
      () => host.textContent ?? "",
    );
    const goal = await db.goals.get("g1");
    const task = (await db.tasks.toArray()).find((t) => t.title === "整理索引");
    expect(task).toBeDefined();
    expect(goal?.members).toEqual([{ kind: "task", id: task?.id }]);
    expect(host.textContent).not.toContain("还没拆下一步");
  });

  it("归档后离开进行中、收进已归档，恢复后回来", async () => {
    await seedGoal("g1", "旧目标");
    const host = await render();
    await waitFor(
      () => buttonByText(host, "归档") !== null,
      () => host.textContent ?? "",
    );
    await click(buttonByText(host, "归档"));
    await waitFor(
      () => host.querySelector('section[aria-label="目标 旧目标"]') === null,
      () => host.innerHTML,
    );
    expect((await db.goals.get("g1"))?.status).toBe("archived");
    await click(buttonByText(host, "已归档 1"));
    await click(buttonByText(host, "恢复"));
    await waitFor(
      () => host.querySelector('section[aria-label="目标 旧目标"]') !== null,
      () => host.innerHTML,
    );
  });

  it("深链只滚一次：之后在页面上拆步骤（数据刷新）不再把视图拽回那张卡", async () => {
    await seedGoal("g1", "要定位的");
    await seedGoal("g2", "另一个");
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      const { host, root } = await renderDom(
        createElement(MemoryRouter, { initialEntries: ["/goals?goal=g1"] }, createElement(GoalBoardPage)),
      );
      mountedRoot = root;
      await waitFor(
        () => scroll.mock.calls.length > 0,
        () => host.textContent ?? "",
      );
      await typeAndEnter(inputByLabel(host, "给目标 另一个 拆一步"), "新步骤");
      await waitFor(
        () => host.textContent?.includes("新步骤") ?? false,
        () => host.textContent ?? "",
      );
      expect(scroll).toHaveBeenCalledTimes(1);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("深链指向不存在的目标：页面照常渲染", async () => {
    await seedGoal("g1", "在的目标");
    const { host, root } = await renderDom(
      createElement(MemoryRouter, { initialEntries: ["/goals?goal=missing"] }, createElement(GoalBoardPage)),
    );
    mountedRoot = root;
    await waitFor(
      () => host.textContent?.includes("在的目标") ?? false,
      () => host.textContent ?? "",
    );
  });
});
