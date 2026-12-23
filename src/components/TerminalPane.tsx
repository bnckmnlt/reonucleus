import React, { useEffect, useRef } from "react";
import { Terminal, type IBufferRange, type ILink } from "@xterm/xterm";
import { CanvasAddon } from "@xterm/addon-canvas";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import {
  resolveTerminalFontFamily,
  resolveXtermTheme,
} from "../themes";
import { UNICODE_15_PROVIDER } from "../unicode15";
import {
  accumulateWheelLines,
  computeRefreshTimings,
  diffRowRangeByHash,
  extractTerminalLinksFromLine,
  isAiCliLaunchCommand,
  isAiCliTitle,
  sanitizeCliCopyTextJs,
  scanSyncOutputState,
  selectionHasAiCliMarkersJs,
  type RawBufferLineLike,
} from "../treeUtils";
import {
  isTauriRuntime,
  onFileDrop,
  openTerminalLink,
  ptyCopyText,
  ptyPaste,
  ptyResize,
  ptyRestart,
  ptySpawn,
  ptyWrite,
  readTextFromClipboard,
  saveClipboardImage,
} from "../tauriBridge";
import type { AppConfig } from "../types";

interface PaneSelectionState {
  isPointerSelecting: boolean;
  hasDragged: boolean;
  downClientX: number;
  downClientY: number;
  lastClientX: number;
  lastClientY: number;
  retainedText: string;
  lastRange: { col: number; row: number; length: number } | null;
  tuiPrefixLines: string[];
  tuiSuffixLines: string[];
  tuiAnchor: { col: number; row: number; direction: "down" | "up" | null } | null;
  pendingTuiBeforeLines: string[] | null;
  pendingTuiScrollDir: number;
  tuiBoundaryDir: number;
}

interface RegisteredTerminal {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  canvas: CanvasAddon | null;
  sel: PaneSelectionState;
  title: string;
  launchedAiCli: boolean;
  hasSearchSelection: boolean;
}

type XtermInternal = {
  _core?: {
    _selectionService?: {
      _model?: {
        selectionStart?: [number, number];
        selectionEnd?: [number, number];
      };
      refresh?: (isNew?: boolean) => void;
    };
    coreMouseService?: {
      activeEncoding?: string;
    };
    linkifier?: {
      currentLink?: {
        link?: {
          text?: string;
          range?: IBufferRange;
        };
      };
    };
    _oscLinkService?: {
      getLinkData?: (linkId: number) => { uri?: string } | undefined;
    };
  };
};

function createSelectionState(): PaneSelectionState {
  return {
    isPointerSelecting: false,
    hasDragged: false,
    downClientX: 0,
    downClientY: 0,
    lastClientX: 0,
    lastClientY: 0,
    retainedText: "",
    lastRange: null,
    tuiPrefixLines: [],
    tuiSuffixLines: [],
    tuiAnchor: null,
    pendingTuiBeforeLines: null,
    pendingTuiScrollDir: 0,
    tuiBoundaryDir: 0,
  };
}

function clearRetainedSelection(sel: PaneSelectionState): void {
  sel.retainedText = "";
  sel.lastRange = null;
  sel.tuiPrefixLines = [];
  sel.tuiSuffixLines = [];
  sel.tuiAnchor = null;
  sel.pendingTuiBeforeLines = null;
  sel.pendingTuiScrollDir = 0;
  sel.tuiBoundaryDir = 0;
}

function recordSelectionRange(entry: RegisteredTerminal): void {
  const pos = entry.term.getSelectionPosition();
  if (!pos) return;
  const length =
    (pos.end.y - pos.start.y) * entry.term.cols + (pos.end.x - pos.start.x);
  if (length > 0) {
    entry.sel.lastRange = { col: pos.start.x, row: pos.start.y, length };
  }
}

function composeSelectionText(entry: RegisteredTerminal): string {
  const live = entry.term.getSelection();
  const { tuiPrefixLines, tuiSuffixLines } = entry.sel;
  const combined =
    tuiPrefixLines.length > 0 || tuiSuffixLines.length > 0
      ? [...tuiPrefixLines, ...(live ? [live] : []), ...tuiSuffixLines].join("\n")
      : live;
  if (combined) {
    entry.sel.retainedText = combined;
    return combined;
  }
  return entry.sel.retainedText;
}

const terminalRegistry = new Map<string, RegisteredTerminal>();
const pendingWrites = new Map<string, string[]>();
const pendingWriteBytes = new Map<string, number>();
const paneVisible = new Map<string, boolean>();
const syncHoldSince = new Map<string, number>();
const syncTail = new Map<string, string>();
const syncActive = new Map<string, boolean>();
const lastHeavyFlushAt = new Map<string, number>();
let writeFlushRafId: number | null = null;
let syncFallbackTimerId: number | null = null;
let heavyPaceTimerId: number | null = null;
let hiddenFlushTimerId: number | null = null;
let syncMaxHoldMs = computeRefreshTimings(60).syncMaxHoldMs;
const SYNC_MAX_HOLD_BYTES = 262_144;
// Pace heavy (> 2 KB) TUI full-screen bursts to ~60fps (15ms) so 120–360 Hz displays never
// starve input events or burn CPU on back-to-back partial TUI redraws; small (< 2 KB) echoes stay 0-wait.
const HEAVY_BURST_MIN_BYTES = 2_048;
const HEAVY_BURST_MIN_INTERVAL_MS = 15;
const HIDDEN_FLUSH_DELAY_MS = 120;
const HIDDEN_FLUSH_MAX_BYTES = 131_072;

export function setDisplayRefreshRate(hz: number): void {
  syncMaxHoldMs = computeRefreshTimings(hz).syncMaxHoldMs;
}

function flushPendingWrites(includeHidden = false): void {
  if (writeFlushRafId !== null) {
    window.cancelAnimationFrame(writeFlushRafId);
    writeFlushRafId = null;
  }
  if (includeHidden && hiddenFlushTimerId !== null) {
    window.clearTimeout(hiddenFlushTimerId);
    hiddenFlushTimerId = null;
  }
  if (syncFallbackTimerId !== null) {
    window.clearTimeout(syncFallbackTimerId);
    syncFallbackTimerId = null;
  }
  if (heavyPaceTimerId !== null) {
    window.clearTimeout(heavyPaceTimerId);
    heavyPaceTimerId = null;
  }
  const now = performance.now();
  let minRemainMs: number | null = null;
  let minPaceRemainMs: number | null = null;
  let hasHiddenSyncHold = false;
  let needsHiddenFlush = false;
  for (const [id, chunks] of pendingWrites) {
    if (chunks.length === 0) {
      pendingWrites.delete(id);
      pendingWriteBytes.delete(id);
      syncHoldSince.delete(id);
      continue;
    }
    const isVisible = paneVisible.get(id) !== false;
    const bytes = pendingWriteBytes.get(id) ?? chunks.reduce((sum, c) => sum + c.length, 0);
    if (!includeHidden && !isVisible && bytes < HIDDEN_FLUSH_MAX_BYTES) {
      needsHiddenFlush = true;
      continue;
    }
    // Hold open DEC Mode 2026 synchronized frames briefly so TUIs update atomically without tearing.
    if (syncActive.get(id)) {
      const started = syncHoldSince.get(id) ?? now;
      if (!syncHoldSince.has(id)) {
        syncHoldSince.set(id, now);
      }
      const elapsed = now - started;
      if (elapsed < syncMaxHoldMs && bytes < SYNC_MAX_HOLD_BYTES) {
        if (!isVisible) hasHiddenSyncHold = true;
        const remain = Math.max(1, Math.ceil(syncMaxHoldMs - elapsed));
        minRemainMs = minRemainMs === null ? remain : Math.min(minRemainMs, remain);
        continue;
      }
      // Reset syncActive on timeout so an unclosed frame never stalls later echoes.
      syncActive.set(id, false);
    }
    // Coalesce rapid heavy (> 2 KB) TUI burst redraws on 120–360 Hz displays while keeping < 2 KB keystroke echoes immediate.
    if (isVisible && bytes >= HEAVY_BURST_MIN_BYTES && bytes < SYNC_MAX_HOLD_BYTES) {
      const prevHeavy = lastHeavyFlushAt.get(id) ?? -Infinity;
      const sinceHeavy = now - prevHeavy;
      if (sinceHeavy < HEAVY_BURST_MIN_INTERVAL_MS) {
        const paceRemain = Math.max(1, Math.ceil(HEAVY_BURST_MIN_INTERVAL_MS - sinceHeavy));
        minPaceRemainMs =
          minPaceRemainMs === null ? paceRemain : Math.min(minPaceRemainMs, paceRemain);
        continue;
      }
      lastHeavyFlushAt.set(id, now);
    }
    pendingWrites.delete(id);
    pendingWriteBytes.delete(id);
    syncHoldSince.delete(id);
    const combined = chunks.length === 1 ? chunks[0] : chunks.join("");
    terminalRegistry.get(id)?.term.write(combined);
  }
  if (minRemainMs !== null) {
    syncFallbackTimerId = window.setTimeout(
      () => flushPendingWrites(hasHiddenSyncHold),
      minRemainMs
    );
  }
  if (minPaceRemainMs !== null && heavyPaceTimerId === null) {
    heavyPaceTimerId = window.setTimeout(() => {
      heavyPaceTimerId = null;
      if (writeFlushRafId === null) {
        writeFlushRafId = window.requestAnimationFrame(() =>
          flushPendingWrites(false)
        );
      }
    }, minPaceRemainMs);
  }
  if (needsHiddenFlush && hiddenFlushTimerId === null) {
    hiddenFlushTimerId = window.setTimeout(
      () => flushPendingWrites(true),
      HIDDEN_FLUSH_DELAY_MS
    );
  }
}

