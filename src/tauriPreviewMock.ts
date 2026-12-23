import { DEFAULT_CONFIG } from "./themes";
import type {
  AiHistoryEntry,
  AiMode,
  AiResponse,
  AppConfig,
  AppUpdateState,
  PaneRuntimeMeta,
  PtyExitPayload,
  PtyOutputPayload,
  ShellOption,
  ToolInstallProgressPayload,
  ToolStatus,
} from "./types";

const PREVIEW_CONFIG_KEY = "warp-term-preview-config";
const PREVIEW_SESSIONS_KEY = "reonucleus-sessions";
const PREVIEW_AI_HISTORY_KEY = "reonucleus-ai-history";
const MAX_PREVIEW_AI_HISTORY = 50;

type OutputListener = (payload: PtyOutputPayload) => void;
type ExitListener = (payload: PtyExitPayload) => void;

const previewOutputListeners = new Set<OutputListener>();
const previewExitListeners = new Set<ExitListener>();
const previewBuffers = new Map<string, string>();
const previewCwds = new Map<string, string>();
const previewFgApps = new Map<string, string | null>();
const previewInstallListeners = new Set<
  (payload: ToolInstallProgressPayload) => void
>();
const previewUpdateListeners = new Set<(payload: AppUpdateState) => void>();

const PROMPT =
  "\x1b[1;34m~/repos/warp-term\x1b[0m \x1b[32mmain\x1b[0m \x1b[1;35m❯\x1b[0m ";

const DEFAULT_PREVIEW_UPDATE_STATE: AppUpdateState = {
  phase: "idle",
  current_version: __APP_VERSION__,
  latest_version: null,
  update_available: false,
  applied_version: null,
  release_url: null,
  release_notes: null,
  asset_name: null,
  asset_size: 0,
  bytes_done: 0,
  speed_bps: 0,
  percent: null,
  can_self_update: false,
  message: "Check GitHub Releases for the latest portable build",
};

function emitPreviewOutput(id: string, data: string): void {
  for (const fn of previewOutputListeners) {
    fn({ id, data });
  }
}

function emitPreviewExit(id: string): void {
  for (const fn of previewExitListeners) {
    fn({ id });
  }
}

function emitPreviewInstallProgress(payload: ToolInstallProgressPayload): void {
  for (const fn of previewInstallListeners) {
    fn(payload);
  }
}

