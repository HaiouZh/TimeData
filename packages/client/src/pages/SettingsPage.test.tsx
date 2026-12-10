// @vitest-environment jsdom

import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPage, { getServerConnectionState } from "./SettingsPage.js";
import { click, renderDom, unmount } from "../test/domHarness.tsx";

const useSyncContextMock = vi.hoisted(() => vi.fn());
const getPlatformMock = vi.hoisted(() => vi.fn(() => "web"));

vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: getPlatformMock },
}));
const forceRefreshMock = vi.hoisted(() => vi.fn());
const fetchServerVersionMock = vi.hoisted(() => vi.fn());
const triggerServerUpdateMock = vi.hoisted(() => vi.fn());
const fetchUpdateStatusMock = vi.hoisted(() => vi.fn());
const pollServerUpdateMock = vi.hoisted(() => vi.fn());

vi.mock("../contexts/SyncContext.tsx", () => ({
  useSyncContext: useSyncContextMock,
}));

vi.mock("../appUpdate.tsx", () => ({
  useAppUpdate: () => ({
    needRefresh: false,
    updateApp: vi.fn(),
    dismissUpdate: vi.fn(),
    currentBuildId: "build-xyz",
    forceRefresh: forceRefreshMock,
  }),
}));

function defaultSyncState() {
  return {
    syncing: false,
    lastSynced: "2026-05-08T08:00:00.000Z",
    unsyncedCount: 2,
    error: null,
    conflicts: [],
    lastResult: {
      checked: true,
      identical: false,
      pushed: 1,
      rejected: 0,
      pushConflicts: 0,
      pushIssues: [],
      pulled: 3,
      conflicts: [],
    },
    pendingArbitrations: [] as Array<{ tableName: string; recordId: string; rejectedAt: string }>,
    apiUrl: localStorage.getItem("timedata_api_url") || "",
    updateApiUrl: vi.fn(),
    cloudSyncEnabled: true,
    connection: "connected",
    sync: vi.fn(),
    forceReplace: vi.fn(),
    handleConflictResolution: vi.fn(),
    refreshSyncStatus: vi.fn(),
  };
}

vi.mock("../lib/serverVersion.ts", () => ({
  fetchServerVersion: fetchServerVersionMock,
  triggerServerUpdate: triggerServerUpdateMock,
  fetchUpdateStatus: fetchUpdateStatusMock,
  pollServerUpdate: pollServerUpdateMock,
}));

vi.mock("../lib/mobileUpdate.ts", () => ({
  fetchMobileAppUpdate: vi.fn(),
  openMobileAppUpdate: vi.fn(),
}));

const localStorageMock = (() => {
  let store = new Map<string, string>();

  return {
    clear: () => {
      store = new Map<string, string>();
    },
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
})();

Object.defineProperty(globalThis, "localStorage", {
  value: localStorageMock,
  configurable: true,
});

function serverVersion(current: string, latest: string, hasUpdate: boolean) {
  return {
    ok: true,
    version: {
      current,
      latest,
      hasUpdate,
      checkedAt: "2026-05-08T08:00:00.000Z",
      checkOk: true,
    },
  };
}

async function waitForText(root: ParentNode, text: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (root.textContent?.includes(text)) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  throw new Error(`Timed out waiting for text: ${text}`);
}

// 分组标题必须按元素取，不能按「页面文本包含这个词」断言：像「统计」「记录偏好」这类词
// 同时出现在若干行文案里，包含式断言会被行文案喂饱，分组标题改名甚至整组消失都照样绿。
// SettingsSection 把标题渲染成 section 的直属 h3（行列表是并列的另一个 div），据此取全集。
function settingsGroupTitles(html: string): string[] {
  const container = document.createElement("div");
  container.innerHTML = html;
  return Array.from(container.querySelectorAll("section > div > h3")).map((node) => node.textContent ?? "");
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll("button")).find((candidate) => candidate.textContent?.includes(text));
  expect(button).toBeTruthy();
  return button as HTMLButtonElement;
}