export function searchTerminal(
  id: string,
  query: string,
  direction: "next" | "prev",
  opts: { caseSensitive: boolean; regex: boolean }
): boolean {
  const entry = terminalRegistry.get(id);
  if (!entry) return false;
  if (!query) {
    entry.search.clearDecorations();
    if (entry.hasSearchSelection && !entry.sel.isPointerSelecting && entry.term.hasSelection()) {
      entry.sel.retainedText = "";
      entry.sel.lastRange = null;
      entry.term.clearSelection();
    }
    entry.hasSearchSelection = false;
    return false;
  }
  try {
    const searchOpts = {
      caseSensitive: opts.caseSensitive,
      regex: opts.regex,
      incremental: false,
      decorations: {
        matchBackground: "rgba(95, 161, 243, 0.28)",
        matchBorder: "rgba(95, 161, 243, 0.55)",
        matchOverviewRuler: "#5fa1f3",
        activeMatchBackground: "rgba(245, 158, 11, 0.55)",
        activeMatchBorder: "#f59e0b",
        activeMatchColorOverviewRuler: "#f59e0b",
      },
    };
    const found =
      direction === "prev"
        ? entry.search.findPrevious(query, searchOpts)
        : entry.search.findNext(query, searchOpts);
    if (found) {
      entry.hasSearchSelection = true;
    }
    return found;
  } catch {
    return false;
  }
}

export function clearTerminalSearch(id: string): void {
  const entry = terminalRegistry.get(id);
  if (!entry) return;
  entry.search.clearDecorations();
  if (entry.hasSearchSelection && !entry.sel.isPointerSelecting && entry.term.hasSelection()) {
    entry.sel.retainedText = "";
    entry.sel.lastRange = null;
    entry.term.clearSelection();
  }
  entry.hasSearchSelection = false;
}

export function writeToRegisteredTerminal(id: string, data: string): void {
  if (!data || !terminalRegistry.has(id)) return;
  const scan = scanSyncOutputState(
    syncTail.get(id) ?? "",
    data,
    syncActive.get(id) ?? false
  );
  syncActive.set(id, scan.inSync);
  syncTail.set(id, scan.nextTail);

  const queue = pendingWrites.get(id);
  if (queue) {
    queue.push(data);
  } else {
    pendingWrites.set(id, [data]);
  }
  const nextBytes = (pendingWriteBytes.get(id) ?? 0) + data.length;
  pendingWriteBytes.set(id, nextBytes);

  if (paneVisible.get(id) !== false) {
    if (writeFlushRafId === null) {
      writeFlushRafId = window.requestAnimationFrame(() =>
        flushPendingWrites(false)
      );
    }
  } else if (nextBytes >= HIDDEN_FLUSH_MAX_BYTES) {
    // Flush hidden panes immediately at 128 KB even when rAF is throttled so memory stays bounded.
    flushPendingWrites(true);
  } else if (hiddenFlushTimerId === null) {
    hiddenFlushTimerId = window.setTimeout(
      () => flushPendingWrites(true),
      HIDDEN_FLUSH_DELAY_MS
    );
  }
}

export function isTerminalBracketedPaste(id: string): boolean {
  return terminalRegistry.get(id)?.term.modes.bracketedPasteMode ?? false;
}

export function isTerminalTui(id: string): boolean {
  const entry = terminalRegistry.get(id);
  return entry
    ? entry.term.buffer.active.type === "alternate" ||
        entry.term.modes.mouseTrackingMode !== "none"
    : false;
}

function viewportHasAiCliComposer(term: Terminal): boolean {
  const buf = term.buffer.active;
  const rowsToCheck = Math.min(term.rows, 8);
  const startRow = Math.max(0, term.rows - rowsToCheck);
  let dividerCount = 0;
  let hasCliFooter = false;

  for (let r = startRow; r < term.rows; r += 1) {
    const line = (buf.getLine(buf.baseY + r)?.translateToString(true) ?? "").trim();
    if (!line) continue;
    if (/^[─━═]{20,}$/.test(line)) {
      dividerCount += 1;
    } else if (
      line.includes("| ctx ") ||
      line.includes("? for shortcuts") ||
      line.includes("shift+tab") ||
      line.includes("Antigravity CLI") ||
      line.includes("Claude Code") ||
      line.includes("Orchestrator (")
    ) {
      hasCliFooter = true;
    }
  }

  return dividerCount >= 2 || (dividerCount >= 1 && hasCliFooter);
}

function isTerminalAiCliHint(entry: RegisteredTerminal): boolean {
  return isAiCliTitle(entry.title) || viewportHasAiCliComposer(entry.term);
}

export async function restartTerminalPane(
  id: string,
  shell?: string | null,
  cwd?: string | null
): Promise<void> {
  pendingWrites.delete(id);
  pendingWriteBytes.delete(id);
  syncHoldSince.delete(id);
  syncTail.delete(id);
  syncActive.delete(id);
  lastHeavyFlushAt.delete(id);
  const entry = terminalRegistry.get(id);
  if (!entry) return;
  clearRetainedSelection(entry.sel);
  entry.title = "";
  entry.launchedAiCli = false;
  entry.term.reset();
  try {
    entry.fit.fit();
  } catch {
    // Ignore fit errors when hidden
  }
  await ptyRestart(
    id,
    Math.max(2, entry.term.rows),
    Math.max(10, entry.term.cols),
    shell,
    cwd
  );
  entry.term.focus();
}

export function focusRegisteredTerminal(id: string): void {
  const entry = terminalRegistry.get(id);
  if (entry) {
    try {
      entry.fit.fit();
    } catch {
      // Ignore fit errors when hidden
    }
    entry.term.focus();
  }
}

export function getTerminalSelection(id: string): string {
  const entry = terminalRegistry.get(id);
  return entry ? composeSelectionText(entry) : "";
}

export function getTerminalSelectionForAi(id: string): string {
  const entry = terminalRegistry.get(id);
  if (!entry) return "";
  const raw = composeSelectionText(entry);
  if (!raw) return "";
  const isCli =
    isTerminalAiCliHint(entry) ||
    entry.launchedAiCli ||
    selectionHasAiCliMarkersJs(raw);
  return isCli ? sanitizeCliCopyTextJs(raw) : raw.trim();
}

export function copyTerminalText(
  id: string,
  rawOverride?: string
): Promise<string> {
  const entry = terminalRegistry.get(id);
  const raw = rawOverride ?? (entry ? composeSelectionText(entry) : "");
  if (!raw) return Promise.resolve("");
  const cliHint = entry ? isTerminalAiCliHint(entry) : false;
  const launchedAiCli = entry?.launchedAiCli ?? false;
  return ptyCopyText(id, raw, cliHint, launchedAiCli);
}

export function selectAllTerminal(id: string): void {
  const entry = terminalRegistry.get(id);
  if (!entry) return;
  entry.hasSearchSelection = false;
  entry.term.selectAll();
}

export function clearTerminalViewport(id: string): void {
  const entry = terminalRegistry.get(id);
  entry?.term.clear();
}

export function getVisibleTerminalText(id: string): string {
  const entry = terminalRegistry.get(id);
  if (!entry) return "";
  const { term } = entry;
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let row = 0; row < term.rows; row += 1) {
    const y = buf.viewportY + row;
    lines.push(buf.getLine(y)?.translateToString(true) ?? "");
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  return lines.join("\n");
}

export function pasteIntoTerminal(id: string): Promise<void> {
  return pasteFromClipboard(id);
}

export function cancelTerminalPointerSelection(id: string): void {
  const entry = terminalRegistry.get(id);
  if (!entry) return;
  entry.sel.isPointerSelecting = false;
  entry.sel.hasDragged = false;
  entry.sel.pendingTuiBeforeLines = null;
  entry.sel.tuiBoundaryDir = 0;
  clearRetainedSelection(entry.sel);
  entry.term.clearSelection();
}

export function getRegisteredTerminalTitle(id: string): string {
  return terminalRegistry.get(id)?.title ?? "";
}

interface TerminalPaneProps {
  paneId: string;
  config: AppConfig;
  isActive: boolean;
  isVisible: boolean;
  isSplit: boolean;
  isDraggingSource?: boolean;
  layoutStyle?: React.CSSProperties;
  onFocus: (paneId: string) => void;
  onCommandEntered: (paneId: string, cmd: string) => void;
  onOpenContextMenu: (x: number, y: number, paneId: string) => void;
  onTitleChange?: (paneId: string, title: string) => void;
  onPaneLongPressStart?: (
    paneId: string,
    clientX: number,
    clientY: number
  ) => void;
  initialCwd?: string | null;
}

function areLayoutStylesEqual(
  a?: React.CSSProperties,
  b?: React.CSSProperties
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.display === b.display &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height &&
    a.position === b.position
  );
}

