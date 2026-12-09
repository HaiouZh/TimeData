import { useEffect, useRef } from "react";

export interface QuickNoteActionMenuProps {
  x: number;
  y: number;
  pinned: boolean;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** 不传就没有「选择」项：搜索态进多选会自动退出搜索，那里不提供它。 */
  onSelect?: () => void;
  /** 不传就没有「转任务…」项。 */
  onConvert?: () => void;
  onTogglePin: () => void;
  onClose: () => void;
}

const MENU_WIDTH = 140;
/** 单项高度（py-2 + td-text-label 行高）+ 容器 py-1，用来算菜单总高做视口内钳位。 */
const MENU_ITEM_HEIGHT = 40;
const MENU_PADDING = 16;

export default function QuickNoteActionMenu({
  x,
  y,
  pinned,
  onCopy,
  onEdit,
  onDelete,
  onSelect,
  onConvert,
  onTogglePin,
  onClose,
}: QuickNoteActionMenuProps) {
  const viewportWidth = typeof window === "undefined" ? 360 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 640 : window.innerHeight;
  const itemCount = 4 + (onSelect ? 1 : 0) + (onConvert ? 1 : 0);
  const menuHeight = itemCount * MENU_ITEM_HEIGHT + MENU_PADDING;
  const left = Math.max(8, Math.min(x, viewportWidth - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(y, viewportHeight - menuHeight - 8));

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // 打开时把焦点移入菜单首项，Escape 关闭；关闭由父组件卸载本组件完成。
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function run(action: () => void) {
    action();
    onClose();
  }

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-[var(--z-modal)]"
      onClick={onClose}
      onContextMenu={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div
        ref={menuRef}
        role="menu"
        aria-label="速记操作"
        className="quick-note-action-menu absolute overflow-hidden rounded-ctl border border-border bg-surface-elevated py-1 shadow-elev2"
        style={{ left, top }}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onCopy)}
          className="block w-full px-4 py-2 text-left td-text-label text-ink hover:bg-surface-hover"
        >
          复制
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onEdit)}
          className="block w-full px-4 py-2 text-left td-text-label text-ink hover:bg-surface-hover"
        >
          编辑
        </button>
        {onConvert && (
          <button
            type="button"
            role="menuitem"
            onClick={() => run(onConvert)}
            className="block w-full px-4 py-2 text-left td-text-label text-ink hover:bg-surface-hover"
          >
            转任务…
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onTogglePin)}
          className="block w-full px-4 py-2 text-left td-text-label text-ink hover:bg-surface-hover"
        >
          {pinned ? "取消置顶" : "置顶"}
        </button>
        {onSelect && (
          <button
            type="button"
            role="menuitem"
            onClick={() => run(onSelect)}
            className="block w-full px-4 py-2 text-left td-text-label text-ink hover:bg-surface-hover"
          >
            选择
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onDelete)}
          className="block w-full px-4 py-2 text-left td-text-label text-danger hover:bg-danger/15"
        >
          删除
        </button>
      </div>
    </div>
  );
}