export function loadConfig(
  sanitize: (raw: Partial<AppConfig> | null | undefined) => AppConfig
): AppConfig {
  try {
    const raw = localStorage.getItem(PREVIEW_CONFIG_KEY);
    return sanitize(raw ? (JSON.parse(raw) as Partial<AppConfig>) : null);
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config: AppConfig): void {
  try {
    localStorage.setItem(PREVIEW_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors in preview mode
  }
}

export function exportShortcutsFile(json: string): string {
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "reonucleus-shortcuts.json";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
  return "reonucleus-shortcuts.json";
}

export function loadSessionsJson(): string | null {
  try {
    return localStorage.getItem(PREVIEW_SESSIONS_KEY);
  } catch {
    return null;
  }
}

export function saveSessionsJson(json: string): void {
  try {
    localStorage.setItem(PREVIEW_SESSIONS_KEY, json);
  } catch {
    // Ignore storage quota errors in preview mode
  }
}

export function checkTools(): ToolStatus[] {
  return [
    {
      id: "ollama",
      name: "Ollama + Qwen3 1.7B",
      description:
        "Headless local AI engine & lightweight reasoning model for Alt+A",
      category: "Recommended",
      installed: false,
      install_cmd: "",
      default_selected: true,
    },
    {
      id: "starship",
      name: "Starship Prompt",
      description: "Fast, customizable Rust shell prompt",
      category: "Recommended",
      installed: true,
      install_cmd: "",
      default_selected: true,
    },
    {
      id: "zoxide",
      name: "Zoxide (zi)",
      description: "Smarter cd command with Alt+Z interactive jump",
      category: "Recommended",
      installed: false,
      install_cmd: "",
      default_selected: true,
    },
    {
      id: "fzf",
      name: "fzf",
      description: "General-purpose command-line fuzzy finder",
      category: "Recommended",
      installed: false,
      install_cmd: "",
      default_selected: true,
    },
    {
      id: "claude",
      name: "Claude Code CLI",
      description: "Optional Anthropic subscription CLI for Alt+A AI commands",
      category: "Optional Cloud CLI",
      installed: false,
      install_cmd: "",
      default_selected: false,
    },
  ];
}

export async function installTools(
  toolIds: string[]
): Promise<ToolInstallProgressPayload> {
  const tools = checkTools();
  const targets = tools.filter((t) => toolIds.includes(t.id));
  const queue = targets.map((t) => t.id);
  const logs: string[] = [
    `00:00.0  ▸ queued ${targets.length} package${targets.length === 1 ? "" : "s"} (${queue.join(", ")})`,
  ];
  const results: ToolInstallProgressPayload["results"] = [];
  const started = performance.now();
  for (let i = 0; i < targets.length; i += 1) {
    const tool = targets[i];
    const totalBytes = tool.id === "ollama" ? 1_420_000_000 : 6_800_000;
    logs.push(`00:0${i}.2  ▸ downloading ${tool.id} archive`);
    for (const pct of [22, 58, 92]) {
      emitPreviewInstallProgress({
        active: true,
        current_id: tool.id,
        current_name: tool.name,
        step: `Downloading ${tool.name}…`,
        completed: i,
        total: targets.length,
        queue,
        percent: pct,
        bytes_done: Math.round((totalBytes * pct) / 100),
        bytes_total: totalBytes,
        speed_bps: 28_400_000,
        elapsed_ms: Math.round(performance.now() - started),
        logs: [...logs],
        results: [...results],
      });
      await new Promise((r) => window.setTimeout(r, 180));
    }
    logs.push(`00:0${i + 1}.0  ✓ ${tool.id} · ready`);
    results.push({
      id: tool.id,
      name: tool.name,
      success: true,
      message: "Installed in preview mode",
    });
  }
  logs.push(`00:0${targets.length}.4  ✓ setup finished — ready`);
  const finalState: ToolInstallProgressPayload = {
    active: false,
    current_id: null,
    current_name: null,
    step: `All ${targets.length} tools ready`,
    completed: targets.length,
    total: targets.length,
    queue,
    percent: 100,
    bytes_done: 0,
    bytes_total: 0,
    speed_bps: 0,
    elapsed_ms: Math.round(performance.now() - started),
    logs,
    results,
  };
  emitPreviewInstallProgress(finalState);
  return finalState;
}

export function onToolInstallProgress(
  handler: (payload: ToolInstallProgressPayload) => void
): () => void {
  previewInstallListeners.add(handler);
  return () => {
    previewInstallListeners.delete(handler);
  };
}

export function getAppUpdateState(): AppUpdateState {
  return { ...DEFAULT_PREVIEW_UPDATE_STATE };
}

export function checkAppUpdate(): AppUpdateState {
  const state: AppUpdateState = {
    ...DEFAULT_PREVIEW_UPDATE_STATE,
    phase: "up_to_date",
    latest_version: __APP_VERSION__,
    message: `You're on the latest version (v${__APP_VERSION__})`,
  };
  for (const fn of previewUpdateListeners) fn(state);
  return state;
}

export function onAppUpdateProgress(
  handler: (payload: AppUpdateState) => void
): () => void {
  previewUpdateListeners.add(handler);
  return () => {
    previewUpdateListeners.delete(handler);
  };
}

export function listShells(): ShellOption[] {
  return [
    { id: "auto", label: "Auto (System Default)", path: "" },
    { id: "bash", label: "Bash (/bin/bash)", path: "/bin/bash" },
    { id: "zsh", label: "Zsh (/bin/zsh)", path: "/bin/zsh" },
    { id: "pwsh", label: "PowerShell (pwsh)", path: "pwsh" },
  ];
}

export function listDirs(): string[] {
  return [
    "~/repos/warp-term",
    "~/repos/warp-term/src",
    "~/repos/warp-term/src-tauri",
    "~/Projects",
    "~/Documents",
    "~/Downloads",
    "~/.config",
  ];
}

export function listFiles(): string[] {
  return [
    "src/App.tsx",
    "src/styles.css",
    "src/types.ts",
    "src/components/TerminalPane.tsx",
    "src/components/QuickOverlay.tsx",
    "src-tauri/src/main.rs",
    "package.json",
  ];
}

export function loadZoxideDirs(): string[] {
  return [
    "~/repos/warp-term",
    "~/Projects",
    "~/Downloads",
    "~/.config/warp-term",
    "/etc",
  ];
}

export function loadHistory(): string[] {
  return [
    "cargo tauri dev",
    "git status -sb",
    "npm run build",
    "rg --files src/",
    "docker compose ps",
    "kubectl get pods -A",
    "journalctl -xeu sshd --no-pager | tail -n 40",
    "find . -maxdepth 2 -type f -name '*.rs'",
  ];
}

export function ptySpawn(id: string, rows: number, cols: number): void {
  previewBuffers.set(id, "");
  if (!previewCwds.has(id)) {
    previewCwds.set(id, "/home/user/repos/warp-term");
  }
  previewFgApps.set(id, null);
  window.setTimeout(() => {
    emitPreviewOutput(
      id,
      `\x1b[2mReonucleus v${__APP_VERSION__} · ${cols}×${rows} · Ctrl+R history · Alt+A AI · Alt+, settings\x1b[0m\r\n${PROMPT}`
    );
  }, 16);
}

export function ptyGetPaneMeta(
  ids: string[]
): Record<string, PaneRuntimeMeta> {
  const out: Record<string, PaneRuntimeMeta> = {};
  for (const id of ids) {
    out[id] = {
      cwd: previewCwds.get(id) ?? "/home/user/repos/warp-term",
      fg_process: previewFgApps.get(id) ?? null,
    };
  }
  return out;
}

export function getHomeDir(): string {
  return "/home/user";
}

export function ptyWrite(id: string, data: string): void {
  let buf = previewBuffers.get(id) ?? "";
  for (const ch of data) {
    if (ch === "\r" || ch === "\n") {
      const cmd = buf.trim();
      previewBuffers.set(id, "");
      emitPreviewOutput(id, "\r\n");
      if (cmd === "clear") {
        emitPreviewOutput(id, "\x1b[2J\x1b[H" + PROMPT);
      } else if (cmd === "exit") {
        if (previewFgApps.get(id)) {
          previewFgApps.set(id, null);
          emitPreviewOutput(id, "\x1b]0;\x07" + PROMPT);
        } else {
          emitPreviewOutput(id, "logout\r\n");
          emitPreviewExit(id);
          return;
        }
      } else if (/^(?:agy|claude|codex|nano|nvim|vim|htop|btop|lazygit)(?:\s|$)/i.test(cmd)) {
        const appToken = cmd.split(/\s+/)[0].toLowerCase();
        previewFgApps.set(id, appToken);
        emitPreviewOutput(
          id,
          `\x1b]0;${appToken}\x07\x1b[1;36m● ${appToken}\x1b[0m session active (Ctrl+C or 'exit' to return)\r\n`
        );
      } else if (/^cd(?:\s+(.+))?$/.test(cmd)) {
        const rawDir = cmd.replace(/^cd\s*/, "").trim().replace(/^['"]|['"]$/g, "");
        const cur = previewCwds.get(id) ?? "/home/user/repos/warp-term";
        let nextDir = "/home/user";
        if (!rawDir || rawDir === "~") {
          nextDir = "/home/user";
        } else if (rawDir.startsWith("~/")) {
          nextDir = `/home/user/${rawDir.slice(2)}`;
        } else if (rawDir.startsWith("/")) {
          nextDir = rawDir;
        } else {
          const parts = cur.split("/").filter(Boolean);
          for (const seg of rawDir.split("/")) {
            if (!seg || seg === ".") continue;
            if (seg === "..") parts.pop();
            else parts.push(seg);
          }
          nextDir = `/${parts.join("/")}`;
        }
        previewCwds.set(id, nextDir);
        const pretty = nextDir.startsWith("/home/user")
          ? `~${nextDir.slice("/home/user".length)}`
          : nextDir;
        emitPreviewOutput(
          id,
          `\x1b[1;34m${pretty}\x1b[0m \x1b[32mmain\x1b[0m \x1b[1;35m❯\x1b[0m `
        );
      } else if (cmd === "ls" || cmd === "ls -la") {
        emitPreviewOutput(
          id,
          "\x1b[1;34msrc\x1b[0m  \x1b[1;34msrc-tauri\x1b[0m  index.html  package.json  tsconfig.json  vite.config.ts\r\n" +
            PROMPT
        );
      } else if (cmd === "pwd") {
        emitPreviewOutput(
          id,
          `${previewCwds.get(id) ?? "/home/user/repos/warp-term"}\r\n` + PROMPT
        );
      } else if (cmd.startsWith("git status")) {
        emitPreviewOutput(
          id,
          "## main...origin/main\r\n \x1b[32mM\x1b[0m src/App.tsx\r\n" + PROMPT
        );
      } else if (cmd === "help") {
        emitPreviewOutput(
          id,
          "Shortcuts: Alt+T tab · Alt+N split · Alt+F float · Alt+A AI · Ctrl+R history · Ctrl+Shift+O sessions · Alt+, settings\r\n" +
            PROMPT
        );
      } else if (cmd.length > 0) {
        emitPreviewOutput(id, `\x1b[2m✓\x1b[0m ${cmd}\r\n` + PROMPT);
      } else {
        emitPreviewOutput(id, PROMPT);
      }
      buf = "";
    } else if (ch === "\x7f" || ch === "\b") {
      if (buf.length > 0) {
        buf = buf.slice(0, -1);
        previewBuffers.set(id, buf);
        emitPreviewOutput(id, "\b \b");
      }
    } else if (ch === "\x03") {
      buf = "";
      previewBuffers.set(id, "");
      previewFgApps.set(id, null);
      emitPreviewOutput(id, "\x1b]0;\x07^C\r\n" + PROMPT);
    } else if (ch >= " ") {
      buf += ch;
      previewBuffers.set(id, buf);
      emitPreviewOutput(id, ch);
    }
  }
}

export function ptyKill(id: string): void {
  previewBuffers.delete(id);
  previewCwds.delete(id);
  previewFgApps.delete(id);
}

export function ptyRestart(id: string): void {
  previewBuffers.set(id, "");
  previewFgApps.set(id, null);
  emitPreviewOutput(id, `\x1b]0;\x07\x1b[2J\x1b[H${PROMPT}`);
}

export function listenPtyOutput(handler: OutputListener): () => void {
  previewOutputListeners.add(handler);
  return () => {
    previewOutputListeners.delete(handler);
  };
}

export function listenPtyExit(handler: ExitListener): () => void {
  previewExitListeners.add(handler);
  return () => {
    previewExitListeners.delete(handler);
  };
}

export async function aiQuery(params: {
  prompt: string;
  mode: AiMode;
  backend: string;
  ollamaModel: string;
}): Promise<AiResponse> {
  const started = performance.now();
  await new Promise((r) => window.setTimeout(r, 240));
  const elapsed_ms = Math.round(performance.now() - started);
  const resolved = params.backend === "auto" ? "claude" : params.backend;

  if (params.prompt.trim().toLowerCase() === "simulate-error") {
    return {
      text: "No AI CLI found in PATH (checked: claude, agy, ollama). Install one or switch backend in Settings.",
      is_error: true,
      elapsed_ms,
      backend: "none",
    };
  }

  if (params.mode === "cmd") {
    const q = params.prompt.toLowerCase();
    const suggested =
      q.includes("large") || q.includes("100mb")
        ? "find . -type f -size +100M -mtime -7 -exec ls -lh {} +"
        : q.includes("port")
          ? "ss -tulpn | rg LISTEN"
          : q.includes("git")
            ? "git log --oneline --graph --decorate -n 15"
            : `rg -n "${params.prompt.replace(/"/g, '\\"')}" src/`;
    return {
      text: suggested,
      is_error: false,
      elapsed_ms,
      backend: resolved,
    };
  }

  if (params.mode === "enhance") {
    return {
      text: `Context & Objective: ${params.prompt.trim()}\nConstraints: Preserve existing public interfaces, handle edge cases explicitly, and verify with automated tests before concluding.`,
      is_error: false,
      elapsed_ms,
      backend: resolved,
    };
  }

  return {
    text: `In Linux/Unix shells, "${params.prompt.trim()}" can be inspected safely with --help or man pages before running with elevated privileges.`,
    is_error: false,
    elapsed_ms,
    backend: resolved,
  };
}

const PREVIEW_SECRET_REPLACEMENTS: Array<[RegExp, string]> = [
  [new RegExp(["\\b", "gh", "p_[A-Za-z0-9]{20,}"].join(""), "g"), "[REDACTED]"],
  [
    new RegExp(["\\b", "github_", "pat_[A-Za-z0-9_]{20,}"].join(""), "g"),
    "[REDACTED]",
  ],
  [
    new RegExp(["\\b", "s", "k-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}"].join(""), "g"),
    "[REDACTED]",
  ],
  [
    new RegExp(["\\b", "AI", "za[0-9A-Za-z_-]{20,}"].join(""), "g"),
    "[REDACTED]",
  ],
  [
    new RegExp(
      [
        "-----",
        "BEGIN",
        " [A-Z ]*",
        "PRIVATE",
        " KEY-----[\\s\\S]*?-----END [A-Z ]*",
        "PRIVATE",
        " KEY-----",
      ].join(""),
      "g"
    ),
    "[REDACTED PRIVATE KEY]",
  ],
  [/(\bBearer\s+)[A-Za-z0-9._+/=-]{20,}/gi, "$1[REDACTED]"],
  [
    new RegExp(
      ["\\bey", "J[A-Za-z0-9_-]{8,}\\.ey", "[JI][A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_+/=-]{6,}"].join(
        ""
      ),
      "g"
    ),
    "[REDACTED]",
  ],
  [
    /((?:api[_-]?key|token|secret|password)\s*[=:]\s*["']?)[^\s"']{8,}/gi,
    "$1[REDACTED]",
  ],
];

function redactPreviewSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PREVIEW_SECRET_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function sanitizePreviewAiEntry(raw: unknown): AiHistoryEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Partial<AiHistoryEntry>;
  if (item.mode !== "enhance" && item.mode !== "cmd" && item.mode !== "ask") {
    return null;
  }
  const prompt =
    typeof item.prompt === "string"
      ? Array.from(redactPreviewSecrets(item.prompt.trim()))
          .slice(0, 2000)
          .join("")
      : "";
  const response =
    typeof item.response === "string"
      ? Array.from(redactPreviewSecrets(item.response)).slice(0, 6000).join("")
      : "";
  if (!prompt || !response) return null;
  const id =
    typeof item.id === "string" && item.id.trim()
      ? item.id.trim().slice(0, 64)
      : `ai-${Date.now().toString(36)}`;
  const backend =
    typeof item.backend === "string" && item.backend.trim()
      ? item.backend.trim().slice(0, 32)
      : "auto";
  const elapsed_ms = Number.isFinite(item.elapsed_ms)
    ? Math.max(0, Math.round(item.elapsed_ms as number))
    : 0;
  const created_at = Number.isFinite(item.created_at)
    ? Math.max(0, Math.round(item.created_at as number))
    : Date.now();
  return {
    id,
    mode: item.mode,
    prompt,
    response,
    backend,
    elapsed_ms,
    created_at,
  };
}

function readPreviewAiHistory(): AiHistoryEntry[] {
  try {
    const raw = localStorage.getItem(PREVIEW_AI_HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const deduped: AiHistoryEntry[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const clean = sanitizePreviewAiEntry(item);
      if (!clean) continue;
      const key = `${clean.mode}\0${clean.prompt}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(clean);
      if (deduped.length >= MAX_PREVIEW_AI_HISTORY) break;
    }
    return deduped;
  } catch {
    return [];
  }
}

function writePreviewAiHistory(entries: AiHistoryEntry[]): void {
  try {
    localStorage.setItem(PREVIEW_AI_HISTORY_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota errors in preview mode
  }
}

export function loadAiHistory(): AiHistoryEntry[] {
  return readPreviewAiHistory();
}

export function appendAiHistory(entry: AiHistoryEntry): AiHistoryEntry[] {
  const clean = sanitizePreviewAiEntry(entry);
  const existing = readPreviewAiHistory();
  if (!clean) return existing;
  const next = [
    clean,
    ...existing.filter(
      (item) =>
        item.id !== clean.id &&
        !(item.mode === clean.mode && item.prompt === clean.prompt)
    ),
  ].slice(0, MAX_PREVIEW_AI_HISTORY);
  writePreviewAiHistory(next);
  return next;
}

export function deleteAiHistoryEntry(id?: string | null): AiHistoryEntry[] {
  if (!id) {
    writePreviewAiHistory([]);
    return [];
  }
  const next = readPreviewAiHistory().filter((item) => item.id !== id);
  writePreviewAiHistory(next);
  return next;
}

export function openTerminalLink(
  paneId: string | null,
  target: string
): string | null {
  if (!target.trim()) return null;
  if (typeof window !== "undefined") {
    const win = window as unknown as {
      __reonucleusOpenedLinks?: Array<{
        paneId: string | null;
        target: string;
        timestamp: number;
      }>;
    };
    const links = win.__reonucleusOpenedLinks ?? [];
    links.push({ paneId, target, timestamp: Date.now() });
    if (links.length > 20) {
      links.splice(0, links.length - 20);
    }
    win.__reonucleusOpenedLinks = links;
  }
  return "mock-opened";
}