function areTerminalPanePropsEqual(
  prev: TerminalPaneProps,
  next: TerminalPaneProps
): boolean {
  if (
    prev.paneId !== next.paneId ||
    prev.isActive !== next.isActive ||
    prev.isVisible !== next.isVisible ||
    prev.isSplit !== next.isSplit ||
    Boolean(prev.isDraggingSource) !== Boolean(next.isDraggingSource) ||
    !areLayoutStylesEqual(prev.layoutStyle, next.layoutStyle) ||
    (prev.initialCwd ?? null) !== (next.initialCwd ?? null) ||
    prev.onFocus !== next.onFocus ||
    prev.onCommandEntered !== next.onCommandEntered ||
    prev.onOpenContextMenu !== next.onOpenContextMenu ||
    prev.onTitleChange !== next.onTitleChange ||
    prev.onPaneLongPressStart !== next.onPaneLongPressStart
  ) {
    return false;
  }
  return (
    prev.config === next.config ||
    (prev.config.preset === next.config.preset &&
      prev.config.surface_style === next.config.surface_style &&
      prev.config.opacity === next.config.opacity &&
      prev.config.ambient_gradient === next.config.ambient_gradient &&
      prev.config.font_size === next.config.font_size &&
      prev.config.font_family === next.config.font_family &&
      prev.config.padding === next.config.padding &&
      prev.config.cursor_style === next.config.cursor_style &&
      prev.config.shell === next.config.shell &&
      prev.config.tui_mouse_selection === next.config.tui_mouse_selection)
  );
}

let activeDropPaneId: string | null = null;
let fileDropListenerBound = false;

function formatDroppedPath(p: string): string {
  if (/^[A-Za-z0-9_./:\\-]+$/.test(p)) return p;
  if (p.includes("\\") || /^[A-Za-z]:/.test(p)) {
    return `"${p.replace(/"/g, '""')}"`;
  }
  return `'${p.replace(/'/g, "'\\''")}'`;
}

function bindGlobalFileDrop(): void {
  if (fileDropListenerBound || !isTauriRuntime()) return;
  fileDropListenerBound = true;
  void onFileDrop((paths) => {
    if (!activeDropPaneId) return;
    const formatted = sanitizeBracketedPaste(paths.map(formatDroppedPath).join(" "));
    if (!formatted) return;
    const entry = terminalRegistry.get(activeDropPaneId);
    const bracketed = entry ? entry.term.modes.bracketedPasteMode : true;
    lastHeavyFlushAt.delete(activeDropPaneId);
    void ptyWrite(
      activeDropPaneId,
      bracketed ? `\x1b[200~${formatted}\x1b[201~` : formatted
    );
    entry?.term.focus();
  });
}

async function pasteImageBlob(paneId: string, blob: Blob): Promise<boolean> {
  try {
    const buf = await blob.arrayBuffer();
    const bytes = Array.from(new Uint8Array(buf));
    const path = await saveClipboardImage(bytes);
    if (!path) return false;
    const formatted = path.includes(" ") ? `"${path}"` : path;
    const entry = terminalRegistry.get(paneId);
    const bracketed = entry?.term.modes.bracketedPasteMode !== false;
    lastHeavyFlushAt.delete(paneId);
    void ptyWrite(
      paneId,
      bracketed ? `\x1b[200~${formatted}\x1b[201~` : formatted
    );
    return true;
  } catch {
    return false;
  }
}

export function sanitizeBracketedPaste(text: string): string {
  return text
    .replace(/\0/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\x1b\[20[01]~/g, "")
    .replace(/\x9b20[01]~/g, "");
}

async function pasteFromClipboard(paneId: string): Promise<void> {
  const entry = terminalRegistry.get(paneId);
  const isTui = entry
    ? entry.term.buffer.active.type === "alternate" ||
      entry.term.modes.mouseTrackingMode !== "none"
    : false;
  const bracketed = entry ? entry.term.modes.bracketedPasteMode : true;
  if (isTauriRuntime()) {
    lastHeavyFlushAt.delete(paneId);
    if (await ptyPaste(paneId, isTui, bracketed)) {
      return;
    }
  }

  if (typeof navigator.clipboard?.read === "function") {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await item.getType(imgType);
          if (await pasteImageBlob(paneId, blob)) {
            return;
          }
        }
      }
    } catch {
      // Fall through to text clipboard read
    }
  }

  try {
    const text = await readTextFromClipboard();
    if (!text) return;
    const sanitized = sanitizeBracketedPaste(text)
      .replace(/[\r\n]+$/, "")
      .replace(/\r/g, "");
    if (!sanitized) return;
    lastHeavyFlushAt.delete(paneId);
    void ptyWrite(
      paneId,
      bracketed ? `\x1b[200~${sanitized}\x1b[201~` : sanitized
    );
  } catch {
    // Ignore clipboard permission errors
  }
}

