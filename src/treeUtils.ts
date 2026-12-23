import type {
  DockZone,
  FloatingPinPosition,
  SplitDirection,
  SplitNode,
  TabIconId,
  TerminalSession,
  TerminalTab,
} from "./types";

export const TAB_ICON_OPTIONS: ReadonlyArray<{
  id: TabIconId;
  label: string;
}> = [
  { id: "auto", label: "Auto (App)" },
  { id: "terminal", label: "Shell" },
  { id: "sparkles", label: "Antigravity / AI" },
  { id: "bot", label: "Claude / Agent" },
  { id: "cpu", label: "Codex / Ollama" },
  { id: "code", label: "Code / Dev" },
  { id: "file-edit", label: "Nano / Notes" },
  { id: "file-code", label: "Vim / Editor" },
  { id: "git-branch", label: "Git" },
  { id: "activity", label: "Monitor" },
  { id: "container", label: "Docker / K8s" },
  { id: "server", label: "SSH / Server" },
  { id: "folder", label: "Files" },
  { id: "flame", label: "Build / Hot" },
];

const TAB_ICON_SET = new Set<string>(TAB_ICON_OPTIONS.map((o) => o.id));

export function isValidTabIconId(val: unknown): val is TabIconId {
  return typeof val === "string" && TAB_ICON_SET.has(val);
}

export const TUI_BAR_CELLS = 22;

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function renderTuiBlockBar(
  ratio: number,
  cells = TUI_BAR_CELLS
): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * cells);
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, cells - filled))}`;
}

export function computeAccentContrast(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return "#ffffff";
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.34 ? "#0a0a0a" : "#ffffff";
}

let idSeq = 1;

export function nextId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq}`;
}

function bumpIdSeqFromId(id: string): void {
  const match = /-(\d+)$/.exec(id);
  if (match) {
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num >= idSeq) {
      idSeq = num + 1;
    }
  }
}

export const MAX_RESTORED_PANES = 48;

const VALID_ID_RE = /^[\x21-\x7e]{1,128}$/;

export function sanitizeSessionLabel(raw: string, maxLen = 64): string {
  const cleaned = raw
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return Array.from(cleaned).slice(0, maxLen).join("").trim();
}

function normalizeSplitNode(
  node: unknown,
  seenNodeIds: Set<string>,
  depth = 0
): SplitNode | null {
  if (depth > 16 || !node || typeof node !== "object") return null;
  const candidate = node as Record<string, unknown>;
  if (candidate.type === "leaf") {
    if (
      typeof candidate.paneId !== "string" ||
      !VALID_ID_RE.test(candidate.paneId) ||
      seenNodeIds.has(candidate.paneId)
    ) {
      return null;
    }
    seenNodeIds.add(candidate.paneId);
    return { type: "leaf", paneId: candidate.paneId };
  }
  if (candidate.type === "split") {
    if (
      typeof candidate.id !== "string" ||
      !VALID_ID_RE.test(candidate.id) ||
      seenNodeIds.has(candidate.id) ||
      (candidate.direction !== "horizontal" &&
        candidate.direction !== "vertical")
    ) {
      return null;
    }
    seenNodeIds.add(candidate.id);
    const first = normalizeSplitNode(candidate.first, seenNodeIds, depth + 1);
    if (!first) return null;
    const second = normalizeSplitNode(candidate.second, seenNodeIds, depth + 1);
    if (!second) return null;
    const rawRatio = candidate.ratio;
    const ratio =
      typeof rawRatio === "number" && Number.isFinite(rawRatio)
        ? Math.min(0.9, Math.max(0.1, rawRatio))
        : undefined;
    return {
      type: "split",
      id: candidate.id,
      direction: candidate.direction,
      ...(ratio !== undefined ? { ratio } : {}),
      first,
      second,
    };
  }
  return null;
}

function bumpIdSeqFromNode(node: SplitNode): void {
  if (node.type === "leaf") {
    bumpIdSeqFromId(node.paneId);
    return;
  }
  bumpIdSeqFromId(node.id);
  bumpIdSeqFromNode(node.first);
  bumpIdSeqFromNode(node.second);
}

export const FLOATING_PIN_OPTIONS: {
  id: FloatingPinPosition;
  label: string;
}[] = [
  { id: "top-left", label: "Pin top-left" },
  { id: "top-right", label: "Pin top-right" },
  { id: "center", label: "Pin center" },
  { id: "bottom-left", label: "Pin bottom-left" },
  { id: "bottom-right", label: "Pin bottom-right" },
];

export function clampFloatingSize(size: { w: number; h: number }): {
  w: number;
  h: number;
} {
  return {
    w: Math.min(96, Math.max(28, Math.round(size.w))),
    h: Math.min(94, Math.max(24, Math.round(size.h))),
  };
}

export function getDefaultFloatingSize(pin: FloatingPinPosition): {
  w: number;
  h: number;
} {
  return pin === "center" ? { w: 76, h: 72 } : { w: 46, h: 44 };
}

