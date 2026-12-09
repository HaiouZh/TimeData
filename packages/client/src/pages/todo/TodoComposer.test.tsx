// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { BOTTOM_NAV_HEIGHT_PX, BottomNavProvider } from "../../contexts/BottomNavContext.js";
import { SyncProvider } from "../../contexts/SyncContext.tsx";
import { db, resetDb } from "../../test/dbReset.js";
import { click, renderDom, unmount } from "../../test/domHarness.js";
import { TodoComposer } from "./TodoComposer.js";

beforeEach(async () => {
  localStorage.clear();
  await resetDb();
});

function setValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

type TagOption = { tag: string; count: number };

function Harness({ tags = [] as TagOption[], includeTags = [] as string[] }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [hiddenByScroll, setHiddenByScroll] = useState(false);
  return (
    <div>
      <button type="button" data-testid="hide-nav" onClick={() => setHiddenByScroll(true)}>
        hide
      </button>
      <TodoComposer
        tags={tags}
        composerText={text}
        onComposerTextChange={setText}
        filterOpen={open}
        onToggleFilterOpen={() => setOpen((v) => !v)}
        includeTags={includeTags}
        excludeTags={[]}
        tagMode="and"
        notMode={false}
        onToggleTag={() => {}}
        onToggleMode={() => {}}
        onToggleNotMode={() => {}}
        onClear={() => {}}
        hiddenByScroll={hiddenByScroll}
      />
    </div>
  );
}