describe("SettingsPage", () => {
  beforeEach(() => {
    // 桌面壳判定走真的 isDesktopShell（读 window.__TAURI_INTERNALS__），不 mock：
    // 这样「gate 用对了函数」也一并守住。每条用例前清干净，防上一条的注入串味。
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    localStorage.clear();
    localStorage.setItem("timedata_api_url", "https://example.com");
    getPlatformMock.mockReturnValue("web");
    useSyncContextMock.mockReturnValue(defaultSyncState());
    fetchServerVersionMock.mockReset();
    triggerServerUpdateMock.mockReset();
    fetchUpdateStatusMock.mockReset();
    pollServerUpdateMock.mockReset();
    fetchServerVersionMock.mockResolvedValue(serverVersion("abc1234", "def5678", true));
    triggerServerUpdateMock.mockResolvedValue({ ok: true, updateId: "update-default" });
    fetchUpdateStatusMock.mockResolvedValue(null);
    pollServerUpdateMock.mockResolvedValue({ kind: "succeeded", version: "def5678" });
  });

  it("reflects apiUrl updates from sync context", () => {
    localStorage.clear();
    useSyncContextMock.mockReturnValue({
      ...defaultSyncState(),
      apiUrl: "https://new.example",
    });

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("服务器已连接");
    expect(html).not.toContain("未配置服务器");
  });

  // 接线闸：纯函数测试绿不代表这里传对了参数——漏传 cloudSyncEnabled 时本例必红。
  it("云同步关掉时状态点显示已关闭，不误报服务器未连接", () => {
    useSyncContextMock.mockReturnValue({
      ...defaultSyncState(),
      cloudSyncEnabled: false,
      connection: "disconnected",
    });

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("云同步已关闭");
    expect(html).not.toContain("服务器未连接");
  });

  it("renders the target horizontal settings entries", () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("服务器配置");
    expect(html).toContain('href="/settings/server"');
    expect(html).toContain("数据设置");
    expect(html).toContain("数据洞察");
    expect(html).toContain("统计页面布局");
    expect(html).toContain("更多功能");
    expect(html).toContain('href="/settings/more"');
    expect(html).toContain("导航");
    expect(html).toContain("配置手机底栏入口与桌面侧栏");
    expect(html).toContain('href="/settings/insights"');
    expect(html).toContain('href="/settings/stats-layout"');
    expect(html).toContain('href="/settings/nav"');
    expect(html).toContain('href="/settings/data"');
    expect(html).toContain("服务端数据洞察");
    expect(html).toContain('href="/settings/admin-insights"');
    // 移动端更新入口按平台显示：web / 桌面不渲染（桌面有自己的更新行）。
    expect(html).not.toContain("APK 更新");
    expect(html).not.toContain("IPA 更新");
    expect(html).toContain("服务端更新");
    expect(html).toContain("刷新到最新前端");
  });

  it("renders settings home entries without changing navigation targets", () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("设置");
    expect(html).toContain('href="/settings/server"');
    expect(html).toContain('href="/settings/categories"');
    expect(html).toContain('href="/settings/more"');
    expect(html).toContain('href="/settings/nav"');
    // 轨道藏起来了（workbench-slim 阶段5），它的设置入口一起藏
    expect(html).not.toContain('href="/settings/tracks"');
    expect(html).toContain('href="/settings/data"');
    expect(html).toContain('href="/settings/admin-insights"');
    expect(html).toContain("水位线与翻牌");
    expect(html).toContain('href="/settings/todo-gravity"');
  });

  // 桌面壳 gate 的两面，必须成对断言：只测「桌面端有」时，把 gate 整个删掉照样绿，
  // 而后果是 Web/Android/iOS 三端点进去只会撞一串「只能在桌面壳里调用」的 IPC 报错。
  it("桌面壳里显示「桌面设置」入口", () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("桌面设置");
    expect(html).toContain('href="/settings/desktop"');
  });

  it("非桌面端（Web / Android / iOS）不显示「桌面设置」入口", () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain('href="/settings/nav"'); // 同组其余行照常渲染，确认不是整组没出来
    expect(html).not.toContain("桌面设置");
    expect(html).not.toContain('href="/settings/desktop"');
  });

  it("organizes settings into four user-facing groups", () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(settingsGroupTitles(html)).toEqual(["记录偏好", "统计", "导航与界面", "高级与更新"]);
    expect(html).toContain('href="/settings/insights"');
    expect(html).not.toContain(">杂项<");
  });

  it("shows the manual frontend refresh row with the current build id", () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("刷新到最新前端");
    expect(html).toContain("build-xyz");
  });

  it("force-rechecks version, triggers update, and drives it to completion", async () => {
    fetchServerVersionMock
      .mockResolvedValueOnce(serverVersion("e09fe9e", "e09fe9e", false))
      .mockResolvedValueOnce(serverVersion("e09fe9e", "3061657", true));
    triggerServerUpdateMock.mockResolvedValue({ ok: true, updateId: "update-1" });
    pollServerUpdateMock.mockResolvedValue({ kind: "succeeded", version: "3061657" });

    const { host, root } = await renderDom(createElement(MemoryRouter, null, createElement(SettingsPage)));
    try {
      await waitForText(host, "当前 e09fe9e / 最新 e09fe9e");

      await click(buttonByText(host, "服务端更新"));
      await waitForText(host, "确认更新到 3061657");
      await click(buttonByText(host, "确认"));

      await waitForText(host, "已更新到 3061657 ✅");
      expect(fetchServerVersionMock).toHaveBeenCalledTimes(2);
      expect(triggerServerUpdateMock).toHaveBeenCalledTimes(1);
      expect(pollServerUpdateMock).toHaveBeenCalledTimes(1);
    } finally {
      await unmount(root);
    }
  });

  it("reports failure when polling resolves failed", async () => {
    fetchServerVersionMock
      .mockResolvedValueOnce(serverVersion("e09fe9e", "e09fe9e", false))
      .mockResolvedValueOnce(serverVersion("e09fe9e", "3061657", true));
    triggerServerUpdateMock.mockResolvedValue({ ok: true, updateId: "update-2" });
    pollServerUpdateMock.mockResolvedValue({ kind: "failed", message: "watchtower update failed: 500" });

    const { host, root } = await renderDom(createElement(MemoryRouter, null, createElement(SettingsPage)));
    try {
      await waitForText(host, "当前 e09fe9e / 最新 e09fe9e");
      await click(buttonByText(host, "服务端更新"));
      await waitForText(host, "确认更新到 3061657");
      await click(buttonByText(host, "确认"));
      await waitForText(host, "更新失败：watchtower update failed: 500");
    } finally {
      await unmount(root);
    }
  });

  it("does not claim up-to-date when the GitHub check failed", async () => {
    fetchServerVersionMock.mockResolvedValue({
      ok: true,
      version: { current: "e09fe9e", latest: "unknown", hasUpdate: false, checkedAt: "x", checkOk: false },
    });

    const { host, root } = await renderDom(createElement(MemoryRouter, null, createElement(SettingsPage)));
    try {
      await click(buttonByText(host, "服务端更新"));
      await waitForText(host, "检查失败");
      expect(triggerServerUpdateMock).not.toHaveBeenCalled();
    } finally {
      await unmount(root);
    }
  });

  it("shows sync summary between server and data entries when cloud sync is enabled", () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));
    const serverIndex = html.indexOf("服务器配置");
    const syncIndex = html.indexOf("同步信息");
    const dataIndex = html.indexOf("数据设置");

    expect(serverIndex).toBeGreaterThanOrEqual(0);
    expect(syncIndex).toBeGreaterThan(serverIndex);
    expect(dataIndex).toBeGreaterThan(syncIndex);
    expect(html).toContain("待同步: 2 条");
  });

  it("shows rejected and push conflict counts from the last cloud sync", () => {
    useSyncContextMock.mockReturnValue({
      ...defaultSyncState(),
      lastResult: {
        checked: true,
        identical: false,
        pushed: 1,
        rejected: 2,
        pushConflicts: 1,
        pushIssues: [],
        pulled: 3,
        conflicts: [],
      },
    });

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("云端拒绝 2 条");
    expect(html).toContain("云端冲突 1 条");
  });

  it("shows failed push outcome details instead of only aggregate counts", () => {
    useSyncContextMock.mockReturnValue({
      ...defaultSyncState(),
      lastResult: {
        checked: true,
        identical: false,
        pushed: 1,
        rejected: 0,
        pushConflicts: 1,
        pulled: 0,
        conflicts: [],
        pushIssues: [
          {
            tableName: "time_entries",
            recordId: "entry-conflict",
            action: "create",
            status: "conflict",
            reasonCode: "overlap",
            message: "entry overlaps existing entry server-entry",
            incomingTimestamp: "2026-05-08T09:30:00",
          },
        ],
      },
    });

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("time_entries/entry-conflict");
    expect(html).toContain("overlap");
    expect(html).toContain("entry overlaps existing entry server-entry");
    expect(html).toContain('data-tone="warn"');
  });

  it("shows a clock skew warning when local and server time differ too much", () => {
    localStorage.setItem("timedata_clock_skew_ms", "90000");

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("本设备时钟与服务器相差约 90 秒");
    expect(html).toContain("可能导致同步冲突误判");
  });

  it("shows no-op sync text when local and cloud data already match", () => {
    useSyncContextMock.mockReturnValue({
      ...defaultSyncState(),
      lastResult: {
        checked: true,
        identical: true,
        pushed: 0,
        rejected: 0,
        pushConflicts: 0,
        pushIssues: [],
        pulled: 0,
        conflicts: [],
      },
    });

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("本地与云端数据一致，无需同步。");
  });

  it("lastResult 为空但有待裁决时仍显示持久提示（信号不随同步周期消失）", () => {
    useSyncContextMock.mockReturnValue({
      ...defaultSyncState(),
      lastResult: null as unknown as ReturnType<typeof defaultSyncState>["lastResult"],
      pendingArbitrations: [
        {
          tableName: "time_entries",
          recordId: "entry-offline",
          rejectedAt: "2026-08-19T12:00:00.000Z",
          action: "create",
          payloadJson: "{}",
          syncLogIds: ["log-1"],
          disposition: "pending",
        } as never,
      ],
    });

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("有 1 条本地写入被云端拦下");
    expect(html).toContain("time_entries/entry-offline");
    expect(html).toContain('data-tone="warn"');
  });

  it("pushIssues 为空数组但有待裁决时仍显示持久提示", () => {
    useSyncContextMock.mockReturnValue({
      ...defaultSyncState(),
      lastResult: {
        checked: true,
        identical: false,
        pushed: 0,
        rejected: 0,
        pushConflicts: 0,
        pushIssues: [],
        pulled: 0,
        conflicts: [],
      },
      pendingArbitrations: [
        {
          tableName: "categories",
          recordId: "cat-1",
          rejectedAt: "2026-08-20T00:00:00.000Z",
          action: "delete",
          payloadJson: "{}",
          syncLogIds: ["log-2"],
          disposition: "pending",
        } as never,
      ],
    });

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));

    expect(html).toContain("有 1 条本地写入被云端拦下");
    expect(html).toContain("categories/cat-1");
  });
});