export function collectLeafIds(node: SplitNode): string[] {
  if (node.type === "leaf") return [node.paneId];
  return [...collectLeafIds(node.first), ...collectLeafIds(node.second)];
}

export function parseSavedSessions(
  raw: string
): { sessions: TerminalSession[]; activeSessionId: string } | null {
  try {
    const parsed = JSON.parse(raw) as {
      sessions?: unknown;
      activeSessionId?: unknown;
    };
    if (
      !parsed ||
      !Array.isArray(parsed.sessions) ||
      parsed.sessions.length === 0
    ) {
      return null;
    }

    const validSessions: TerminalSession[] = [];
    const seenSessionIds = new Set<string>();
    const seenTabIds = new Set<string>();
    const seenNodeIds = new Set<string>();
    let restoredPanes = 0;
    for (const item of parsed.sessions) {
      if (!item || typeof item !== "object") return null;
      const s = item as Partial<TerminalSession>;
      if (
        typeof s.id !== "string" ||
        !VALID_ID_RE.test(s.id) ||
        seenSessionIds.has(s.id) ||
        typeof s.name !== "string" ||
        !Array.isArray(s.tabs) ||
        s.tabs.length === 0
      ) {
        return null;
      }
      const cleanSessionName = sanitizeSessionLabel(s.name, 64);
      if (!cleanSessionName) {
        return null;
      }

      const validTabs: TerminalTab[] = [];
      let cappedByPaneLimit = false;
      for (const tabItem of s.tabs) {
        if (!tabItem || typeof tabItem !== "object") continue;
        const t = tabItem as Partial<TerminalTab>;
        if (
          typeof t.id !== "string" ||
          !VALID_ID_RE.test(t.id) ||
          seenTabIds.has(t.id) ||
          typeof t.title !== "string"
        ) {
          continue;
        }
        const cleanTabTitle = sanitizeSessionLabel(t.title, 48);
        if (!cleanTabTitle) continue;
        const candidateNodes = new Set(seenNodeIds);
        const normalizedRoot = normalizeSplitNode(t.root, candidateNodes);
        if (!normalizedRoot) continue;
        const leafIds = collectLeafIds(normalizedRoot);
        if (leafIds.length === 0) continue;
        if (restoredPanes + leafIds.length > MAX_RESTORED_PANES) {
          cappedByPaneLimit = true;
          continue;
        }
        for (const nid of candidateNodes) seenNodeIds.add(nid);
        seenTabIds.add(t.id);
        restoredPanes += leafIds.length;
        const activePaneId =
          typeof t.activePaneId === "string" && leafIds.includes(t.activePaneId)
            ? t.activePaneId
            : leafIds[0];
        bumpIdSeqFromId(t.id);
        bumpIdSeqFromNode(normalizedRoot);
        const restoredIcon = isValidTabIconId(t.icon) ? t.icon : undefined;
        const restoredCustomTitle =
          typeof t.customTitle === "boolean"
            ? t.customTitle
            : !/^Shell \d+$/.test(cleanTabTitle);
        validTabs.push({
          id: t.id,
          title: cleanTabTitle,
          ...(restoredCustomTitle ? { customTitle: true } : {}),
          ...(restoredIcon && restoredIcon !== "auto" ? { icon: restoredIcon } : {}),
          root: normalizedRoot,
          activePaneId,
        });
      }

      if (validTabs.length === 0) {
        if (cappedByPaneLimit && validSessions.length > 0) {
          break;
        }
        return null;
      }

      seenSessionIds.add(s.id);

      bumpIdSeqFromId(s.id);
      const activeTabId =
        typeof s.activeTabId === "string" &&
        validTabs.some((t) => t.id === s.activeTabId)
          ? s.activeTabId
          : validTabs[0].id;

      let paneCwds: Record<string, string> | undefined;
      if (
        s.paneCwds &&
        typeof s.paneCwds === "object" &&
        !Array.isArray(s.paneCwds)
      ) {
        const filtered: Record<string, string> = {};
        for (const [k, v] of Object.entries(
          s.paneCwds as Record<string, unknown>
        )) {
          if (
            typeof k === "string" &&
            k.length > 0 &&
            typeof v === "string" &&
            v.trim().length > 0
          ) {
            filtered[k] = v;
          }
        }
        if (Object.keys(filtered).length > 0) {
          paneCwds = filtered;
        }
      }

      validSessions.push({
        id: s.id,
        name: cleanSessionName,
        tabs: validTabs,
        activeTabId,
        floatingPaneId: null,
        floatingVisible: false,
        createdAt: typeof s.createdAt === "number" ? s.createdAt : Date.now(),
        ...(paneCwds ? { paneCwds } : {}),
      });
    }

    if (validSessions.length === 0) return null;

    const activeSessionId =
      typeof parsed.activeSessionId === "string" &&
      validSessions.some((s) => s.id === parsed.activeSessionId)
        ? parsed.activeSessionId
        : validSessions[0].id;

    return { sessions: validSessions, activeSessionId };
  } catch {
    return null;
  }
}

