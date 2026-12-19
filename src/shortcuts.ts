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

export const SHORTCUT_ACTION_IDS: readonly ShortcutActionId[] = [
  "new_tab",
  "split_pane",
  "close_pane",
  "focus_prev_pane",
  "focus_next_pane",
  "toggle_floating",
  "sessions",
  "lock_mode",
  "ai_bar",
  "history",
  "search_terminal",
  "settings",
  "zoxide",
  "dirs",
  "files",
] as const;

export const MAX_SHORTCUTS_IMPORT_BYTES = 65_536;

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

const SHORTCUT_ACTION_SET = new Set<string>(SHORTCUT_ACTION_IDS);

const CANONICAL_MODIFIERS = ["Ctrl", "Alt", "Shift", "Meta"] as const;
const MODIFIER_LOOKUP: Record<string, (typeof CANONICAL_MODIFIERS)[number]> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  super: "Meta",
  win: "Meta",
  windows: "Meta",
};

const ALLOWED_PUNCTUATION_KEYS = new Set([
  ",",
  ".",
  "/",
  "\\",
  "[",
  "]",
  "-",
  "=",
  ";",
  "'",
  "`",
]);

const NAMED_KEY_LOOKUP: Record<string, string> = {
  space: "Space",
  tab: "Tab",
  enter: "Enter",
  return: "Enter",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  arrowup: "ArrowUp",
  up: "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  arrowright: "ArrowRight",
  right: "ArrowRight",
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeShortcutCombo(
  actionId: string,
  raw: string
): string | null {
  if (!SHORTCUT_ACTION_SET.has(actionId)) return null;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 32) {
    return null;
  }
  if (/[^\x20-\x7e]/.test(raw)) return null;

  const parts = raw.split("+").map((p) => p.trim());
  if (parts.length === 0 || parts.some((p) => p.length === 0)) return null;

  const seenMods = new Set<(typeof CANONICAL_MODIFIERS)[number]>();
  let keyToken: string | null = null;
  let isFnKey = false;

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (Object.hasOwn(MODIFIER_LOOKUP, lower)) {
      const mod = MODIFIER_LOOKUP[lower];
      if (seenMods.has(mod)) return null;
      seenMods.add(mod);
      continue;
    }

    if (keyToken !== null) return null;

    if (/^[a-zA-Z0-9]$/.test(part)) {
      keyToken = part.toUpperCase();
    } else if (/^f([1-9]|1[0-2])$/i.test(part)) {
      keyToken = part.toUpperCase();
      isFnKey = true;
    } else if (ALLOWED_PUNCTUATION_KEYS.has(part)) {
      keyToken = part;
    } else if (Object.hasOwn(NAMED_KEY_LOOKUP, lower)) {
      keyToken = NAMED_KEY_LOOKUP[lower];
    } else {
      return null;
    }
  }

  if (!keyToken) return null;

  const hasCtrl = seenMods.has("Ctrl");
  const hasAlt = seenMods.has("Alt");
  const hasMeta = seenMods.has("Meta");
  if (!hasCtrl && !hasAlt && !hasMeta && !isFnKey) return null;

  const ordered: string[] = [];
  for (const mod of CANONICAL_MODIFIERS) {
    if (seenMods.has(mod)) ordered.push(mod);
  }
  ordered.push(keyToken);
  const normalized = ordered.join("+");

  if (normalized === "Ctrl+Alt+Shift+Q") return null;
  if (actionId === "sessions" && normalized === "Ctrl+O") return null;

  return normalized;
}

export function buildShortcutsExportJson(
  config: AppConfig,
  appVersion: string
): string {
  const shortcuts: Record<string, string> = {};
  for (const id of SHORTCUT_ACTION_IDS) {
    shortcuts[id] = getShortcut(config, id);
  }
  return JSON.stringify(
    {
      schema: "reonucleus.shortcuts",
      version: 1,
      app_version: appVersion,
      exported_at: new Date().toISOString(),
      shortcuts,
    },
    null,
    2
  );
}

export function parseShortcutsImportJson(rawText: string): {
  overrides: Record<string, string>;
  importedCount: number;
  skippedCount: number;
} {
  if (
    typeof rawText !== "string" ||
    rawText.length > MAX_SHORTCUTS_IMPORT_BYTES ||
    new TextEncoder().encode(rawText).length > MAX_SHORTCUTS_IMPORT_BYTES
  ) {
    throw new Error("Shortcuts file exceeds the 64 KB size limit.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON file. Choose a valid shortcuts export.");
  }

  if (!isPlainObject(parsed)) {
    throw new Error("Invalid shortcuts file: expected a JSON object.");
  }

  if ("schema" in parsed) {
    if (parsed.schema !== "reonucleus.shortcuts" || parsed.version !== 1) {
      throw new Error("Unsupported shortcuts file schema or version.");
    }
  }

  const source = isPlainObject(parsed.shortcuts)
    ? parsed.shortcuts
    : !("schema" in parsed)
      ? parsed
      : null;

  if (!source) {
    throw new Error("Invalid shortcuts file: missing shortcuts map.");
  }

  const overrides: Record<string, string> = {};
  let importedCount = 0;
  let skippedCount = 0;

  for (const [key, value] of Object.entries(source)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    if (typeof value !== "string") {
      skippedCount += 1;
      continue;
    }
    const normalized = normalizeShortcutCombo(key, value);
    if (!normalized) {
      skippedCount += 1;
      continue;
    }
    importedCount += 1;
    const actionId = key as ShortcutActionId;
    if (normalized !== DEFAULT_SHORTCUTS[actionId]) {
      overrides[actionId] = normalized;
    }
  }

  if (importedCount === 0) {
    throw new Error("No valid Reonucleus shortcuts found in file.");
  }

  return { overrides, importedCount, skippedCount };
}