async function render(props: { tags?: TagOption[]; includeTags?: string[] } = {}) {
  // KeyboardDock（统一驻坞壳）读 useBottomNav，渲染须包 BottomNavProvider。
  return renderDom(
    <SyncProvider>
      <BottomNavProvider>
        <Harness {...props} />
      </BottomNavProvider>
    </SyncProvider>,
  );
}

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const clickAndFlush = async (el: Element | null) => {
  await click(el);
  await flush();
};
const input = (host: HTMLElement) => host.querySelector('input[placeholder="搜索任务…"]') as HTMLInputElement | null;
const createInput = (host: HTMLElement) => host.querySelector('input[placeholder="新任务…"]') as HTMLInputElement | null;
const submitForm = (host: HTMLElement) =>
  act(async () => {
    host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

// 上限用「事件循环轮次」而非墙钟：等的是同线程的 Dexie 写 + React 重渲染，
// 快桶 isolate:false 多 worker 并行时墙钟会在很少的轮次内流干，导致没坏也判超时。
const MAX_FLUSHES = 200;

async function waitForTaskCount(expected: number) {
  for (let i = 0; i < MAX_FLUSHES; i += 1) {
    if ((await db.tasks.count()) === expected) return;
    await flush();
  }
  throw new Error(`Timed out waiting for ${expected} tasks`);
}

describe("TodoComposer 底部操作栏", () => {
  it("空输入点左键 → 展开标签面板、输入框收起", async () => {
    const { host, root } = await render({ tags: [{ tag: "工作", count: 1 }] });
    expect(input(host)).not.toBeNull();
    await clickAndFlush(host.querySelector('[aria-label="展开标签筛选"]'));
    expect(host.querySelector('[data-testid="tag-filter-panel"]')).not.toBeNull();
    expect(input(host)).toBeNull();
    await unmount(root);
  });

  it("有字时左键变搜索指示、文本留存、清空按钮停止搜索", async () => {
    const { host, root } = await render();
    await act(async () => setValue(input(host) as HTMLInputElement, "报告"));
    expect(host.querySelector('[aria-label="搜索中"]')).not.toBeNull();
    expect((input(host) as HTMLInputElement).value).toBe("报告");
    await clickAndFlush(host.querySelector('[aria-label="清空搜索"]'));
    expect((input(host) as HTMLInputElement).value).toBe("");
    expect(host.querySelector('[aria-label="展开标签筛选"]')).not.toBeNull();
    await unmount(root);
  });

  it("点 + 后添加 → 建任务并清空新建框，新任务带 includeTags", async () => {
    const { host, root } = await render({ includeTags: ["工作"] });
    await clickAndFlush(host.querySelector('[aria-label="新建任务"]'));
    await act(async () => setValue(createInput(host) as HTMLInputElement, "写周报"));
    await clickAndFlush(host.querySelector('button[type="submit"]'));
    await waitForTaskCount(1);
    for (let i = 0; i < MAX_FLUSHES && createInput(host)?.value !== ""; i += 1) await flush();
    const tasks = await db.tasks.toArray();
    expect(tasks[0].title).toBe("写周报");
    expect(tasks[0].tags).toEqual(["工作"]);
    expect(createInput(host)?.value).toBe("");
    await unmount(root);
  });

  it("默认模式输入后回车不建任务，只改搜索词", async () => {
    const { host, root } = await render();
    await act(async () => setValue(input(host) as HTMLInputElement, "买牛奶"));
    await submitForm(host);
    await flush();
    expect(await db.tasks.count()).toBe(0);
    expect(input(host)?.value).toBe("买牛奶");
    await unmount(root);
  });

  it("点 + 进入新建模式，连续回车三次建出三条任务且仍在新建模式", async () => {
    const { host, root } = await render();
    await clickAndFlush(host.querySelector('[aria-label="新建任务"]'));
    for (const [index, title] of ["a", "b", "c"].entries()) {
      await act(async () => setValue(createInput(host) as HTMLInputElement, title));
      await submitForm(host);
      await waitForTaskCount(index + 1);
      for (let i = 0; i < MAX_FLUSHES && createInput(host)?.value !== ""; i += 1) await flush();
    }
    expect((await db.tasks.toArray()).map((task) => task.title).sort()).toEqual(["a", "b", "c"]);
    expect(createInput(host)).not.toBeNull();
    await unmount(root);
  });

  it("回车后写库期间接着打的字不被清掉", async () => {
    const { host, root } = await render();
    await clickAndFlush(host.querySelector('[aria-label="新建任务"]'));
    await act(async () => setValue(createInput(host) as HTMLInputElement, "a"));
    await act(async () => {
      host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      // 同一个同步段里接着打下一条：此刻 addTask 还没写完库。
      setValue(createInput(host) as HTMLInputElement, "b");
    });
    await waitForTaskCount(1);
    await flush();
    expect(createInput(host)?.value).toBe("b");
    await unmount(root);
  });

  it("有搜索词时点 + 清空搜索词且新建框为空", async () => {
    const { host, root } = await render();
    await act(async () => setValue(input(host) as HTMLInputElement, "旧词"));
    await clickAndFlush(host.querySelector('[aria-label="新建任务"]'));
    expect(createInput(host)?.value).toBe("");
    await clickAndFlush(host.querySelector('[aria-label="退出新建"]'));
    expect(input(host)?.value).toBe("");
    await unmount(root);
  });

  it("新建模式按 Escape 回到搜索模式", async () => {
    const { host, root } = await render();
    await clickAndFlush(host.querySelector('[aria-label="新建任务"]'));
    await act(async () => {
      createInput(host)?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush();
    expect(input(host)).not.toBeNull();
    expect(createInput(host)).toBeNull();
    await unmount(root);
  });

  it("无标签时展开键禁用", async () => {
    const { host, root } = await render({ tags: [] });
    expect((host.querySelector('[aria-label="展开标签筛选"]') as HTMLButtonElement).disabled).toBe(true);
    await unmount(root);
  });

  it("底栏 tab 收起时 composer 一起滑出屏幕（抬升归零 + translateY 100%）", async () => {
    const { host, root } = await render();
    const form = host.querySelector("form") as HTMLFormElement;
    // 载体迁移（键盘运动波）：bottom 只装安全区恒定不动，抬升走 transform。
    expect(form.style.bottom).toBe("calc(0px + var(--safe-bottom))");
    expect(form.style.transform).toBe(`translateY(-${BOTTOM_NAV_HEIGHT_PX}px)`);
    expect(form.style.zIndex).toBe("40");
    await clickAndFlush(host.querySelector('[data-testid="hide-nav"]'));
    // 下滑收起底栏时，整体下移自身高度 → 完全移出视口，让长列表阅读区最大化
    expect(form.style.bottom).toBe("calc(0px + var(--safe-bottom))");
    expect(form.style.transform).toBe("translateY(100%)");
    expect(form.style.zIndex).toBe("40");
    await unmount(root);
  });
});

describe("TodoComposer — 指按即聚焦（fastFocus）", () => {
  function firePointerDown(el: Element, pointerType: string): MouseEvent {
    const ev = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "pointerType", { value: pointerType });
    el.dispatchEvent(ev);
    return ev;
  }

  it("触摸 pointerdown 即聚焦输入框（不等 touchend 的默认聚焦链），并掐掉默认路径", async () => {
    const { host, root } = await render();
    const input = host.querySelector('input[placeholder="搜索任务…"]') as HTMLInputElement;
    expect(document.activeElement).not.toBe(input);

    let ev: MouseEvent | null = null;
    await act(async () => {
      ev = firePointerDown(input, "touch");
    });
    expect(document.activeElement).toBe(input);
    expect(ev!.defaultPrevented).toBe(true);

    await unmount(root);
  });

  it("鼠标 pointerdown 不拦（桌面保留原生拖选/caret 语义）", async () => {
    const { host, root } = await render();
    const input = host.querySelector('input[placeholder="搜索任务…"]') as HTMLInputElement;

    let ev: MouseEvent | null = null;
    await act(async () => {
      ev = firePointerDown(input, "mouse");
    });
    expect(ev!.defaultPrevented).toBe(false);

    await unmount(root);
  });

  it("已聚焦的输入框再按不拦（保留原生 caret 点位）", async () => {
    const { host, root } = await render();
    const input = host.querySelector('input[placeholder="搜索任务…"]') as HTMLInputElement;
    input.focus();

    let ev: MouseEvent | null = null;
    await act(async () => {
      ev = firePointerDown(input, "touch");
    });
    expect(ev!.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);

    await unmount(root);
  });
});