export function splitLeaf(
  node: SplitNode,
  targetPaneId: string,
  newPaneId: string,
  direction: SplitDirection
): SplitNode {
  if (node.type === "leaf") {
    if (node.paneId !== targetPaneId) return node;
    return {
      type: "split",
      id: nextId("split"),
      direction,
      first: node,
      second: { type: "leaf", paneId: newPaneId },
    };
  }
  const nextFirst = splitLeaf(node.first, targetPaneId, newPaneId, direction);
  if (nextFirst !== node.first) {
    return { ...node, first: nextFirst };
  }
  const nextSecond = splitLeaf(node.second, targetPaneId, newPaneId, direction);
  if (nextSecond !== node.second) {
    return { ...node, second: nextSecond };
  }
  return node;
}

export function removeLeaf(
  node: SplitNode,
  targetPaneId: string
): SplitNode | null {
  if (node.type === "leaf") {
    return node.paneId === targetPaneId ? null : node;
  }
  const nextFirst = removeLeaf(node.first, targetPaneId);
  if (nextFirst === null) return node.second;
  if (nextFirst !== node.first) return { ...node, first: nextFirst };

  const nextSecond = removeLeaf(node.second, targetPaneId);
  if (nextSecond === null) return node.first;
  if (nextSecond !== node.second) return { ...node, second: nextSecond };

  return node;
}

export function createTab(indexLabel: number): TerminalTab {
  const paneId = nextId("pane");
  return {
    id: nextId("tab"),
    title: `Shell ${indexLabel}`,
    root: { type: "leaf", paneId },
    activePaneId: paneId,
  };
}

export function createSession(name: string): TerminalSession {
  const firstTab = createTab(1);
  return {
    id: nextId("session"),
    name: sanitizeSessionLabel(name, 64) || "main",
    tabs: [firstTab],
    activeTabId: firstTab.id,
    floatingPaneId: null,
    floatingVisible: false,
    createdAt: Date.now(),
  };
}

const AI_CLI_LAUNCH_RE =
  /(?:^|[\s/\\])(?:agy|antigravity|antigravity-cli|claude|claude-code|codex|gemini|gemini-cli|opencode|aider|goose|amp|crush|cline|qwen-code|gh-copilot)(?:\.(?:exe|cmd|bat|ps1))?(?=\s|$)|(?:^|\s)ollama(?:\.exe)?\s+run(?:\s|$)/i;

const AI_CLI_TITLE_RE =
  /\b(?:claude(?:\s+code)?|antigravity|agy|codex|gemini(?:\s+cli)?|opencode|aider|goose)\b|^\s*[✳✦]\s/i;

const CLI_PAREN_HINT_RE =
  /\s*\(\s*(?:press\s+)?(?:ctrl|cmd|alt)\s*\+\s*(?:[a-z0-9]{1,2}|enter|tab|space)\s+to\s+(?:expand|collapse|toggle|view|show|hide|inspect|open|run in background|background)[^()]*\)/gi;

const CLI_BARE_HINT_RE =
  /(?:^|[\s·•—–-])(?:press\s+)?(?:ctrl|cmd)\s*\+\s*[ore]\s+to\s+(?:expand|collapse|toggle|view|show|hide)\b/gi;

export function isAiCliLaunchCommand(submitted: string): boolean {
  const trimmed = submitted.trim();
  if (!trimmed) return false;
  return AI_CLI_LAUNCH_RE.test(trimmed);
}

export function isAiCliTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  return AI_CLI_TITLE_RE.test(trimmed);
}

export function selectionHasAiCliMarkersJs(text: string): boolean {
  CLI_PAREN_HINT_RE.lastIndex = 0;
  CLI_BARE_HINT_RE.lastIndex = 0;
  if (CLI_PAREN_HINT_RE.test(text) || CLI_BARE_HINT_RE.test(text)) {
    return true;
  }
  return /^\s*(?:○ Thought for |● (?:Ran|Edited|Read|Wrote|Used) |⏺ |⎿ )/m.test(
    text
  );
}

function unwrapTuiBoxBordersJs(lines: string[]): string[] {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 2) return lines;
  const allLeft = nonEmpty.every((l) => /^[│┃]/.test(l.trimStart()));
  const allRight = nonEmpty.every((l) => /[│┃]$/.test(l.trimEnd()));
  if (!allLeft && !allRight) return lines;
  return lines.map((l) => {
    let s = l;
    if (allLeft) s = s.trimStart().replace(/^[│┃]/, "");
    if (allRight) s = s.trimEnd().replace(/[│┃]$/, "");
    return s;
  });
}