const TerminalPaneInner: React.FC<TerminalPaneProps> = ({
  paneId,
  config,
  isActive,
  isVisible,
  isSplit,
  isDraggingSource = false,
  layoutStyle,
  onFocus,
  onCommandEntered,
  onOpenContextMenu,
  onTitleChange,
  onPaneLongPressStart,
  initialCwd,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const spawnedRef = useRef(false);
  const lastSizeRef = useRef<{ rows: number; cols: number }>({ rows: 0, cols: 0 });
  const appliedTypoRef = useRef<{
    fontSize: number;
    fontFamily: string;
    padding: number;
  } | null>(null);
  const ptyResizeTimerRef = useRef<number | null>(null);
  const lineBufferRef = useRef("");
  const onFocusRef = useRef(onFocus);
  const onCommandEnteredRef = useRef(onCommandEntered);
  const onOpenContextMenuRef = useRef(onOpenContextMenu);
  const onTitleChangeRef = useRef(onTitleChange);
  const onPaneLongPressStartRef = useRef(onPaneLongPressStart);
  const shellRef = useRef(config.shell);
  const initialCwdRef = useRef(initialCwd ?? null);
  initialCwdRef.current = initialCwd ?? null;
  const tuiMouseSelectionRef = useRef(config.tui_mouse_selection);

  onFocusRef.current = onFocus;
  onCommandEnteredRef.current = onCommandEntered;
  onOpenContextMenuRef.current = onOpenContextMenu;
  onTitleChangeRef.current = onTitleChange;
  onPaneLongPressStartRef.current = onPaneLongPressStart;
  shellRef.current = config.shell;
  tuiMouseSelectionRef.current = config.tui_mouse_selection;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const needsTransparency =
      config.surface_style !== "solid" ||
      config.opacity < 0.999 ||
      config.ambient_gradient;
    const presetTheme = resolveXtermTheme(config.preset);
    const initialFontFamily = resolveTerminalFontFamily(config.font_family);
    appliedTypoRef.current = {
      fontSize: config.font_size,
      fontFamily: initialFontFamily,
      padding: config.padding,
    };

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const term = new Terminal({
      allowProposedApi: true,
      allowTransparency: needsTransparency,
      minimumContrastRatio: 4.5,
      smoothScrollDuration: prefersReducedMotion ? 0 : 110,
      scrollSensitivity: 1,
      fastScrollSensitivity: 4,
      cursorBlink: !prefersReducedMotion,
      cursorStyle: config.cursor_style,
      cursorInactiveStyle: "none",
      fontSize: config.font_size,
      fontFamily: initialFontFamily,
      lineHeight: 1.24,
      letterSpacing: 0,
      scrollback: 5000,
      macOptionIsMeta: true,
      theme: presetTheme,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: (event, text) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            /^(https?|file):\/\//i.test(text.trim())
          ) {
            void openTerminalLink(paneId, text);
          }
        },
        hover: (_event, text) => {
          if (!/^(https?|file):\/\//i.test(text.trim())) {
            host.classList.remove("is-ctrl-held");
          }
        },
        leave: (event) => {
          host.classList.toggle(
            "is-ctrl-held",
            Boolean(event.ctrlKey || event.metaKey)
          );
        },
      },
    });
    term.unicode.register(UNICODE_15_PROVIDER);
    term.unicode.activeVersion = "15";

    const decrqmDisposable = term.parser.registerCsiHandler(
      { prefix: "?", intermediates: "$", final: "p" },
      (params) => {
        if (params[0] === 2026) {
          void ptyWrite(paneId, "\x1b[?2026;2$y");
          return true;
        }
        return false;
      }
    );

    const resolveLinksForBufferRow = (bufferLineNumber: number): ILink[] => {
      const buf = term.buffer.active;
      const row0 = bufferLineNumber - 1;
      if (row0 < 0 || row0 >= buf.length) return [];

      let startRow = row0;
      while (
        startRow > 0 &&
        row0 - startRow < 8 &&
        buf.getLine(startRow)?.isWrapped
      ) {
        startRow -= 1;
      }
      let endRow = row0;
      while (
        endRow + 1 < buf.length &&
        endRow - row0 < 8 &&
        buf.getLine(endRow + 1)?.isWrapped
      ) {
        endRow += 1;
      }

      const cell = buf.getNullCell();
      const parts: string[] = [];
      const rowMap: number[] = [];
      const colMap: number[] = [];
      const widthMap: number[] = [];

      for (let r = startRow; r <= endRow; r += 1) {
        const line = buf.getLine(r);
        if (!line) continue;
        const nextRowWrapped =
          r < endRow && Boolean(buf.getLine(r + 1)?.isWrapped);
        const row1Based = r + 1;
        const rowStartIdx = rowMap.length;
        const cols = Math.min(term.cols, line.length);
        for (let x = 0; x < cols; x += 1) {
          line.getCell(x, cell);
          const w = cell.getWidth();
          if (w === 0) continue;
          // Skip empty padding cell left at cols - 1 before a wrapped 2-column glyph
          if (nextRowWrapped && x === cols - 1 && cell.getCode() === 0) {
            continue;
          }
          const chars = cell.getChars() || " ";
          const cellWidth = Math.max(1, w);
          parts.push(chars);
          for (let k = 0; k < chars.length; k += 1) {
            rowMap.push(row1Based);
            colMap.push(x + 1);
            widthMap.push(cellWidth);
          }
        }
        if (r === endRow) {
          while (
            rowMap.length > rowStartIdx &&
            parts.length > 0 &&
            parts[parts.length - 1] === " "
          ) {
            parts.pop();
            rowMap.pop();
            colMap.pop();
            widthMap.pop();
          }
        }
      }

      const logicalText = parts.join("");
      if (!logicalText) return [];
      const matches = extractTerminalLinksFromLine(logicalText);
      if (matches.length === 0) return [];

      const links: ILink[] = [];
      for (const match of matches) {
        const startIdx = match.startIndex;
        const lastIdx = match.endIndex - 1;
        if (startIdx < 0 || lastIdx < startIdx || lastIdx >= rowMap.length) {
          continue;
        }
        const startY = rowMap[startIdx];
        const endY = rowMap[lastIdx];
        if (bufferLineNumber < startY || bufferLineNumber > endY) {
          continue;
        }
        const range: IBufferRange = {
          start: { x: colMap[startIdx], y: startY },
          end: { x: colMap[lastIdx] + widthMap[lastIdx] - 1, y: endY },
        };
        links.push({
          range,
          text: match.text,
          activate: (event, text) => {
            if (event.ctrlKey || event.metaKey) {
              void openTerminalLink(paneId, text);
            }
          },
        });
      }
      return links;
    };

    const linkProviderDisposable = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        callback(resolveLinksForBufferRow(bufferLineNumber));
      },
    });

    const rangeCoversCell = (
      range: IBufferRange,
      col1Based: number,
      row1Based: number
    ): boolean => {
      const { start, end } = range;
      if (row1Based < start.y || row1Based > end.y) return false;
      if (start.y === end.y) {
        return col1Based >= start.x && col1Based <= end.x;
      }
      return (
        (row1Based === start.y && col1Based >= start.x) ||
        (row1Based > start.y && row1Based < end.y) ||
        (row1Based === end.y && col1Based <= end.x)
      );
    };

    const findLinkAtClientPoint = (
      clientX: number,
      clientY: number
    ): string | null => {
      const screenEl = host.querySelector<HTMLElement>(".xterm-screen");
      if (!screenEl || term.cols <= 0 || term.rows <= 0) return null;
      const rect = screenEl.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }

      const buf = term.buffer.active;
      const col1Based =
        Math.floor((clientX - rect.left) / (rect.width / term.cols)) + 1;
      const row1Based =
        Math.floor((clientY - rect.top) / (rect.height / term.rows)) +
        buf.viewportY +
        1;
      if (col1Based < 1 || col1Based > term.cols) return null;

      const core = (term as unknown as XtermInternal)._core;
      const hoveredLink = core?.linkifier?.currentLink?.link;
      if (
        hoveredLink?.text &&
        hoveredLink.range &&
        rangeCoversCell(hoveredLink.range, col1Based, row1Based)
      ) {
        return hoveredLink.text;
      }

      // Direct OSC 8 cell check so stationary-cursor Ctrl+Click works before mousemove
      const rawLine = (
        buf.getLine(row1Based - 1) as unknown as {
          _extendedAttrs?: Record<number, { urlId?: number } | undefined>;
        } | null
      )?._extendedAttrs;
      const oscUrlId = rawLine?.[col1Based - 1]?.urlId;
      if (oscUrlId) {
        const oscUri = core?._oscLinkService?.getLinkData?.(oscUrlId)?.uri;
        if (oscUri) return oscUri;
      }

      const links = resolveLinksForBufferRow(row1Based);
      for (const link of links) {
        if (rangeCoversCell(link.range, col1Based, row1Based)) {
          return link.text;
        }
      }
      return null;
    };

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.open(host);

    let canvasAddon: CanvasAddon | null = null;
    let invalidateCanvasRowHashes: (() => void) | null = null;
    try {
      canvasAddon = new CanvasAddon();
      term.loadAddon(canvasAddon);
      // Fast-path CanvasAddon's TextRenderLayer:
      // 1) Row-level FNV-1a diffing skips unchanged rows during full-screen TUI redraws (Ink/agy/claude/codex).
      // 2) Row-batched clipping + space skipping avoids 12,600+ per-cell ctx.save()/clip()/restore() calls in 1080p/4K fullscreen.
      type PatchableTextLayer = {
        _ctx?: CanvasRenderingContext2D;
        _bufferService?: {
          cols: number;
          rows: number;
          buffer: {
            ydisp: number;
            lines: { get: (row: number) => RawBufferLineLike | undefined };
          };
        };
        _decorationService?: {
          hasAnyDecoration?: () => boolean;
          decorations?: Iterable<unknown>;
        };
        _clipRow?: (y: number) => void;
        _forEachCell?: (
          firstRow: number,
          lastRow: number,
          cb: (
            cell: {
              getCode: () => number;
              getChars: () => string;
              isUnderline: () => number;
              isStrikethrough: () => number;
              isOverline: () => number;
            },
            x: number,
            y: number
          ) => void
        ) => void;
        _drawChars?: (cell: unknown, x: number, y: number) => void;
        _drawForeground?: (firstRow: number, lastRow: number) => void;
        handleGridChanged?: (firstRow: number, lastRow: number) => void;
        handleSelectionChanged?: (
          start: [number, number] | undefined,
          end: [number, number] | undefined,
          columnSelectMode?: boolean
        ) => void;
        resize?: (dim: unknown) => void;
        reset?: () => void;
        clearTextureAtlas?: () => void;
        _setTransparency?: (alpha: boolean) => void;
      };
      const textLayer = (
        canvasAddon as unknown as {
          _renderer?: { _renderLayers?: PatchableTextLayer[] };
        }
      )._renderer?._renderLayers?.[0];
      if (
        textLayer &&
        typeof textLayer.handleGridChanged === "function" &&
        typeof textLayer._drawForeground === "function" &&
        typeof textLayer._forEachCell === "function" &&
        typeof textLayer._drawChars === "function" &&
        typeof textLayer._clipRow === "function"
      ) {
        let rowHashes = new Int32Array(Math.max(2, term.rows));
        let prevHadDecorations = false;
        const viewportLines: Array<RawBufferLineLike | undefined> = [];
        const invalidateRowHashes = () => {
          const rows = textLayer._bufferService?.rows ?? term.rows;
          if (rowHashes.length !== rows) {
            rowHashes = new Int32Array(Math.max(2, rows));
          } else {
            rowHashes.fill(0);
          }
        };
        invalidateCanvasRowHashes = invalidateRowHashes;

        const origResize = textLayer.resize?.bind(textLayer);
        if (origResize) {
          textLayer.resize = (dim: unknown) => {
            invalidateRowHashes();
            origResize(dim);
            invalidateRowHashes();
          };
        }
        const origReset = textLayer.reset?.bind(textLayer);
        if (origReset) {
          textLayer.reset = () => {
            invalidateRowHashes();
            origReset();
          };
        }
        const origClearAtlas = textLayer.clearTextureAtlas?.bind(textLayer);
        if (origClearAtlas) {
          textLayer.clearTextureAtlas = () => {
            invalidateRowHashes();
            origClearAtlas();
          };
        }
        const origSetTrans = textLayer._setTransparency?.bind(textLayer);
        if (origSetTrans) {
          textLayer._setTransparency = (alpha: boolean) => {
            invalidateRowHashes();
            origSetTrans(alpha);
          };
        }
        const origHandleSel = textLayer.handleSelectionChanged?.bind(textLayer);
        if (origHandleSel) {
          textLayer.handleSelectionChanged = (
            start: [number, number] | undefined,
            end: [number, number] | undefined,
            columnSelectMode = false
          ) => {
            invalidateRowHashes();
            origHandleSel(start, end, columnSelectMode);
          };
        }

        const origClipRow = textLayer._clipRow.bind(textLayer);
        let inRowBatch = false;
        textLayer._clipRow = (y: number) => {
          if (!inRowBatch) {
            origClipRow(y);
          }
        };

        textLayer._drawForeground = function (firstRow: number, lastRow: number) {
          const ctx = this._ctx;
          if (!ctx || !this._forEachCell || !this._drawChars) return;
          let clippedY = -1;
          inRowBatch = true;
          try {
            this._forEachCell(firstRow, lastRow, (cell, x, y) => {
              const code = cell.getCode();
              if (
                (code === 0 || code === 32) &&
                (!cell.getChars || cell.getChars().length <= 1) &&
                !cell.isUnderline() &&
                !cell.isStrikethrough() &&
                !cell.isOverline()
              ) {
                return;
              }
              if (y !== clippedY) {
                if (clippedY !== -1) ctx.restore();
                ctx.save();
                origClipRow(y);
                clippedY = y;
              }
              this._drawChars!(cell, x, y);
            });
          } finally {
            if (clippedY !== -1) ctx.restore();
            inRowBatch = false;
          }
        };

        const origHandleGridChanged = textLayer.handleGridChanged.bind(textLayer);
        textLayer.handleGridChanged = (firstRow: number, lastRow: number) => {
          const bs = textLayer._bufferService;
          // Bypass diffing when search/mark decorations are present so highlights always repaint
          const decs = textLayer._decorationService?.decorations;
          let hasDecorations = false;
          if (decs) {
            for (const _ of decs) {
              hasDecorations = true;
              break;
            }
          }
          if (!bs || hasDecorations || prevHadDecorations || firstRow > lastRow) {
            prevHadDecorations = hasDecorations;
            invalidateRowHashes();
            origHandleGridChanged(firstRow, lastRow);
            return;
          }
          prevHadDecorations = false;
          if (rowHashes.length !== bs.rows) {
            rowHashes = new Int32Array(Math.max(2, bs.rows));
          }
          viewportLines.length = bs.rows;
          const ydisp = bs.buffer.ydisp;
          const start = Math.max(0, firstRow);
          const end = Math.min(bs.rows - 1, lastRow);
          for (let y = start; y <= end; y += 1) {
            viewportLines[y] = bs.buffer.lines.get(ydisp + y);
          }
          const dirtySpans = diffRowRangeByHash(
            viewportLines,
            bs.cols,
            start,
            end,
            rowHashes
          );
          for (let i = 0; i < dirtySpans.length; i += 1) {
            origHandleGridChanged(dirtySpans[i][0], dirtySpans[i][1]);
          }
        };
      }
    } catch {
      canvasAddon?.dispose();
      canvasAddon = null;
    }

    const sel = createSelectionState();
    const entry: RegisteredTerminal = {
      term,
      fit: fitAddon,
      search: searchAddon,
      canvas: canvasAddon,
      sel,
      title: "",
      launchedAiCli: false,
      hasSearchSelection: false,
    };
    terminalRegistry.set(paneId, entry);

    const titleDisposable = term.onTitleChange((nextTitle) => {
      entry.title = nextTitle;
      onTitleChangeRef.current?.(paneId, nextTitle);
    });

    let restoringSelection = false;
    const restoreVisualSelectionIfNeeded = () => {
      if (
        restoringSelection ||
        sel.isPointerSelecting ||
        term.hasSelection() ||
        !sel.retainedText ||
        !sel.lastRange ||
        term.modes.mouseTrackingMode === "none"
      ) {
        return;
      }
      restoringSelection = true;
      try {
        term.select(sel.lastRange.col, sel.lastRange.row, sel.lastRange.length);
      } catch {
        // Ignore transient buffer coordinate mismatch on resize
      } finally {
        restoringSelection = false;
      }
    };

    const LONG_PRESS_MOVE_SLOP_PX = 4;
    let isPaneDragActive = false;
    let ignoringSyntheticMouseUp = false;
    let longPressTimerId: number | null = null;
    let longPressOrigin: {
      x: number;
      y: number;
      lastX: number;
      lastY: number;
    } | null = null;
    const cancelLongPress = () => {
      if (longPressTimerId !== null) {
        window.clearTimeout(longPressTimerId);
        longPressTimerId = null;
      }
      longPressOrigin = null;
    };

    const selDisposable = term.onSelectionChange(() => {
      invalidateCanvasRowHashes?.();
      if (restoringSelection) return;
      if (term.hasSelection() && longPressTimerId !== null) {
        cancelLongPress();
      }
      const live = term.getSelection();
      if (live) {
        recordSelectionRange(entry);
        composeSelectionText(entry);
      } else {
        restoreVisualSelectionIfNeeded();
      }
    });

    const syncFitAndSpawnOrResize = () => {
      if (!host.isConnected || host.clientWidth < 20 || host.clientHeight < 20) {
        return;
      }
      try {
        fitAddon.fit();
      } catch {
        return;
      }
      const rows = Math.max(2, term.rows);
      const cols = Math.max(10, term.cols);

      if (!spawnedRef.current) {
        spawnedRef.current = true;
        lastSizeRef.current = { rows, cols };
        void ptySpawn(
          paneId,
          rows,
          cols,
          shellRef.current,
          initialCwdRef.current
        ).catch((err) => {
          spawnedRef.current = false;
          const detail =
            err instanceof Error ? err.message : String(err ?? "Unknown PTY error");
          term.writeln(
            `\r\n\x1b[31m[Reonucleus] Failed to start shell: ${detail}\x1b[0m`
          );
        });
      } else if (
        lastSizeRef.current.rows !== rows ||
        lastSizeRef.current.cols !== cols
      ) {
        if (ptyResizeTimerRef.current !== null) {
          window.clearTimeout(ptyResizeTimerRef.current);
          ptyResizeTimerRef.current = null;
        }
        lastSizeRef.current = { rows, cols };
        void ptyResize(paneId, rows, cols);
      }
    };

    const rafId = window.requestAnimationFrame(() => {
      syncFitAndSpawnOrResize();
      if (isActive && isVisible) {
        term.focus();
      }
    });

    term.attachCustomKeyEventHandler((e) => {
      const key = e.key.toLowerCase();
      const isCopyCombo =
        (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && key === "c") ||
        (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key === "Insert");
      if (isCopyCombo) {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === "keydown") {
          void copyTerminalText(paneId);
        }
        return false;
      }
      if (e.type !== "keydown") return true;
      if (e.ctrlKey && !e.altKey && !e.metaKey && key === "v") {
        e.preventDefault();
        void pasteFromClipboard(paneId);
        return false;
      }
      const isModifierOnly =
        e.key === "Control" ||
        e.key === "Shift" ||
        e.key === "Alt" ||
        e.key === "Meta";
      if (
        !isModifierOnly &&
        ((!e.ctrlKey && !e.altKey && !e.metaKey) ||
          (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey))
      ) {
        clearRetainedSelection(sel);
      }
      return true;
    });

    const handleDomCopy = (e: ClipboardEvent) => {
      const text = getTerminalSelection(paneId);
      if (!text) return;
      if (isTauriRuntime()) {
        e.preventDefault();
        e.stopPropagation();
        void copyTerminalText(paneId, text);
        return;
      }
      const isCli =
        isTerminalAiCliHint(entry) ||
        entry.launchedAiCli ||
        selectionHasAiCliMarkersJs(text);
      const finalText = isCli ? sanitizeCliCopyTextJs(text) : text;
      e.clipboardData?.setData("text/plain", finalText);
      e.preventDefault();
      void copyTerminalText(paneId, text);
    };
    host.addEventListener("copy", handleDomCopy, true);

    const handleDomPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.type.startsWith("image/")) {
          if (isTauriRuntime()) {
            e.preventDefault();
            e.stopPropagation();
            void pasteFromClipboard(paneId);
            return;
          }
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void pasteImageBlob(paneId, file);
            return;
          }
        }
      }
    };
    host.addEventListener("paste", handleDomPaste, true);

    const flipShiftKeyIfTui = (e: MouseEvent) => {
      if (
        tuiMouseSelectionRef.current &&
        term.modes.mouseTrackingMode !== "none"
      ) {
        const origShift = e.shiftKey;
        Object.defineProperty(e, "shiftKey", {
          get: () => !origShift,
          configurable: true,
        });
      }
    };

    let pendingCtrlLink: { text: string; x: number; y: number } | null = null;

    const syncCtrlHeldClass = (held: boolean) => {
      host.classList.toggle("is-ctrl-held", held);
    };
    const handleWindowKeyModifier = (e: KeyboardEvent) => {
      syncCtrlHeldClass(e.ctrlKey || e.metaKey);
      if (longPressTimerId !== null) {
        cancelLongPress();
      }
    };
    const handleWindowBlur = () => {
      host.classList.remove("is-ctrl-held");
      pendingCtrlLink = null;
      isPaneDragActive = false;
      cancelLongPress();
    };
    const handleWindowPointerEndCapture = () => {
      if (ignoringSyntheticMouseUp) return;
      isPaneDragActive = false;
      cancelLongPress();
    };

    const handleMouseDownCapture = (e: MouseEvent) => {
      cancelLongPress();
      isPaneDragActive = false;
      if (e.button === 2 && !e.shiftKey) {
        // Keep xterm.js from clearing selection or sending right-click VT sequences to TUI apps
        e.stopPropagation();
        return;
      }
      if (e.button === 0 && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        const linkTarget = findLinkAtClientPoint(e.clientX, e.clientY);
        if (linkTarget) {
          pendingCtrlLink = { text: linkTarget, x: e.clientX, y: e.clientY };
          e.preventDefault();
          e.stopPropagation();
          term.focus();
          return;
        }
      }
      pendingCtrlLink = null;
      if (e.button === 0) {
        const origShift = e.shiftKey;
        clearRetainedSelection(sel);
        const willSelect =
          term.modes.mouseTrackingMode === "none" ||
          (tuiMouseSelectionRef.current ? !origShift : origShift);
        if (willSelect) {
          entry.hasSearchSelection = false;
          sel.isPointerSelecting = true;
          sel.hasDragged = false;
          sel.downClientX = e.clientX;
          sel.downClientY = e.clientY;
          sel.lastClientX = e.clientX;
          sel.lastClientY = e.clientY;
          startEdgeScrollTimer();
        }
        const screenEl = term.element?.querySelector<HTMLElement>(".xterm-screen");
        const screenRect = screenEl?.getBoundingClientRect();
        const insideScreen =
          !screenRect ||
          (e.clientX >= screenRect.left &&
            e.clientX <= screenRect.right &&
            e.clientY >= screenRect.top &&
            e.clientY <= screenRect.bottom);
        // Stationary primary hold (480ms, <4px jitter) arms pane drag mode without affecting drag-to-copy selection
        if (
          onPaneLongPressStartRef.current &&
          insideScreen &&
          !term.hasSelection() &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !origShift &&
          e.detail <= 1
        ) {
          longPressOrigin = {
            x: e.clientX,
            y: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
          };
          longPressTimerId = window.setTimeout(() => {
            const origin = longPressOrigin;
            longPressTimerId = null;
            longPressOrigin = null;
            if (
              !origin ||
              sel.hasDragged ||
              term.hasSelection() ||
              sel.retainedText.length > 0
            ) {
              return;
            }
            stopEdgeScrollTimer();
            cancelTerminalPointerSelection(paneId);
            const target =
              term.element?.querySelector<HTMLElement>(".xterm-screen") ?? host;
            ignoringSyntheticMouseUp = true;
            try {
              target.dispatchEvent(
                new MouseEvent("mouseup", {
                  bubbles: true,
                  cancelable: true,
                  view: window,
                  button: 0,
                  buttons: 0,
                  clientX: origin.lastX,
                  clientY: origin.lastY,
                })
              );
            } finally {
              ignoringSyntheticMouseUp = false;
            }
            clearRetainedSelection(sel);
            term.clearSelection();
            isPaneDragActive = true;
            onPaneLongPressStartRef.current?.(paneId, origin.lastX, origin.lastY);
          }, 480);
        }
        flipShiftKeyIfTui(e);
      }
    };

    const handleMouseMoveCapture = (e: MouseEvent) => {
      if (isPaneDragActive) {
        e.stopPropagation();
        return;
      }
      if (longPressOrigin) {
        longPressOrigin.lastX = e.clientX;
        longPressOrigin.lastY = e.clientY;
        if (
          sel.hasDragged ||
          term.hasSelection() ||
          Math.hypot(
            e.clientX - longPressOrigin.x,
            e.clientY - longPressOrigin.y
          ) >= LONG_PRESS_MOVE_SLOP_PX
        ) {
          cancelLongPress();
        }
      }
      syncCtrlHeldClass(e.ctrlKey || e.metaKey);
      if (
        !sel.isPointerSelecting &&
        e.buttons === 0 &&
        tuiMouseSelectionRef.current &&
        term.modes.mouseTrackingMode !== "none" &&
        (term.hasSelection() || sel.retainedText.length > 0)
      ) {
        if (
          !(e.ctrlKey || e.metaKey) ||
          findLinkAtClientPoint(e.clientX, e.clientY) === null
        ) {
          // Block ?1003h passive mousemove from wiping active/retained selection unless hovering a link with Ctrl
          host
            .querySelector(".xterm-screen")
            ?.classList.remove("xterm-cursor-pointer");
          e.stopPropagation();
          return;
        }
      }
      if (sel.isPointerSelecting) {
        flipShiftKeyIfTui(e);
      }
    };

    const handleMouseUpCapture = (e: MouseEvent) => {
      if (ignoringSyntheticMouseUp) {
        if (e.button === 0) {
          flipShiftKeyIfTui(e);
        }
        return;
      }
      isPaneDragActive = false;
      cancelLongPress();
      if (pendingCtrlLink) {
        const pending = pendingCtrlLink;
        pendingCtrlLink = null;
        e.preventDefault();
        e.stopPropagation();
        if (
          Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < 6 &&
          (e.ctrlKey || e.metaKey)
        ) {
          void openTerminalLink(paneId, pending.text);
        }
        return;
      }
      if (e.button === 2 && !e.shiftKey) {
        e.stopPropagation();
        return;
      }
      if (e.button === 0) {
        flipShiftKeyIfTui(e);
      }
    };

    const handleWindowMouseMove = (e: MouseEvent) => {
      if (longPressOrigin) {
        longPressOrigin.lastX = e.clientX;
        longPressOrigin.lastY = e.clientY;
        if (
          sel.hasDragged ||
          term.hasSelection() ||
          Math.hypot(
            e.clientX - longPressOrigin.x,
            e.clientY - longPressOrigin.y
          ) >= LONG_PRESS_MOVE_SLOP_PX
        ) {
          cancelLongPress();
        }
      }
      if (!sel.isPointerSelecting) return;
      sel.lastClientX = e.clientX;
      sel.lastClientY = e.clientY;
      if (Math.hypot(e.clientX - sel.downClientX, e.clientY - sel.downClientY) >= 4) {
        sel.hasDragged = true;
      }
      if (term.buffer.active.type === "alternate") {
        const model = (term as unknown as XtermInternal)._core?._selectionService
          ?._model;
        if (model?.selectionStart && !sel.tuiAnchor) {
          sel.tuiAnchor = {
            col: model.selectionStart[0],
            row: model.selectionStart[1],
            direction: null,
          };
        }
        if (
          model?.selectionEnd &&
          sel.tuiAnchor &&
          sel.tuiAnchor.direction === null &&
          model.selectionEnd[1] !== sel.tuiAnchor.row
        ) {
          sel.tuiAnchor.direction =
            model.selectionEnd[1] > sel.tuiAnchor.row ? "down" : "up";
        }
      }
    };

    const handleWindowMouseUp = (e: MouseEvent) => {
      if (ignoringSyntheticMouseUp) return;
      isPaneDragActive = false;
      cancelLongPress();
      if (pendingCtrlLink) {
        const pending = pendingCtrlLink;
        pendingCtrlLink = null;
        e.preventDefault();
        e.stopPropagation();
        if (
          Math.hypot(e.clientX - pending.x, e.clientY - pending.y) < 6 &&
          (e.ctrlKey || e.metaKey)
        ) {
          void openTerminalLink(paneId, pending.text);
        }
        return;
      }
      if (!sel.isPointerSelecting) return;
      cancelLongPress();
      stopEdgeScrollTimer();
      recordSelectionRange(entry);
      composeSelectionText(entry);
      sel.isPointerSelecting = false;
      sel.pendingTuiBeforeLines = null;
      sel.tuiBoundaryDir = 0;
    };

    host.addEventListener("mousedown", handleMouseDownCapture, true);
    host.addEventListener("mousemove", handleMouseMoveCapture, true);
    host.addEventListener("mouseup", handleMouseUpCapture, true);
    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", handleWindowMouseUp);
    window.addEventListener("pointerup", handleWindowPointerEndCapture, true);
    window.addEventListener("mouseup", handleWindowPointerEndCapture, true);
    window.addEventListener("keydown", handleWindowKeyModifier);
    window.addEventListener("keyup", handleWindowKeyModifier);
    window.addEventListener("blur", handleWindowBlur);

    const extendSelectionAtPointer = () => {
      const screenEl = host.querySelector<HTMLElement>(".xterm-screen") ?? host;
      const rect = screenEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = Math.min(rect.right - 2, Math.max(rect.left + 2, sel.lastClientX));
      const cy = Math.min(rect.bottom - 2, Math.max(rect.top + 2, sel.lastClientY));
      const synth = new MouseEvent("mousemove", {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: cx,
        clientY: cy,
        button: 0,
        buttons: 1,
        shiftKey:
          tuiMouseSelectionRef.current && term.modes.mouseTrackingMode !== "none",
      });
      document.dispatchEvent(synth);
    };

    const readViewportLines = (): string[] => {
      const buf = term.buffer.active;
      const lines: string[] = [];
      for (let r = 0; r < term.rows; r += 1) {
        lines.push(buf.getLine(buf.viewportY + r)?.translateToString(true) ?? "");
      }
      return lines;
    };

    const sendTuiScrollAndTrackSelection = (dir: -1 | 1, steps: number) => {
      if (!sel.pendingTuiBeforeLines) {
        sel.pendingTuiBeforeLines = readViewportLines();
        sel.pendingTuiScrollDir = dir;
      }
      const model = (term as unknown as XtermInternal)._core?._selectionService
        ?._model;
      if (!sel.tuiAnchor && model?.selectionStart) {
        sel.tuiAnchor = {
          col: model.selectionStart[0],
          row: model.selectionStart[1],
          direction: dir > 0 ? "down" : "up",
        };
      } else if (sel.tuiAnchor && sel.tuiAnchor.direction === null) {
        sel.tuiAnchor.direction = dir > 0 ? "down" : "up";
      }

      if (term.modes.mouseTrackingMode !== "none") {
        const midCol = Math.max(1, Math.floor(term.cols / 2));
        const midRow = Math.max(1, Math.floor(term.rows / 2));
        const enc =
          (term as unknown as XtermInternal)._core?.coreMouseService
            ?.activeEncoding ?? "SGR";
        const btn = dir < 0 ? 64 : 65;
        const unit =
          enc === "DEFAULT"
            ? `\x1b[M${String.fromCharCode(
                32 + btn,
                Math.min(255, 32 + midCol),
                Math.min(255, 32 + midRow)
              )}`
            : `\x1b[<${btn};${midCol};${midRow}M`;
        void ptyWrite(paneId, unit.repeat(steps));
      } else {
        const unit = `\x1b${term.modes.applicationCursorKeysMode ? "O" : "["}${
          dir < 0 ? "A" : "B"
        }`;
        void ptyWrite(paneId, unit.repeat(steps));
      }
    };

    const writeParsedDisposable = term.onWriteParsed(() => {
      if (
        !sel.isPointerSelecting &&
        !term.hasSelection() &&
        sel.retainedText &&
        term.modes.mouseTrackingMode !== "none"
      ) {
        restoreVisualSelectionIfNeeded();
        return;
      }
      if (
        sel.isPointerSelecting &&
        sel.pendingTuiBeforeLines &&
        sel.tuiAnchor &&
        term.buffer.active.type === "alternate"
      ) {
        const before = sel.pendingTuiBeforeLines;
        const after = readViewportLines();
        let topRow = 0;
        while (topRow < term.rows && before[topRow] === after[topRow]) {
          topRow += 1;
        }
        let botRow = term.rows - 1;
        while (botRow >= topRow && before[botRow] === after[botRow]) {
          botRow -= 1;
        }
        if (topRow <= botRow) {
          sel.tuiBoundaryDir = 0;
          const maxShift = Math.min(10, botRow - topRow + 1);
          if (sel.pendingTuiScrollDir > 0) {
            let bestK = 1;
            let bestMatches = 0;
            for (let k = 1; k <= maxShift; k += 1) {
              let matches = 0;
              for (let r = topRow; r <= botRow - k; r += 1) {
                if (before[r + k].trim().length > 0 && before[r + k] === after[r]) {
                  matches += 1;
                }
              }
              if (matches > bestMatches) {
                bestMatches = matches;
                bestK = k;
              }
            }
            const k = bestMatches >= 1 ? bestK : 1;
            sel.pendingTuiBeforeLines = null;
            if (sel.tuiAnchor.direction !== "up" && sel.tuiAnchor.row >= topRow) {
              const nextRow = sel.tuiAnchor.row - k;
              if (nextRow < topRow) {
                const offEnd = Math.min(botRow, topRow + k - 1);
                for (let r = sel.tuiAnchor.row; r <= offEnd; r += 1) {
                  sel.tuiPrefixLines.push(
                    r === sel.tuiAnchor.row
                      ? before[r].slice(sel.tuiAnchor.col)
                      : before[r]
                  );
                }
                sel.tuiAnchor.row = topRow;
                sel.tuiAnchor.col = 0;
              } else {
                sel.tuiAnchor.row = nextRow;
              }
            }
          } else if (sel.pendingTuiScrollDir < 0) {
            let bestK = 1;
            let bestMatches = 0;
            for (let k = 1; k <= maxShift; k += 1) {
              let matches = 0;
              for (let r = topRow + k; r <= botRow; r += 1) {
                if (before[r - k].trim().length > 0 && before[r - k] === after[r]) {
                  matches += 1;
                }
              }
              if (matches > bestMatches) {
                bestMatches = matches;
                bestK = k;
              }
            }
            const k = bestMatches >= 1 ? bestK : 1;
            sel.pendingTuiBeforeLines = null;
            if (sel.tuiAnchor.direction === "up" && sel.tuiAnchor.row <= botRow) {
              const nextRow = sel.tuiAnchor.row + k;
              if (nextRow > botRow) {
                const offStart = Math.max(topRow, botRow - k + 1);
                const chunk: string[] = [];
                for (let r = offStart; r <= sel.tuiAnchor.row; r += 1) {
                  chunk.push(
                    r === sel.tuiAnchor.row
                      ? before[r].slice(0, sel.tuiAnchor.col)
                      : before[r]
                  );
                }
                sel.tuiSuffixLines = [...chunk, ...sel.tuiSuffixLines];
                sel.tuiAnchor.row = botRow;
                sel.tuiAnchor.col = term.cols;
              } else {
                sel.tuiAnchor.row = nextRow;
              }
            }
          }
          const selService = (term as unknown as XtermInternal)._core
            ?._selectionService;
          if (selService?._model) {
            selService._model.selectionStart = [
              sel.tuiAnchor.col,
              sel.tuiAnchor.row,
            ];
          }
          extendSelectionAtPointer();
          recordSelectionRange(entry);
          composeSelectionText(entry);
        } else {
          sel.tuiBoundaryDir = sel.pendingTuiScrollDir;
          sel.pendingTuiBeforeLines = null;
        }
      }
    });

    let wheelRemainderPx = 0;
    let pendingWheelLines = 0;
    let pendingWheelSelecting = false;
    let wheelScrollRafId: number | null = null;
    const flushWheelScroll = () => {
      wheelScrollRafId = null;
      const lines = pendingWheelLines;
      const selecting = pendingWheelSelecting;
      pendingWheelLines = 0;
      pendingWheelSelecting = false;
      if (lines === 0) return;
      term.scrollLines(lines);
      if (selecting) {
        extendSelectionAtPointer();
        recordSelectionRange(entry);
        composeSelectionText(entry);
      }
    };

    const handleWheelCapture = (e: WheelEvent) => {
      cancelLongPress();
      if (e.ctrlKey || e.metaKey) return;
      if (e.deltaY === 0) return;
      const lineHeightPx = Math.max(16, (term.options.fontSize ?? 14) * 1.24);
      const { lines, remainderPx } = accumulateWheelLines(
        wheelRemainderPx,
        e.deltaY,
        e.deltaMode,
        lineHeightPx
      );
      wheelRemainderPx = remainderPx;
      const dir: -1 | 1 = e.deltaY < 0 ? -1 : 1;

      if (sel.isPointerSelecting) {
        e.preventDefault();
        e.stopPropagation();
        sel.hasDragged = true;
        sel.tuiBoundaryDir = 0;
        if (lines === 0) return;
        if (term.buffer.active.type === "normal" && term.buffer.active.baseY > 0) {
          pendingWheelLines += lines;
          pendingWheelSelecting = true;
          if (wheelScrollRafId === null) {
            wheelScrollRafId = window.requestAnimationFrame(flushWheelScroll);
          }
        } else {
          sendTuiScrollAndTrackSelection(dir, Math.abs(lines));
        }
        return;
      }

      if (
        term.buffer.active.type === "normal" &&
        term.buffer.active.baseY > 0 &&
        term.modes.mouseTrackingMode !== "none" &&
        (term.hasSelection() ||
          term.buffer.active.viewportY < term.buffer.active.baseY)
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (lines === 0) return;
        pendingWheelLines += lines;
        if (wheelScrollRafId === null) {
          wheelScrollRafId = window.requestAnimationFrame(flushWheelScroll);
        }
      }
    };
    host.addEventListener("wheel", handleWheelCapture, {
      capture: true,
      passive: false,
    });

    let edgeScrollRafId: number | null = null;
    let edgeLastTs = 0;
    let edgeLineBudget = 0;
    let edgeLastTuiScrollTs = 0;
    const stopEdgeScrollTimer = () => {
      if (edgeScrollRafId !== null) {
        window.cancelAnimationFrame(edgeScrollRafId);
        edgeScrollRafId = null;
      }
      edgeLastTs = 0;
      edgeLineBudget = 0;
    };
    const stepEdgeScroll = (ts: number) => {
      edgeScrollRafId = null;
      if (!sel.isPointerSelecting || !sel.hasDragged) {
        stopEdgeScrollTimer();
        return;
      }
      const dtSec =
        edgeLastTs > 0 ? Math.min(0.1, Math.max(0.001, (ts - edgeLastTs) / 1000)) : 0.016;
      edgeLastTs = ts;

      const screenEl = host.querySelector<HTMLElement>(".xterm-screen") ?? host;
      const rect = screenEl.getBoundingClientRect();
      const edgeZone = 4;
      const dir: -1 | 0 | 1 =
        sel.lastClientY < rect.top + edgeZone
          ? -1
          : sel.lastClientY > rect.bottom - edgeZone
            ? 1
            : 0;
      if (dir === 0) {
        sel.tuiBoundaryDir = 0;
        edgeLineBudget = 0;
      } else if (term.buffer.active.type === "normal" && term.buffer.active.baseY > 0) {
        const fast =
          sel.lastClientY < rect.top - 10 || sel.lastClientY > rect.bottom + 10;
        const linesPerSec = fast ? 36 : 14;
        edgeLineBudget += linesPerSec * dtSec;
        const wholeLines = Math.floor(edgeLineBudget);
        if (wholeLines >= 1) {
          edgeLineBudget -= wholeLines;
          term.scrollLines(dir * wholeLines);
          extendSelectionAtPointer();
          recordSelectionRange(entry);
          composeSelectionText(entry);
        }
      } else if (
        (term.buffer.active.type === "alternate" ||
          term.modes.mouseTrackingMode !== "none") &&
        sel.tuiBoundaryDir !== dir &&
        !sel.pendingTuiBeforeLines &&
        ts - edgeLastTuiScrollTs >= 80
      ) {
        edgeLastTuiScrollTs = ts;
        sendTuiScrollAndTrackSelection(dir, 1);
      }

      edgeScrollRafId = window.requestAnimationFrame(stepEdgeScroll);
    };
    const startEdgeScrollTimer = () => {
      if (edgeScrollRafId !== null) return;
      edgeLastTs = 0;
      edgeLineBudget = 0;
      edgeScrollRafId = window.requestAnimationFrame(stepEdgeScroll);
    };

    const dataDisposable = term.onData((data) => {
      const isAutoReply =
        data === "\x1b[I" ||
        data === "\x1b[O" ||
        /^\x1b\[(?:\??\d+;\d+R|[?>][\d;]*c|\??\d+n|\??[\d;]+\$y|<\d+;\d+;\d+[Mm])/.test(
          data
        ) ||
        data.startsWith("\x1b[M") ||
        data.startsWith("\x1b]") ||
        data.startsWith("\x1bP");
      if (!isAutoReply) {
        lastHeavyFlushAt.delete(paneId);
        if (
          term.buffer.active.type === "normal" &&
          term.buffer.active.viewportY < term.buffer.active.baseY
        ) {
          term.scrollToBottom();
        }
      }
      void ptyWrite(paneId, data);

      if (!data.startsWith("\x1b")) {
        for (const ch of data) {
          if (ch === "\r" || ch === "\n") {
            const submitted = lineBufferRef.current.trim();
            if (submitted.length > 0) {
              if (!isTerminalTui(paneId) && !viewportHasAiCliComposer(term)) {
                entry.launchedAiCli = isAiCliLaunchCommand(submitted);
              }
              onCommandEnteredRef.current(paneId, submitted);
            }
            lineBufferRef.current = "";
          } else if (ch === "\x7f" || ch === "\b") {
            lineBufferRef.current = lineBufferRef.current.slice(0, -1);
          } else if (ch === "\x03" || ch === "\x15") {
            lineBufferRef.current = "";
          } else if (ch >= " ") {
            lineBufferRef.current += ch;
          }
        }
      }
    });

    const textarea = host.querySelector("textarea");
    const handleTextareaFocus = () => {
      onFocusRef.current(paneId);
    };
    textarea?.addEventListener("focus", handleTextareaFocus);

    let resizeRafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeRafId !== null) {
        window.cancelAnimationFrame(resizeRafId);
      }
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = null;
        syncFitAndSpawnOrResize();
      });
    });
    observer.observe(host);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (resizeRafId !== null) {
        window.cancelAnimationFrame(resizeRafId);
      }
      if (ptyResizeTimerRef.current !== null) {
        window.clearTimeout(ptyResizeTimerRef.current);
        ptyResizeTimerRef.current = null;
      }
      appliedTypoRef.current = null;
      if (wheelScrollRafId !== null) {
        window.cancelAnimationFrame(wheelScrollRafId);
        wheelScrollRafId = null;
      }
      cancelLongPress();
      stopEdgeScrollTimer();
      observer.disconnect();
      host.removeEventListener("paste", handleDomPaste, true);
      host.removeEventListener("copy", handleDomCopy, true);
      host.removeEventListener("mousedown", handleMouseDownCapture, true);
      host.removeEventListener("mousemove", handleMouseMoveCapture, true);
      host.removeEventListener("mouseup", handleMouseUpCapture, true);
      host.removeEventListener("wheel", handleWheelCapture, true);
      window.removeEventListener("mousemove", handleWindowMouseMove);
      window.removeEventListener("mouseup", handleWindowMouseUp);
      window.removeEventListener("pointerup", handleWindowPointerEndCapture, true);
      window.removeEventListener("mouseup", handleWindowPointerEndCapture, true);
      window.removeEventListener("keydown", handleWindowKeyModifier);
      window.removeEventListener("keyup", handleWindowKeyModifier);
      window.removeEventListener("blur", handleWindowBlur);
      host.classList.remove("is-ctrl-held");
      textarea?.removeEventListener("focus", handleTextareaFocus);
      selDisposable.dispose();
      titleDisposable.dispose();
      linkProviderDisposable.dispose();
      decrqmDisposable.dispose();
      writeParsedDisposable.dispose();
      dataDisposable.dispose();
      pendingWrites.delete(paneId);
      pendingWriteBytes.delete(paneId);
      paneVisible.delete(paneId);
      syncHoldSince.delete(paneId);
      syncTail.delete(paneId);
      syncActive.delete(paneId);
      lastHeavyFlushAt.delete(paneId);
      terminalRegistry.delete(paneId);
      if (activeDropPaneId === paneId) {
        activeDropPaneId = null;
      }
      if (terminalRegistry.size === 0) {
        if (writeFlushRafId !== null) {
          window.cancelAnimationFrame(writeFlushRafId);
          writeFlushRafId = null;
        }
        if (syncFallbackTimerId !== null) {
          window.clearTimeout(syncFallbackTimerId);
          syncFallbackTimerId = null;
        }
        if (heavyPaceTimerId !== null) {
          window.clearTimeout(heavyPaceTimerId);
          heavyPaceTimerId = null;
        }
        if (hiddenFlushTimerId !== null) {
          window.clearTimeout(hiddenFlushTimerId);
          hiddenFlushTimerId = null;
        }
      }
      canvasAddon = null;
      // Defer term.dispose() one macrotask so xterm Viewport's constructor setTimeout(syncScrollArea)
      // runs before RenderService._renderer.value is cleared on StrictMode / instant unmount.
      window.setTimeout(() => {
        try {
          term.dispose();
        } catch {
          // Ignore post-unmount renderer teardown errors
        }
      }, 0);
      spawnedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId]);

  useEffect(() => {
    const entry = terminalRegistry.get(paneId);
    const host = hostRef.current;
    if (!entry) return;

    paneVisible.set(paneId, isVisible);
    if (isVisible && pendingWrites.has(paneId)) {
      flushPendingWrites(false);
    }

    const needsTransparency =
      config.surface_style !== "solid" ||
      config.opacity < 0.999 ||
      config.ambient_gradient;
    const presetTheme = resolveXtermTheme(config.preset);
    if (entry.term.options.allowTransparency !== needsTransparency) {
      entry.term.options.allowTransparency = needsTransparency;
    }
    entry.term.options.minimumContrastRatio = 4.5;
    entry.term.options.theme = presetTheme;
    entry.term.options.cursorStyle = config.cursor_style;

    if (!isVisible || !host || host.clientWidth < 20 || host.clientHeight < 20) {
      return;
    }

    const prevTypo = appliedTypoRef.current;
    const resolvedFont = resolveTerminalFontFamily(config.font_family);
    const typoChanged =
      !prevTypo ||
      prevTypo.fontSize !== config.font_size ||
      prevTypo.fontFamily !== resolvedFont ||
      prevTypo.padding !== config.padding;

    const buf = entry.term.buffer.active;
    const stickToBottom = buf.viewportY >= buf.baseY || isTerminalTui(paneId);

    const remeasureCharSize = () => {
      (
        entry.term as unknown as {
          _core?: { _charSizeService?: { measure?: () => void } };
        }
      )._core?._charSizeService?.measure?.();
    };

    const schedulePtyResize = (
      rows: number,
      cols: number,
      debounce: boolean
    ) => {
      if (ptyResizeTimerRef.current !== null) {
        window.clearTimeout(ptyResizeTimerRef.current);
        ptyResizeTimerRef.current = null;
      }
      if (debounce) {
        ptyResizeTimerRef.current = window.setTimeout(() => {
          ptyResizeTimerRef.current = null;
          void ptyResize(paneId, rows, cols);
        }, 60);
      } else {
        void ptyResize(paneId, rows, cols);
      }
    };

    if (typoChanged) {
      appliedTypoRef.current = {
        fontSize: config.font_size,
        fontFamily: resolvedFont,
        padding: config.padding,
      };
      clearRetainedSelection(entry.sel);
      entry.term.clearSelection();
      entry.term.options.fontSize = config.font_size;
      entry.term.options.fontFamily = resolvedFont;
      remeasureCharSize();
      entry.canvas?.clearTextureAtlas();
    }

    let cancelled = false;
    const id = window.requestAnimationFrame(() => {
      if (cancelled) return;
      try {
        entry.fit.fit();
        if (typoChanged || stickToBottom) {
          if (stickToBottom) {
            entry.term.scrollToBottom();
          }
          entry.term.refresh(0, Math.max(0, entry.term.rows - 1));
        }
        const rows = Math.max(2, entry.term.rows);
        const cols = Math.max(10, entry.term.cols);
        if (!spawnedRef.current) {
          spawnedRef.current = true;
          lastSizeRef.current = { rows, cols };
          void ptySpawn(paneId, rows, cols, config.shell, initialCwdRef.current);
        } else if (
          lastSizeRef.current.rows !== rows ||
          lastSizeRef.current.cols !== cols
        ) {
          lastSizeRef.current = { rows, cols };
          schedulePtyResize(rows, cols, typoChanged);
        }
      } catch {
        // Ignore transient layout measurements
      }
    });

    if (typoChanged && typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (cancelled) return;
        if (!host.isConnected || host.clientWidth < 20 || host.clientHeight < 20) {
          return;
        }
        try {
          remeasureCharSize();
          entry.canvas?.clearTextureAtlas();
          entry.fit.fit();
          const stickNow =
            entry.term.buffer.active.viewportY >= entry.term.buffer.active.baseY ||
            isTerminalTui(paneId);
          if (stickNow) {
            entry.term.scrollToBottom();
          }
          entry.term.refresh(0, Math.max(0, entry.term.rows - 1));
          const rows = Math.max(2, entry.term.rows);
          const cols = Math.max(10, entry.term.cols);
          if (
            spawnedRef.current &&
            (lastSizeRef.current.rows !== rows || lastSizeRef.current.cols !== cols)
          ) {
            lastSizeRef.current = { rows, cols };
            schedulePtyResize(rows, cols, true);
          }
        } catch {
          // Ignore transient layout measurements
        }
      });
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(id);
    };
  }, [
    paneId,
    config.preset,
    config.surface_style,
    config.opacity,
    config.ambient_gradient,
    config.font_size,
    config.font_family,
    config.cursor_style,
    config.padding,
    config.shell,
    isVisible,
  ]);

  useEffect(() => {
    if (isActive && isVisible) {
      activeDropPaneId = paneId;
      bindGlobalFileDrop();
      const entry = terminalRegistry.get(paneId);
      if (entry) {
        const id = window.requestAnimationFrame(() => {
          const activeEl = document.activeElement;
          if (
            activeEl instanceof HTMLElement &&
            (activeEl.classList.contains("tab-pill-rename-input") ||
              activeEl.closest(
                ".modal-backdrop, .quick-overlay, .ai-bar, .tab-identity-popover, .terminal-search-bar"
              ))
          ) {
            return;
          }
          entry.term.focus();
        });
        return () => window.cancelAnimationFrame(id);
      }
    }
  }, [paneId, isActive, isVisible]);

  return (
    <div
      className={`terminal-pane${isSplit ? " is-split" : ""}${
        isSplit && isActive ? " is-active-split" : ""
      }${isDraggingSource ? " is-dragging-source" : ""}`}
      style={layoutStyle}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
      onMouseDown={() => {
        if (!isActive) {
          onFocusRef.current(paneId);
        }
      }}
      data-pane-id={paneId}
    >
      <div
        className="terminal-pane-body"
        style={{ padding: `${config.padding}px` }}
      >
        <div
          ref={hostRef}
          className="terminal-xterm-host"
          onContextMenu={(e) => {
            if (e.shiftKey) return;
            e.preventDefault();
            e.stopPropagation();
            onFocusRef.current(paneId);
            onOpenContextMenuRef.current(e.clientX, e.clientY, paneId);
          }}
        />
      </div>
    </div>
  );
};

export const TerminalPane = React.memo(
  TerminalPaneInner,
  areTerminalPanePropsEqual
);
