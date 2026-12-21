import type {
  FloatingPinPosition,
  SplitDirection,
  SplitNode,
  TerminalSession,
  TerminalTab,
} from "./types";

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
        validTabs.push({
          id: t.id,
          title: cleanTabTitle,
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