export function sanitizeCliCopyTextJs(raw: string): string {
  const normalized = raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/\0/g, "");
  const lines = unwrapTuiBoxBordersJs(normalized.split("\n"));
  const out: string[] = [];
  let fenceIndent: number | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (fenceIndent !== null) {
      if (trimmed.startsWith("```")) {
        fenceIndent = null;
        out.push(trimmed);
        continue;
      }
      const lead = line.length - line.trimStart().length;
      out.push(line.slice(Math.min(lead, fenceIndent)).trimEnd());
      continue;
    }
    if (trimmed.startsWith("```")) {
      fenceIndent = line.length - line.trimStart().length;
      out.push(trimmed);
      continue;
    }
    if (/^[─━═]{16,}$/.test(trimmed)) continue;

    CLI_PAREN_HINT_RE.lastIndex = 0;
    CLI_BARE_HINT_RE.lastIndex = 0;
    const withoutHints = line
      .replace(CLI_PAREN_HINT_RE, "")
      .replace(CLI_BARE_HINT_RE, "");
    const hadHint = withoutHints !== line;
    const cleaned = withoutHints.trim().replace(/[·•]+$/, "").trim();
    if (hadHint && !cleaned) continue;

    if (!cleaned) {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
    } else {
      out.push(cleaned);
    }
  }

  while (out.length > 0 && out[0] === "") out.shift();
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out.join("\n").trim();
}

const SYNC_START = "\x1b[?2026h";
const SYNC_END = "\x1b[?2026l";
const SYNC_TAIL_LEN = SYNC_START.length - 1;

export function scanSyncOutputState(
  prevTail: string,
  chunk: string,
  inSync: boolean
): { inSync: boolean; nextTail: string } {
  const combined = prevTail + chunk;
  const lastBegin = combined.lastIndexOf(SYNC_START);
  const lastEnd = combined.lastIndexOf(SYNC_END);
  const nextInSync =
    lastBegin === -1 && lastEnd === -1 ? inSync : lastBegin > lastEnd;
  const nextTail =
    combined.length > SYNC_TAIL_LEN
      ? combined.slice(-SYNC_TAIL_LEN)
      : combined;
  return { inSync: nextInSync, nextTail };
}

export interface RefreshTimings {
  hz: number;
  frameMs: number;
  syncMaxHoldMs: number;
}

export function computeRefreshTimings(rawHz: number): RefreshTimings {
  const hz =
    Number.isFinite(rawHz) && rawHz > 0
      ? Math.max(30, Math.min(360, Math.round(rawHz)))
      : 60;
  const frameMs = 1000 / hz;
  // Hold open DEC Mode 2026 frames for ~2 native display frames (12ms..34ms).
  const syncMaxHoldMs = Math.round(Math.max(12, Math.min(34, frameMs * 2)));
  return { hz, frameMs, syncMaxHoldMs };
}

export interface RawBufferLineLike {
  _data?: Uint32Array;
  _combined?: Record<number, string>;
  _extendedAttrs?: Record<number, { ext?: number; urlId?: number } | undefined>;
}

/**
 * Fast 32-bit FNV-1a-style row fingerprint over xterm's typed `BufferLine._data`
 * (`3 * cols` uint32 words) plus any multi-codepoint grapheme or extended underline entries.
 * Returns a non-zero signed 32-bit integer (`0` is reserved for "uninitialized").
 */
export function hashBufferRowData(
  line: RawBufferLineLike | null | undefined,
  cols: number
): number {
  const data = line?._data;
  if (!data) return 0;
  const limit = Math.min(data.length, cols * 3);
  let h = -2128831035; // 0x811c9dc5 signed 32-bit
  for (let i = 0; i < limit; i += 1) {
    h = Math.imul(h ^ data[i], 16777619);
  }
  const combined = line._combined;
  if (combined) {
    for (const k in combined) {
      if (Object.prototype.hasOwnProperty.call(combined, k)) {
        const col = Number(k);
        if (col >= 0 && col < cols) {
          h = Math.imul(h ^ (col + 17), 16777619);
          const s = combined[col];
          for (let j = 0; j < s.length; j += 1) {
            h = Math.imul(h ^ s.charCodeAt(j), 16777619);
          }
        }
      }
    }
  }
  const extAttrs = line._extendedAttrs;
  if (extAttrs) {
    for (const k in extAttrs) {
      if (Object.prototype.hasOwnProperty.call(extAttrs, k)) {
        const col = Number(k);
        const entry = extAttrs[col];
        const extVal = entry?.ext ?? 0;
        const urlVal = entry?.urlId ?? 0;
        if (col >= 0 && col < cols && (extVal || urlVal)) {
          h = Math.imul(h ^ ((col << 16) ^ extVal), 16777619);
          if (urlVal) {
            h = Math.imul(h ^ ((col << 8) ^ urlVal), 16777619);
          }
        }
      }
    }
  }
  return h | 1;
}

/**
 * Compares rows in `[firstRow, lastRow]` against `prevHashes` (updating `prevHashes` in place)
 * and returns minimal contiguous `[startRow, endRow]` spans of rows whose content actually changed.
 */
