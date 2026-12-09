import { MagnifyingGlass, Plus, Tag, X } from "@phosphor-icons/react";
import {
  type FormEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type Ref,
  useCallback,
  useRef,
  useState,
} from "react";
import { Icon } from "../../components/Icon.js";
import { KeyboardDock } from "../../components/KeyboardDock.js";
import { focusOnPointerDown } from "../../lib/fastFocus.js";
import { useTodoDefaultDestination } from "../../lib/settings/todoDefaultDestinationSetting.js";
import { addTask } from "../../lib/tasks.js";
import { countFeature } from "../../lib/usage/featureUsage.js";
import { TagFilterPanel } from "./TagFilterPanel.js";

export interface TodoComposerProps {
  tags: { tag: string; count: number }[];
  composerText: string;
  onComposerTextChange: (v: string) => void;
  filterOpen: boolean;
  onToggleFilterOpen: () => void;
  includeTags: string[];
  excludeTags: string[];
  tagMode: "and" | "or";
  notMode: boolean;
  onToggleTag: (tag: string) => void;
  onToggleMode: () => void;
  onToggleNotMode: () => void;
  onClear: () => void;
  hiddenByScroll: boolean;
  formRef?: Ref<HTMLFormElement>;
}

export function TodoComposer({
  tags,
  composerText,
  onComposerTextChange,
  filterOpen,
  onToggleFilterOpen,
  includeTags,
  excludeTags,
  tagMode,
  notMode,
  onToggleTag,
  onToggleMode,
  onToggleNotMode,
  onClear,
  hiddenByScroll,
  formRef,
}: TodoComposerProps) {
  const destination = useTodoDefaultDestination();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 默认是搜索：底栏打字只过滤、永不建任务；点「+」才进入新建模式（workbench-slim 入口收口）。
  // 新建框的文字留在本组件，不经 composerText——那是 TodoPage 的搜索词，混用会让新建时列表被过滤。
  const [mode, setMode] = useState<"search" | "create">("search");
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // 定位/抬升/运动全在 KeyboardDock；这里只把外部量高用的 formRef 接到驻坞元素上。
  const setFormRef = useCallback(
    (el: HTMLElement | null) => {
      const form = el as HTMLFormElement | null;
      if (typeof formRef === "function") formRef(form);
      else if (formRef) (formRef as MutableRefObject<HTMLFormElement | null>).current = form;
    },
    [formRef],
  );

  const hasTags = tags.length > 0;
  const creating = mode === "create";
  const searching = !creating && !filterOpen && composerText.trim() !== "";

  function enterCreate() {
    countFeature("todo.createMode");
    onComposerTextChange("");
    setDraft("");
    setMode("create");
    inputRef.current?.focus();
  }

  function changeSearch(value: string) {
    // 从空到有字算发起一次搜索；逐字输入不重复计。
    if (composerText.trim() === "" && value.trim() !== "") countFeature("todo.search");
    onComposerTextChange(value);
  }

  function exitCreate() {
    setDraft("");
    setMode("search");
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (creating && event.key === "Escape") {
      event.preventDefault();
      exitCreate();
    }
  }

  async function submit(event: FormEvent<HTMLElement>) {
    event.preventDefault();
    if (!creating || !draft.trim() || saving) return;
    // 提交即清空：连续录入时写库那几毫秒里接着打的下一条不能被「写完再清空」抹掉。
    const title = draft;
    setDraft("");
    setSaving(true);
    setError(null);
    try {
      await addTask({ title, toInbox: destination === "inbox", tags: includeTags });
      countFeature("todo.create");
    } catch (err) {
      // 失败把原文放回，但不覆盖已经开始打的新内容。
      setDraft((current) => (current === "" ? title : current));
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const leftButton = filterOpen ? (
    <button
      type="button"
      aria-label="收起标签筛选"
      onClick={onToggleFilterOpen}
      className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-ctl border border-border bg-accent text-page"
    >
      <Icon icon={Tag} size={18} />
    </button>
  ) : searching ? (
    <button
      type="button"
      aria-label="搜索中"
      title="按标题实时搜索中"
      disabled
      className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-ctl border border-border bg-surface text-ink-2"
    >
      <Icon icon={MagnifyingGlass} size={18} />
    </button>
  ) : (
    <button
      type="button"
      aria-label="展开标签筛选"
      disabled={!hasTags}
      onClick={onToggleFilterOpen}
      className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-ctl border border-border bg-surface text-ink-2 hover:text-ink disabled:opacity-40"
    >
      <Icon icon={Tag} size={18} />
    </button>
  );

  return (
    <KeyboardDock
      as="form"
      dockRef={setFormRef}
      onSubmit={submit}
      hiddenByScroll={hiddenByScroll}
      // 实心底：backdrop-blur 与 transform 位移动画同帧是移动端掉帧经典组合（TG 输入条也是
      // 实心的）。定位 / 抬升 / 运动曲线 / zIndex 全在 KeyboardDock，这里只有内容外观。
      className="border-t border-border bg-page p-2 sm:p-3"
    >
      <div className="mx-auto w-full max-w-2xl space-y-2 lg:max-w-none">
        <div className="flex items-start gap-2">
          {leftButton}
          {filterOpen ? (
            <TagFilterPanel
              tags={tags}
              includeTags={includeTags}
              excludeTags={excludeTags}
              tagMode={tagMode}
              notMode={notMode}
              onToggleTag={onToggleTag}
              onToggleMode={onToggleMode}
              onToggleNotMode={onToggleNotMode}
              onClear={onClear}
            />
          ) : (
            <>
              <div className="relative min-w-0 flex-1">
                <input
                  ref={inputRef}
                  value={creating ? draft : composerText}
                  onChange={(event) =>
                    creating ? setDraft(event.currentTarget.value) : changeSearch(event.currentTarget.value)
                  }
                  onKeyDown={onInputKeyDown}
                  onPointerDown={focusOnPointerDown}
                  placeholder={creating ? "新任务…" : "搜索任务…"}
                  className="min-h-11 w-full rounded-ctl border border-border bg-surface px-3 pr-9 text-ink outline-none focus:border-accent"
                />
                {creating ? (
                  <button
                    type="button"
                    aria-label="退出新建"
                    onClick={exitCreate}
                    className="absolute inset-y-0 right-1 my-auto flex h-7 w-7 items-center justify-center rounded-ctl text-ink-3 hover:text-ink"
                  >
                    <Icon icon={X} size={16} />
                  </button>
                ) : (
                  composerText && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => onComposerTextChange("")}
                      className="absolute inset-y-0 right-1 my-auto flex h-7 w-7 items-center justify-center rounded-ctl text-ink-3 hover:text-ink"
                    >
                      <Icon icon={X} size={16} />
                    </button>
                  )
                )}
              </div>
              {creating ? (
                <button
                  type="submit"
                  disabled={saving || !draft.trim()}
                  className="min-h-11 shrink-0 rounded-ctl bg-accent px-4 td-text-label font-medium text-page disabled:opacity-60"
                >
                  添加
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="新建任务"
                  onClick={enterCreate}
                  className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-ctl bg-accent text-page"
                >
                  <Icon icon={Plus} size={18} />
                </button>
              )}
            </>
          )}
        </div>
        {error && <p className="td-text-label text-danger">{error}</p>}
      </div>
    </KeyboardDock>
  );
}
