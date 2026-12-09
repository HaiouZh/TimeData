import { useEffect, useRef } from "react";
import type { ConvertTarget } from "./convertToTask.js";

export interface ConvertTargetPickerProps {
  /** 与 QuickNoteActionMenu 同一套视口钳位。 */
  x: number;
  y: number;
  defaultLabel: "收件箱" | "今天";
  /** 进行中的项目，调用方按 title 排好序。 */
  projects: { id: string; title: string }[];
  onPick: (target: ConvertTarget) => void;
  onClose: () => void;
}

const PICKER_WIDTH = 200;
const ITEM_HEIGHT = 40;
const PADDING = 16;
/** 项目多时内部滚动，菜单本身最多占视口高度减去上下各 8px 的留白。 */
const VIEWPORT_MARGIN = 8;

const itemClass = "block w-full truncate px-4 py-2 text-left td-text-label text-ink hover:bg-surface-hover";

export default function ConvertTargetPicker({ x, y, defaultLabel, projects, onPick, onClose }: ConvertTargetPickerProps) {
  const viewportWidth = typeof window === "undefined" ? 360 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 640 : window.innerHeight;
  const maxHeight = viewportHeight - VIEWPORT_MARGIN * 2;
  const naturalHeight = (projects.length + 1) * ITEM_HEIGHT + PADDING + (projects.length > 0 ? 28 : 0);
  const height = Math.min(naturalHeight, maxHeight);
  const left = Math.max(VIEWPORT_MARGIN, Math.min(x, viewportWidth - PICKER_WIDTH - VIEWPORT_MARGIN));
  const top = Math.max(VIEWPORT_MARGIN, Math.min(y, viewportHeight - height - VIEWPORT_MARGIN));

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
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

  function pick(target: ConvertTarget) {
    onPick(target);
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
        aria-label="转任务到"
        className="absolute overflow-y-auto rounded-ctl border border-border bg-surface-elevated py-1 shadow-elev2"
        style={{ left, top, width: PICKER_WIDTH, maxHeight }}
        onClick={(event) => event.stopPropagation()}
      >
        <button type="button" role="menuitem" onClick={() => pick({ kind: "default" })} className={itemClass}>
          {defaultLabel}
        </button>
        {projects.length > 0 && <p className="px-4 pb-1 pt-2 td-text-label text-ink-3">项目</p>}
        {projects.map((project) => (
          <button
            key={project.id}
            type="button"
            role="menuitem"
            onClick={() => pick({ kind: "project", goalId: project.id })}
            className={itemClass}
          >
            {project.title}
          </button>
        ))}
      </div>
    </div>
  );
}