export function diffRowRangeByHash(
  viewportLines: ReadonlyArray<RawBufferLineLike | null | undefined>,
  cols: number,
  firstRow: number,
  lastRow: number,
  prevHashes: Int32Array
): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const end = Math.min(lastRow, prevHashes.length - 1, viewportLines.length - 1);
  let runStart = -1;
  for (let y = Math.max(0, firstRow); y <= end; y += 1) {
    const nextHash = hashBufferRowData(viewportLines[y], cols);
    if (nextHash === 0 || nextHash !== prevHashes[y]) {
      prevHashes[y] = nextHash;
      if (runStart === -1) {
        runStart = y;
      }
    } else if (runStart !== -1) {
      spans.push([runStart, y - 1]);
      runStart = -1;
    }
  }
  if (runStart !== -1) {
    spans.push([runStart, end]);
  }
  return spans;
}

export function accumulateWheelLines(
  remainderPx: number,
  deltaY: number,
  deltaMode: number,
  lineHeightPx: number
): { lines: number; remainderPx: number } {
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return { lines: 0, remainderPx };
  }
  const unitPx = Math.max(16, Number.isFinite(lineHeightPx) ? lineHeightPx : 20);
  if (deltaMode === 1) {
    const raw = Math.trunc(deltaY);
    const lines = raw === 0 ? Math.sign(deltaY) : Math.max(-6, Math.min(6, raw));
    return { lines, remainderPx: 0 };
  }
  if (deltaMode === 2) {
    return { lines: Math.sign(deltaY) * 12, remainderPx: 0 };
  }
  // Reset accumulated sub-line remainder on scroll direction reversal.
  const base =
    remainderPx !== 0 && Math.sign(remainderPx) !== Math.sign(deltaY)
      ? 0
      : remainderPx;
  const totalPx = base + deltaY;
  const rawLines = Math.trunc(totalPx / unitPx);
  const lines = Math.max(-6, Math.min(6, rawLines));
  const nextRemainder = totalPx - rawLines * unitPx;
  return { lines, remainderPx: nextRemainder };
}

export interface ExtractedTerminalLink {
  text: string;
  startIndex: number;
  endIndex: number;
}

const STANDARD_PROJECT_DIRS = new Set([
  "src",
  "src-tauri",
  "lib",
  "app",
  "pkg",
  "cmd",
  "bin",
  "docs",
  "doc",
  "test",
  "tests",
  "scripts",
  "public",
  "assets",
  "crates",
  "packages",
  "components",
  "config",
  "dist",
  "build",
  "target",
  "include",
  "internal",
]);

