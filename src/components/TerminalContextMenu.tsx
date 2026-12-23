import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AppWindow,
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Columns2,
  Copy,
  Eraser,
  ExternalLink,
  FileText,
  RotateCcw,
  Rows2,
  Search,
  Sparkles,
  TextSelect,
  X,
} from "lucide-react";

interface TerminalContextMenuProps {
  x: number;
  y: number;
  hasSelection: boolean;
  tuiMouseSelection: boolean;
  isSplit?: boolean;
  onCopy: () => void;
  onPaste: () => void;
  onEnhanceInAi: () => void;
  onCopyVisibleScreen: () => void;
  onSelectAll: () => void;
  onToggleTuiMouseSelection: () => void;
  onFind: () => void;
  onSplitRight: () => void;
  onSplitDown: () => void;
  onSwapWithNextPane?: () => void;
  onMovePaneToNewTab?: () => void;
  onMovePaneToFloat?: () => void;
  onClearTerminal: () => void;
  onResetPane: () => void;
  onClosePane: () => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

export const TerminalContextMenu: React.FC<TerminalContextMenuProps> = ({
  x,
  y,
  hasSelection,
  tuiMouseSelection,
  isSplit = false,
  onCopy,
  onPaste,
  onEnhanceInAi,
  onCopyVisibleScreen,
  onSelectAll,
  onToggleTuiMouseSelection,
  onFind,
  onSplitRight,
  onSplitDown,
  onSwapWithNextPane,
  onMovePaneToNewTab,
  onMovePaneToFloat,
  onClearTerminal,
  onResetPane,
  onClosePane,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(
      VIEWPORT_MARGIN,
      window.innerWidth - rect.width - VIEWPORT_MARGIN
    );
    const maxTop = Math.max(
      VIEWPORT_MARGIN,
      window.innerHeight - rect.height - VIEWPORT_MARGIN
    );
    setPos({
      left: Math.min(Math.max(VIEWPORT_MARGIN, x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_MARGIN, y), maxTop),
    });
  }, [x, y]);

  useEffect(() => {
    menuRef.current?.focus();

    const handleOutsideMouseDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const handleDismiss = () => onClose();

    document.addEventListener("mousedown", handleOutsideMouseDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener("resize", handleDismiss);

    return () => {
      document.removeEventListener("mousedown", handleOutsideMouseDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener("resize", handleDismiss);
    };
  }, [onClose]);

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        ".terminal-ctx-item:not([disabled])"
      ) ?? []
    );
    if (items.length === 0) return;
    e.preventDefault();
    const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Home") {
      items[0].focus();
    } else if (e.key === "End") {
      items[items.length - 1].focus();
    } else if (e.key === "ArrowDown") {
      items[(currentIdx + 1) % items.length].focus();
    } else if (e.key === "ArrowUp") {
      items[(currentIdx - 1 + items.length) % items.length].focus();
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      className="terminal-ctx-menu"
      role="menu"
      aria-label="Terminal context menu"
      tabIndex={-1}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onKeyDown={handleMenuKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        disabled={!hasSelection}
        onClick={onCopy}
      >
        <Copy size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Copy</span>
        <span className="terminal-ctx-shortcut">Ctrl+Shift+C</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onPaste}
      >
        <ClipboardPaste size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Paste</span>
        <span className="terminal-ctx-shortcut">Ctrl+Shift+V</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        disabled={!hasSelection}
        onClick={onEnhanceInAi}
      >
        <Sparkles size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Enhance in AI…</span>
        <span className="terminal-ctx-shortcut">Alt+A</span>
      </button>

      <div className="terminal-ctx-divider" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onCopyVisibleScreen}
      >
        <FileText size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Copy Visible Screen</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onSelectAll}
      >
        <TextSelect size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Select All</span>
      </button>

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={tuiMouseSelection}
        className="terminal-ctx-item"
        onClick={onToggleTuiMouseSelection}
      >
        <span className="terminal-ctx-icon" aria-hidden="true">
          {tuiMouseSelection ? <Check size={15} /> : null}
        </span>
        <span className="terminal-ctx-label">Mouse Selection in CLI Apps</span>
      </button>

      <div className="terminal-ctx-divider" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onFind}
      >
        <Search size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Find in Terminal…</span>
        <span className="terminal-ctx-shortcut">Ctrl+Shift+F</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onSplitRight}
      >
        <Columns2 size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Split Right</span>
        <span className="terminal-ctx-shortcut">Alt+N</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onSplitDown}
      >
        <Rows2 size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Split Down</span>
        <span className="terminal-ctx-shortcut">Alt+Shift+N</span>
      </button>

      {isSplit && onSwapWithNextPane && (
        <button
          type="button"
          role="menuitem"
          className="terminal-ctx-item"
          onClick={onSwapWithNextPane}
        >
          <ArrowLeftRight size={15} className="terminal-ctx-icon" aria-hidden="true" />
          <span className="terminal-ctx-label">Swap with Next Pane</span>
        </button>
      )}

      {isSplit && onMovePaneToNewTab && (
        <button
          type="button"
          role="menuitem"
          className="terminal-ctx-item"
          onClick={onMovePaneToNewTab}
        >
          <ExternalLink size={15} className="terminal-ctx-icon" aria-hidden="true" />
          <span className="terminal-ctx-label">Move Pane to New Tab</span>
        </button>
      )}

      {onMovePaneToFloat && (
        <button
          type="button"
          role="menuitem"
          className="terminal-ctx-item"
          onClick={onMovePaneToFloat}
        >
          <AppWindow size={15} className="terminal-ctx-icon" aria-hidden="true" />
          <span className="terminal-ctx-label">Move Pane to Floating</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onClearTerminal}
      >
        <Eraser size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Clear Terminal</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item"
        onClick={onResetPane}
      >
        <RotateCcw size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Force Reset Pane</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="terminal-ctx-item is-danger"
        onClick={onClosePane}
      >
        <X size={15} className="terminal-ctx-icon" aria-hidden="true" />
        <span className="terminal-ctx-label">Close Pane</span>
        <span className="terminal-ctx-shortcut">Alt+W</span>
      </button>
    </div>,
    document.body
  );
};
