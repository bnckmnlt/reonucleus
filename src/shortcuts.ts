import type { AppConfig } from "./types";

export type ShortcutActionId =
  | "new_tab"
  | "split_pane"
  | "close_pane"
  | "focus_prev_pane"
  | "focus_next_pane"
  | "toggle_floating"
  | "sessions"
  | "lock_mode"
  | "ai_bar"
  | "history"
  | "search_terminal"
  | "settings"
  | "zoxide"
  | "dirs"
  | "files";

export const DEFAULT_SHORTCUTS: Record<ShortcutActionId, string> = {
  new_tab: "Alt+T",
  split_pane: "Alt+N",
  close_pane: "Alt+W",
  focus_prev_pane: "Alt+H",
  focus_next_pane: "Alt+L",
  toggle_floating: "Alt+F",
  sessions: "Ctrl+Shift+O",
  lock_mode: "Ctrl+G",
  ai_bar: "Alt+A",
  history: "Ctrl+R",
  search_terminal: "Ctrl+Shift+F",
  settings: "Alt+,",
  zoxide: "Alt+Z",
  dirs: "Alt+C",
  files: "Ctrl+T",
};

export function getShortcut(config: AppConfig, id: ShortcutActionId): string {
  return config.shortcuts?.[id] || DEFAULT_SHORTCUTS[id];
}

const CODE_KEY_MAP: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Space: "Space",
};

function normalizeEventKey(e: KeyboardEvent): string | null {
  if (
    e.key === "Control" ||
    e.key === "Alt" ||
    e.key === "Shift" ||
    e.key === "Meta"
  ) {
    return null;
  }
  if (e.code.startsWith("Key") && e.code.length === 4) {
    return e.code.slice(3).toUpperCase();
  }
  if (e.code.startsWith("Digit") && e.code.length === 6) {
    return e.code.slice(5);
  }
  if (CODE_KEY_MAP[e.code]) {
    return CODE_KEY_MAP[e.code];
  }
  if (/^F([1-9]|1[0-2])$/.test(e.key)) {
    return e.key;
  }
  if (e.key.length === 1) {
    return e.key.toUpperCase();
  }
  return e.key;
}

export function formatKeyEvent(e: KeyboardEvent): string | null {
  const key = normalizeEventKey(e);
  if (!key) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

export function matchesShortcut(e: KeyboardEvent, combo: string): boolean {
  if (!combo) return false;
  const formatted = formatKeyEvent(e);
  if (!formatted) return false;
  return formatted.toLowerCase() === combo.trim().toLowerCase();
}