describe("getServerConnectionState", () => {
  it("apiUrl 为空时灰点未配置", () => {
    expect(getServerConnectionState("", "disconnected", true)).toEqual({ color: "gray", subtitle: "未配置服务器" });
  });
  it("connected 时绿灯已连接", () => {
    expect(getServerConnectionState("https://example.com", "connected", true)).toEqual({
      color: "green",
      subtitle: "服务器已连接",
    });
  });
  it("disconnected 时红灯未连接", () => {
    expect(getServerConnectionState("https://example.com", "disconnected", true)).toEqual({
      color: "red",
      subtitle: "服务器未连接",
    });
  });
  it("connecting 时黄灯正在连接", () => {
    expect(getServerConnectionState("https://example.com", "connecting", true)).toEqual({
      color: "yellow",
      subtitle: "正在连接服务器",
    });
  });

  // 2026-08-03 事故闸：云同步开关关掉后 SyncContext 直接把 connection 钉成 disconnected 且根本不建流，
  // 状态点却报红「服务器未连接」——与服务器真挂掉无法区分，害人一路往服务端排查。关闭是主动选择，不是故障。
  it("云同步关闭时灰点云同步已关闭，不报红", () => {
    expect(getServerConnectionState("https://example.com", "disconnected", false)).toEqual({
      color: "gray",
      subtitle: "云同步已关闭",
    });
  });
  it("云同步关闭优先于连接态：残留 connected 也显示已关闭", () => {
    expect(getServerConnectionState("https://example.com", "connected", false)).toEqual({
      color: "gray",
      subtitle: "云同步已关闭",
    });
  });
  it("apiUrl 为空时未配置优先于云同步已关闭", () => {
    expect(getServerConnectionState("", "disconnected", false)).toEqual({
      color: "gray",
      subtitle: "未配置服务器",
    });
  });
});

describe("移动端更新入口按平台显示", () => {
  beforeEach(() => {
    useSyncContextMock.mockReturnValue(defaultSyncState());
  });

  it("android 壳显示「APK 更新」，不显示 IPA 行", () => {
    getPlatformMock.mockReturnValue("android");
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));
    expect(html).toContain("APK 更新");
    expect(html).not.toContain("IPA 更新");
  });

  it("ios 壳显示「IPA 更新」，不显示 APK 行", () => {
    getPlatformMock.mockReturnValue("ios");
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SettingsPage)));
    expect(html).toContain("IPA 更新");
    expect(html).not.toContain("APK 更新");
  });
});