function trimUrlTrailingPunctuation(raw: string): string {
  let text = raw;
  while (text.length > 0) {
    const last = text[text.length - 1];
    if (".,;:!?".includes(last)) {
      text = text.slice(0, -1);
      continue;
    }
    const open =
      last === ")" ? "(" : last === "]" ? "[" : last === "}" ? "{" : "";
    if (open) {
      let openCount = 0;
      let closeCount = 0;
      for (let i = 0; i < text.length; i += 1) {
        if (text[i] === open) openCount += 1;
        else if (text[i] === last) closeCount += 1;
      }
      if (closeCount > openCount) {
        text = text.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return text;
}

export function extractTerminalLinksFromLine(
  lineText: string
): ExtractedTerminalLink[] {
  if (!lineText || lineText.length > 4096) return [];

  const accepted: ExtractedTerminalLink[] = [];
  const overlapsExisting = (startIndex: number, endIndex: number): boolean => {
    for (let i = 0; i < accepted.length; i += 1) {
      const existing = accepted[i];
      if (startIndex < existing.endIndex && endIndex > existing.startIndex) {
        return true;
      }
    }
    return false;
  };
  const tryAccept = (text: string, startIndex: number): void => {
    if (!text) return;
    const endIndex = startIndex + text.length;
    if (!overlapsExisting(startIndex, endIndex)) {
      accepted.push({ text, startIndex, endIndex });
    }
  };

  // 1) Web URLs & file:// URIs
  const urlRe =
    /(?:https?|file):\/\/[^\s<>'"`\\\u0000-\u001f\u007f-\u009f\u2500-\u259f]+/gi;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(lineText)) !== null) {
    const trimmed = trimUrlTrailingPunctuation(m[0]);
    if (/^(?:https?|file):\/\/.+/i.test(trimmed)) {
      tryAccept(trimmed, m.index);
    }
  }

  // 2) Windows drive or dot-backslash paths
  const winPathRe =
    /(?:^|(?<=[\s(['"<>=:]))(?:[A-Za-z]:[\\/]|\.\.?\\)[^\s<>'"`()[\]{}|?*\u0000-\u001f\u007f-\u009f\u2500-\u259f]+/g;
  while ((m = winPathRe.exec(lineText)) !== null) {
    const trimmed = m[0].replace(/[.,;:!?]+$/, "");
    if (trimmed.length >= 2) {
      tryAccept(trimmed, m.index);
    }
  }

  // 3) Unix absolute, tilde (~/), or dot-relative (./, ../) paths
  const unixPathRe =
    /(?:^|(?<=[\s(['"<>=:]))(?:~\/|\.\.?\/|\/(?![/\s]))[^\s<>'"`()[\]{}\u0000-\u001f\u007f-\u009f\u2500-\u259f]*/g;
  while ((m = unixPathRe.exec(lineText)) !== null) {
    const trimmed = m[0].replace(/[.,;:!?]+$/, "");
    if (trimmed.length >= 2 && trimmed !== "/") {
      tryAccept(trimmed, m.index);
    }
  }

  // 4a) Workspace-relative multi-segment paths
  const relMultiRe =
    /(?:^|(?<=[\s(['"<>=]))([A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)+\/?(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?)/g;
  while ((m = relMultiRe.exec(lineText)) !== null) {
    const raw = m[1];
    const trimmed = /\/\.\.?$/.test(raw) ? raw : raw.replace(/[.,;:!?]+$/, "");
    if (!trimmed.includes("/")) continue;
    const hasTrailingSlash = /\/$/.test(trimmed);
    const hasLineSuffix = /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/.test(trimmed);
    const pathOnly = trimmed
      .replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, "")
      .replace(/\/$/, "");
    const segments = pathOnly.split("/").filter(Boolean);
    if (segments.length < 2) continue;
    if (/^\d+$/.test(segments[0])) continue;
    if (segments.length === 2 && !hasTrailingSlash) {
      const [a, b] = segments;
      if (
        !a.includes(".") &&
        !b.includes(".") &&
        !hasLineSuffix &&
        !STANDARD_PROJECT_DIRS.has(a.toLowerCase())
      ) {
        continue;
      }
    }
    tryAccept(trimmed, m.index);
  }

  // 4b) Standalone filename with known extension
  const fileExtRe =
    /(?:^|(?<=[\s(['"<>=]))([A-Za-z0-9._-]+\.(?:rs|ts|tsx|js|jsx|mjs|cjs|json|toml|yaml|yml|md|txt|html|htm|css|scss|svg|png|jpg|jpeg|webp|gif|pdf|py|go|java|kt|c|cc|cpp|h|hpp|sh|ps1|sql|lock|log|csv|xml)(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?)(?=$|[\s)\]'";,.!?])/gi;
  while ((m = fileExtRe.exec(lineText)) !== null) {
    const token = m[1];
    if (/^v?\d+(?:\.\d+)+$/i.test(token)) continue;
    const dotIdx = token.lastIndexOf(".");
    if (dotIdx <= 0 || /^\.+$/.test(token.slice(0, dotIdx))) continue;
    tryAccept(token, m.index);
  }

  // 4c) Single-segment trailing-slash directory (e.g. "scripts/", "Downloads/", ".github/")
  const singleDirRe =
    /(?:^|(?<=[\s(['"<>=]))([A-Za-z._@-][A-Za-z0-9._@-]*\/)(?=$|[\s)\]'";,.!?])/g;
  while ((m = singleDirRe.exec(lineText)) !== null) {
    tryAccept(m[1], m.index);
  }

  accepted.sort((a, b) => a.startIndex - b.startIndex);
  return accepted;
}

export interface DetectedAppIdentity {
  label: string;
  icon: Exclude<TabIconId, "auto">;
}

const APP_IDENTITY_TABLE: ReadonlyArray<{
  match: RegExp;
  label: string;
  icon: Exclude<TabIconId, "auto">;
}> = [
  { match: /^(?:agy|antigravity|antigravity-cli)$/i, label: "Antigravity", icon: "sparkles" },
  { match: /^(?:claude|claude-code)$/i, label: "Claude", icon: "bot" },
  { match: /^codex$/i, label: "Codex", icon: "cpu" },
  { match: /^(?:gemini|gemini-cli)$/i, label: "Gemini", icon: "sparkles" },
  { match: /^ollama$/i, label: "Ollama", icon: "cpu" },
  { match: /^opencode$/i, label: "OpenCode", icon: "bot" },
  { match: /^aider$/i, label: "Aider", icon: "bot" },
  { match: /^goose$/i, label: "Goose", icon: "bot" },
  { match: /^amp$/i, label: "Amp", icon: "bot" },
  { match: /^cline$/i, label: "Cline", icon: "bot" },
  { match: /^qwen-code$/i, label: "Qwen Code", icon: "bot" },
  { match: /^crush$/i, label: "Crush", icon: "bot" },
  { match: /^nano$/i, label: "Nano", icon: "file-edit" },
  { match: /^(?:nvim|neovim)$/i, label: "Neovim", icon: "file-code" },
  { match: /^(?:vim|vi)$/i, label: "Vim", icon: "file-code" },
  { match: /^(?:hx|helix)$/i, label: "Helix", icon: "file-code" },
  { match: /^micro$/i, label: "Micro", icon: "file-code" },
  { match: /^emacs$/i, label: "Emacs", icon: "file-code" },
  { match: /^lazygit$/i, label: "Lazygit", icon: "git-branch" },
  { match: /^git$/i, label: "Git", icon: "git-branch" },
  { match: /^tig$/i, label: "Tig", icon: "git-branch" },
  { match: /^gh$/i, label: "GitHub", icon: "git-branch" },
  { match: /^btop$/i, label: "btop", icon: "activity" },
  { match: /^htop$/i, label: "htop", icon: "activity" },
  { match: /^top$/i, label: "top", icon: "activity" },
  { match: /^nvtop$/i, label: "nvtop", icon: "activity" },
  { match: /^(?:docker|lazydocker)$/i, label: "Docker", icon: "container" },
  { match: /^podman$/i, label: "Podman", icon: "container" },
  { match: /^kubectl$/i, label: "Kubectl", icon: "container" },
  { match: /^k9s$/i, label: "k9s", icon: "container" },
  { match: /^ssh$/i, label: "SSH", icon: "server" },
  { match: /^mosh$/i, label: "Mosh", icon: "server" },
  { match: /^yazi$/i, label: "Yazi", icon: "folder" },
  { match: /^ranger$/i, label: "Ranger", icon: "folder" },
  { match: /^lf$/i, label: "lf", icon: "folder" },
  { match: /^mc$/i, label: "mc", icon: "folder" },
  { match: /^(?:cargo|rustc)$/i, label: "Cargo", icon: "code" },
  { match: /^(?:node|nodejs)$/i, label: "Node", icon: "code" },
  { match: /^bun$/i, label: "Bun", icon: "code" },
  { match: /^deno$/i, label: "Deno", icon: "code" },
  { match: /^vite$/i, label: "Vite", icon: "code" },
  { match: /^(?:npm|pnpm|yarn)$/i, label: "Node", icon: "code" },
  { match: /^(?:python|python3|py|uv|pytest)$/i, label: "Python", icon: "code" },
];

const SHELL_TITLE_IGNORE_RE =
  /^(?:[a-z0-9._-]+@[a-z0-9._-]+[:\s]|(?:\/|~\/|[A-Za-z]:\\)|(?:bash|zsh|fish|sh|pwsh|powershell|cmd)(?:\.exe)?\b)/i;

function normalizeAppToken(raw: string): string {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!trimmed) return "";
  const firstWord = trimmed.split(/\s+/)[0] ?? "";
  const base = firstWord.split(/[\\/]/).pop() ?? firstWord;
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, "").trim();
}

export function detectAppIdentityFromToken(
  raw: string | null | undefined
): DetectedAppIdentity | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const primary = normalizeAppToken(trimmed);
  for (const entry of APP_IDENTITY_TABLE) {
    if (entry.match.test(primary)) {
      return { label: entry.label, icon: entry.icon };
    }
  }

  // Handle wrapped commands or OSC titles (e.g., "npx agy", "✳ Claude Code", "Antigravity CLI")
  if (!SHELL_TITLE_IGNORE_RE.test(trimmed)) {
    const tokens = trimmed
      .replace(/^[^\w]+/, "")
      .split(/[\s:/|·—–-]+/)
      .filter(Boolean)
      .slice(0, 4);
    for (const tok of tokens) {
      const clean = normalizeAppToken(tok);
      for (const entry of APP_IDENTITY_TABLE) {
        if (entry.match.test(clean)) {
          return { label: entry.label, icon: entry.icon };
        }
      }
    }
  }
  return null;
}

export function resolveTabDisplayIdentity(params: {
  tab: TerminalTab;
  fallbackIndex: number;
  fgProcess?: string | null;
  oscTitle?: string | null;
  activeCommand?: string | null;
}): {
  label: string;
  icon: Exclude<TabIconId, "auto">;
  detected: DetectedAppIdentity | null;
} {
  const { tab, fallbackIndex, fgProcess, oscTitle, activeCommand } = params;
  const detected =
    detectAppIdentityFromToken(fgProcess) ??
    (oscTitle && !SHELL_TITLE_IGNORE_RE.test(oscTitle.trim())
      ? detectAppIdentityFromToken(oscTitle)
      : null) ??
    detectAppIdentityFromToken(activeCommand);

  const defaultLabel = /^Shell \d+$/.test(tab.title)
    ? tab.title
    : `Shell ${fallbackIndex}`;
  const label = tab.customTitle
    ? tab.title
    : detected?.label ?? defaultLabel;
  const icon: Exclude<TabIconId, "auto"> =
    tab.icon && tab.icon !== "auto"
      ? tab.icon
      : detected?.icon ?? "terminal";

  return { label, icon, detected };
}

export function formatTabCwdPrefix(
  cwd: string | null | undefined,
  homeDir: string | null | undefined
): string {
  if (!cwd) return "";
  const normCwd = cwd.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normCwd) return "";

  const normHome = homeDir?.trim().replace(/\\/g, "/").replace(/\/+$/, "") ?? "";
  let display = normCwd;
  if (normHome && (normCwd === normHome || normCwd.startsWith(`${normHome}/`))) {
    const rest = normCwd.slice(normHome.length);
    display = rest ? `~${rest}` : "~";
  }

  if (display === "~" || display === "/") return display;
  const segments = display.split("/").filter(Boolean);
  if (segments.length === 0) return "/";

  // Keep single-level ~/dir or drive:/dir compact; collapse deeper paths to …/leaf
  if (segments[0] === "~" && segments.length === 2) {
    const two = `~/${segments[1]}`;
    return two.length <= 16 ? two : `~/…/${segments[1].slice(-12)}`;
  }
  const leaf = segments[segments.length - 1];
  if (segments.length === 1) {
    return leaf.length <= 16 ? leaf : `…${leaf.slice(-14)}`;
  }
  const prefix = segments[0] === "~" ? "~/…" : "…";
  const compact = `${prefix}/${leaf}`;
  return compact.length <= 18 ? compact : `…/${leaf.slice(-14)}`;
}

export function computeDockZone(
  relX: number,
  relY: number,
  allowCenterSwap: boolean
): DockZone {
  const x = Math.max(0, Math.min(1, Number.isFinite(relX) ? relX : 0.5));
  const y = Math.max(0, Math.min(1, Number.isFinite(relY) ? relY : 0.5));
  if (allowCenterSwap && x >= 0.28 && x <= 0.72 && y >= 0.28 && y <= 0.72) {
    return "center";
  }
  const distances: Array<[Exclude<DockZone, "center">, number]> = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  distances.sort((a, b) => a[1] - b[1]);
  return distances[0][0];
}

export function dockSubtreeAtPane(
  root: SplitNode,
  targetPaneId: string,
  insertedNode: SplitNode,
  zone: Exclude<DockZone, "center">
): SplitNode {
  if (root.type === "leaf") {
    if (root.paneId !== targetPaneId) return root;
    const direction: SplitDirection =
      zone === "left" || zone === "right" ? "horizontal" : "vertical";
    const placeFirst = zone === "left" || zone === "top";
    return {
      type: "split",
      id: nextId("split"),
      direction,
      ratio: 0.5,
      first: placeFirst ? insertedNode : root,
      second: placeFirst ? root : insertedNode,
    };
  }
  const nextFirst = dockSubtreeAtPane(
    root.first,
    targetPaneId,
    insertedNode,
    zone
  );
  if (nextFirst !== root.first) {
    return { ...root, first: nextFirst };
  }
  const nextSecond = dockSubtreeAtPane(
    root.second,
    targetPaneId,
    insertedNode,
    zone
  );
  if (nextSecond !== root.second) {
    return { ...root, second: nextSecond };
  }
  return root;
}

export function swapLeavesInTree(
  root: SplitNode,
  paneA: string,
  paneB: string
): SplitNode {
  if (paneA === paneB) return root;
  const walk = (node: SplitNode): SplitNode => {
    if (node.type === "leaf") {
      if (node.paneId === paneA) return { type: "leaf", paneId: paneB };
      if (node.paneId === paneB) return { type: "leaf", paneId: paneA };
      return node;
    }
    const nextFirst = walk(node.first);
    const nextSecond = walk(node.second);
    if (nextFirst === node.first && nextSecond === node.second) return node;
    return { ...node, first: nextFirst, second: nextSecond };
  };
  return walk(root);
}

export function moveLeafToZone(
  root: SplitNode,
  sourcePaneId: string,
  targetPaneId: string,
  zone: DockZone
): SplitNode {
  if (sourcePaneId === targetPaneId) return root;
  if (zone === "center") {
    return swapLeavesInTree(root, sourcePaneId, targetPaneId);
  }
  const withoutSource = removeLeaf(root, sourcePaneId);
  if (!withoutSource) return root;
  return dockSubtreeAtPane(
    withoutSource,
    targetPaneId,
    { type: "leaf", paneId: sourcePaneId },
    zone
  );
}

export function reorderTabs<T extends { id: string }>(
  tabs: readonly T[],
  draggedId: string,
  targetIndex: number
): T[] {
  const fromIdx = tabs.findIndex((t) => t.id === draggedId);
  if (fromIdx === -1) return tabs as T[];
  const clampedTarget = Math.max(0, Math.min(tabs.length - 1, targetIndex));
  if (fromIdx === clampedTarget) return tabs as T[];
  const next = tabs.slice();
  const [moved] = next.splice(fromIdx, 1);
  next.splice(clampedTarget, 0, moved);
  return next;
}

export function computeTabReorderIndex(
  pillBounds: ReadonlyArray<{ left: number; width: number }>,
  currentIndex: number,
  clientX: number
): number {
  const len = pillBounds.length;
  if (len <= 1 || currentIndex < 0 || currentIndex >= len) {
    return currentIndex;
  }
  for (let i = 0; i < currentIndex; i += 1) {
    const b = pillBounds[i];
    if (clientX < b.left + b.width * 0.5) {
      return i;
    }
  }
  for (let i = len - 1; i > currentIndex; i -= 1) {
    const b = pillBounds[i];
    if (clientX > b.left + b.width * 0.5) {
      return i;
    }
  }
  return currentIndex;
}
