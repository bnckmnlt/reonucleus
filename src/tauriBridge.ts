import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { normalizeShortcutCombo } from "./shortcuts";
import { DEFAULT_CONFIG, FONT_FAMILY_OPTIONS, THEME_PRESETS } from "./themes";
import {
  sanitizeCliCopyTextJs,
  selectionHasAiCliMarkersJs,
} from "./treeUtils";
import type {
  AiHistoryEntry,
  AiMode,
  AiResponse,
  AppConfig,
  AppUpdateState,
  PtyExitPayload,
  PtyOutputPayload,
  ShellOption,
  ToolInstallProgressPayload,
  ToolStatus,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const PREVIEW_CONFIG_KEY = "warp-term-preview-config";
const PREVIEW_SESSIONS_KEY = "reonucleus-sessions";
const PREVIEW_AI_HISTORY_KEY = "reonucleus-ai-history";
const MAX_PREVIEW_AI_HISTORY = 50;

type OutputListener = (payload: PtyOutputPayload) => void;
type ExitListener = (payload: PtyExitPayload) => void;

const previewOutputListeners = new Set<OutputListener>();
const previewExitListeners = new Set<ExitListener>();
const previewBuffers = new Map<string, string>();

const PROMPT = "\x1b[1;34m~/repos/warp-term\x1b[0m \x1b[32mmain\x1b[0m \x1b[1;35m❯\x1b[0m ";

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

function sanitizeConfig(raw: Partial<AppConfig> | null | undefined): AppConfig {
  const base = { ...DEFAULT_CONFIG, ...(raw ?? {}) };
  const preset = base.preset in THEME_PRESETS ? base.preset : DEFAULT_CONFIG.preset;
  const opacity = Number.isFinite(base.opacity)
    ? Math.min(1, Math.max(0.6, base.opacity))
    : DEFAULT_CONFIG.opacity;
  const font_size = Number.isFinite(base.font_size)
    ? Math.min(24, Math.max(10, Math.round(base.font_size)))
    : DEFAULT_CONFIG.font_size;
  const font_family =
    typeof base.font_family === "string" &&
    FONT_FAMILY_OPTIONS.some((opt) => opt.value === base.font_family)
      ? base.font_family
      : DEFAULT_CONFIG.font_family;
  const padding = Number.isFinite(base.padding)
    ? Math.min(36, Math.max(0, Math.round(base.padding)))
    : DEFAULT_CONFIG.padding;
  const surface_style = base.surface_style === "solid" ? "solid" : "glass";
  const cursor_style =
    base.cursor_style === "block" || base.cursor_style === "underline"
      ? base.cursor_style
      : "bar";
  const ai_backend =
    base.ai_backend === "auto" ||
    base.ai_backend === "ollama" ||
    base.ai_backend === "claude" ||
    base.ai_backend === "agy"
      ? base.ai_backend
      : DEFAULT_CONFIG.ai_backend;
  const ambient_gradient =
    typeof base.ambient_gradient === "boolean"
      ? base.ambient_gradient
      : DEFAULT_CONFIG.ambient_gradient;
  const gradient_intensity = Number.isFinite(base.gradient_intensity)
    ? Math.min(1, Math.max(0, base.gradient_intensity))
    : DEFAULT_CONFIG.gradient_intensity;
  const window_radius = Number.isFinite(base.window_radius)
    ? Math.min(20, Math.max(0, Math.round(base.window_radius)))
    : DEFAULT_CONFIG.window_radius;
  const accent_override =
    typeof base.accent_override === "string" &&
    /^#[0-9a-fA-F]{6}$/.test(base.accent_override.trim())
      ? base.accent_override.trim()
      : null;
  const onboarding_completed =
    typeof base.onboarding_completed === "boolean"
      ? base.onboarding_completed
      : DEFAULT_CONFIG.onboarding_completed;
  const shortcuts: Record<string, string> = {};
  if (
    base.shortcuts &&
    typeof base.shortcuts === "object" &&
    !Array.isArray(base.shortcuts)
  ) {
    for (const [k, v] of Object.entries(base.shortcuts)) {
      if (typeof k === "string" && typeof v === "string") {
        const normalized = normalizeShortcutCombo(k, v);
        if (normalized) {
          shortcuts[k] = normalized;
        }
      }
    }
  }
  const tui_mouse_selection =
    typeof raw?.tui_mouse_selection === "boolean"
      ? raw.tui_mouse_selection
      : true;
  const auto_update =
    typeof base.auto_update === "boolean"
      ? base.auto_update
      : DEFAULT_CONFIG.auto_update;
  return {
    surface_style,
    opacity,
    preset,
    font_size,
    font_family,
    padding,
    cursor_style,
    ai_backend,
    ollama_model: base.ollama_model?.trim() || DEFAULT_CONFIG.ollama_model,
    shell: base.shell ?? null,
    ambient_gradient,
    gradient_intensity,
    window_radius,
    accent_override,
    onboarding_completed,
    shortcuts,
    tui_mouse_selection,
    auto_update,
  };
}

export async function loadConfig(): Promise<AppConfig> {
  if (isTauriRuntime()) {
    const cfg = await invoke<AppConfig>("load_config");
    return sanitizeConfig(cfg);
  }
  try {
    const raw = localStorage.getItem(PREVIEW_CONFIG_KEY);
    return sanitizeConfig(raw ? (JSON.parse(raw) as Partial<AppConfig>) : null);
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(config: AppConfig): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("save_config", { config });
    return;
  }
  try {
    localStorage.setItem(PREVIEW_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors in preview mode
  }
}

export async function exportShortcutsFile(json: string): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("export_shortcuts_file", { json });
  }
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

export async function loadSessionsJson(): Promise<string | null> {
  if (isTauriRuntime()) {
    return invoke<string | null>("load_sessions");
  }
  try {
    return localStorage.getItem(PREVIEW_SESSIONS_KEY);
  } catch {
    return null;
  }
}

export async function saveSessionsJson(json: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("save_sessions", { json });
    return;
  }
  try {
    localStorage.setItem(PREVIEW_SESSIONS_KEY, json);
  } catch {
    // Ignore storage quota errors in preview mode
  }
}

export async function checkTools(): Promise<ToolStatus[]> {
  if (isTauriRuntime()) {
    return invoke<ToolStatus[]>("check_tools");
  }
  return [
    {
      id: "ollama",
      name: "Ollama + Qwen3 1.7B",
      description: "Headless local AI engine & lightweight reasoning model for Alt+A",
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

const EMPTY_TOOL_INSTALL_STATE: ToolInstallProgressPayload = {
  active: false,
  current_id: null,
  current_name: null,
  step: "",
  completed: 0,
  total: 0,
  queue: [],
  percent: null,
  bytes_done: 0,
  bytes_total: 0,
  speed_bps: 0,
  elapsed_ms: 0,
  logs: [],
  results: [],
};

const previewInstallListeners = new Set<
  (payload: ToolInstallProgressPayload) => void
>();

function emitPreviewInstallProgress(payload: ToolInstallProgressPayload): void {
  for (const fn of previewInstallListeners) {
    fn(payload);
  }
}

export async function installTools(
  toolIds: string[]
): Promise<ToolInstallProgressPayload> {
  if (isTauriRuntime()) {
    return invoke<ToolInstallProgressPayload>("install_tools", { toolIds });
  }
  const tools = await checkTools();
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

export async function getToolInstallState(): Promise<ToolInstallProgressPayload> {
  if (isTauriRuntime()) {
    return invoke<ToolInstallProgressPayload>("get_tool_install_state");
  }
  return { ...EMPTY_TOOL_INSTALL_STATE };
}

export async function cancelToolInstall(): Promise<ToolInstallProgressPayload> {
  if (isTauriRuntime()) {
    return invoke<ToolInstallProgressPayload>("cancel_tool_install");
  }
  return { ...EMPTY_TOOL_INSTALL_STATE };
}

export async function onToolInstallProgress(
  handler: (payload: ToolInstallProgressPayload) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<ToolInstallProgressPayload>(
      "tool-install-progress",
      (event) => {
        handler(event.payload);
      }
    );
  }
  previewInstallListeners.add(handler);
  return () => {
    previewInstallListeners.delete(handler);
  };
}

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

const previewUpdateListeners = new Set<(payload: AppUpdateState) => void>();

export async function getAppUpdateState(): Promise<AppUpdateState> {
  if (isTauriRuntime()) {
    return invoke<AppUpdateState>("get_app_update_state");
  }
  return { ...DEFAULT_PREVIEW_UPDATE_STATE };
}

export async function checkAppUpdate(): Promise<AppUpdateState> {
  if (isTauriRuntime()) {
    return invoke<AppUpdateState>("check_app_update");
  }
  const state: AppUpdateState = {
    ...DEFAULT_PREVIEW_UPDATE_STATE,
    phase: "up_to_date",
    latest_version: __APP_VERSION__,
    message: `You're on the latest version (v${__APP_VERSION__})`,
  };
  for (const fn of previewUpdateListeners) fn(state);
  return state;
}

export async function installAppUpdate(): Promise<AppUpdateState> {
  if (isTauriRuntime()) {
    return invoke<AppUpdateState>("install_app_update");
  }
  return { ...DEFAULT_PREVIEW_UPDATE_STATE };
}

export async function relaunchApp(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("relaunch_app");
  }
}

export async function onAppUpdateProgress(
  handler: (payload: AppUpdateState) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<AppUpdateState>("app-update-progress", (event) => {
      handler(event.payload);
    });
  }
  previewUpdateListeners.add(handler);
  return () => {
    previewUpdateListeners.delete(handler);
  };
}

export async function saveClipboardImage(
  bytes: number[]
): Promise<string | null> {
  if (isTauriRuntime()) {
    return invoke<string>("save_clipboard_image", { bytes });
  }
  return null;
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (!text) return;
  if (isTauriRuntime()) {
    try {
      await invoke("clipboard_write_text", { text });
      return;
    } catch {
      // Continue to web clipboard fallbacks
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fall back to execCommand copy
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  } catch {
    // Ignore fallback copy errors
  }
}

export async function readTextFromClipboard(): Promise<string> {
  try {
    if (navigator.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      if (text) return text;
    }
  } catch {
    // Fall through to Tauri clipboard read
  }
  if (isTauriRuntime()) {
    try {
      return (await invoke<string>("clipboard_read_text")) ?? "";
    } catch {
      return "";
    }
  }
  return "";
}

export async function ptyCopyText(
  id: string,
  text: string,
  cliHint: boolean,
  launchedAiCli: boolean
): Promise<string> {
  if (!text) return "";
  if (isTauriRuntime()) {
    try {
      return await invoke<string>("pty_copy_text", {
        id,
        text,
        cliHint,
        launchedAiCli,
      });
    } catch {
      // Fall through to client clipboard fallback
    }
  }
  const isCli = cliHint || launchedAiCli || selectionHasAiCliMarkersJs(text);
  const finalText = isCli ? sanitizeCliCopyTextJs(text) : text;
  if (finalText) {
    await copyTextToClipboard(finalText);
  }
  return finalText;
}

export async function ptyPaste(
  id: string,
  isTui: boolean,
  bracketed: boolean
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    await invoke<string>("pty_paste", { id, isTui, bracketed });
    return true;
  } catch {
    return false;
  }
}

export async function onFileDrop(
  handler: (paths: string[]) => void
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen<{ paths?: string[] }>("tauri://drag-drop", (e) => {
      if (Array.isArray(e.payload?.paths) && e.payload.paths.length > 0) {
        handler(e.payload.paths);
      }
    });
  }
  return () => {};
}

export async function listShells(): Promise<ShellOption[]> {
  if (isTauriRuntime()) {
    return invoke<ShellOption[]>("list_shells");
  }
  return [
    { id: "auto", label: "Auto (System Default)", path: "" },
    { id: "bash", label: "Bash (/bin/bash)", path: "/bin/bash" },
    { id: "zsh", label: "Zsh (/bin/zsh)", path: "/bin/zsh" },
    { id: "pwsh", label: "PowerShell (pwsh)", path: "pwsh" },
  ];
}

export async function listDirs(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("list_dirs");
  }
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

export async function listFiles(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("list_files");
  }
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

export async function loadZoxideDirs(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("load_zoxide_dirs");
  }
  return [
    "~/repos/warp-term",
    "~/Projects",
    "~/Downloads",
    "~/.config/warp-term",
    "/etc",
  ];
}

export async function loadHistory(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("load_history");
  }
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

export async function ptySpawn(
  id: string,
  rows: number,
  cols: number,
  shell: string | null,
  cwd?: string | null
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("pty_spawn", { id, rows, cols, shell, cwd: cwd ?? null });
    return;
  }
  previewBuffers.set(id, "");
  window.setTimeout(() => {
    emitPreviewOutput(
      id,
      `\x1b[2mReonucleus v${__APP_VERSION__} · ${cols}×${rows} · Ctrl+R history · Alt+A AI · Alt+, settings\x1b[0m\r\n${PROMPT}`
    );
  }, 16);
}

export async function ptyGetCwds(ids: string[]): Promise<Record<string, string>> {
  if (ids.length === 0 || !isTauriRuntime()) {
    return {};
  }
  try {
    return await invoke<Record<string, string>>("pty_get_cwds", { ids });
  } catch {
    return {};
  }
}

export async function getHomeDir(): Promise<string | null> {
  if (isTauriRuntime()) {
    try {
      return await invoke<string | null>("get_home_dir");
    } catch {
      return null;
    }
  }
  return "/home/user";
}

export async function ptyWrite(id: string, data: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("pty_write", { id, data });
    return;
  }
  let buf = previewBuffers.get(id) ?? "";
  for (const ch of data) {
    if (ch === "\r" || ch === "\n") {
      const cmd = buf.trim();
      previewBuffers.set(id, "");
      emitPreviewOutput(id, "\r\n");
      if (cmd === "clear") {
        emitPreviewOutput(id, "\x1b[2J\x1b[H" + PROMPT);
      } else if (cmd === "exit") {
        emitPreviewOutput(id, "logout\r\n");
        emitPreviewExit(id);
        return;
      } else if (cmd === "ls" || cmd === "ls -la") {
        emitPreviewOutput(
          id,
          "\x1b[1;34msrc\x1b[0m  \x1b[1;34msrc-tauri\x1b[0m  index.html  package.json  tsconfig.json  vite.config.ts\r\n" +
            PROMPT
        );
      } else if (cmd === "pwd") {
        emitPreviewOutput(id, "/home/user/repos/warp-term\r\n" + PROMPT);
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
      emitPreviewOutput(id, "^C\r\n" + PROMPT);
    } else if (ch >= " ") {
      buf += ch;
      previewBuffers.set(id, buf);
      emitPreviewOutput(id, ch);
    }
  }
}

export async function ptyResize(
  id: string,
  rows: number,
  cols: number
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("pty_resize", {
      id,
      rows: Math.max(1, Math.floor(rows)),
      cols: Math.max(1, Math.floor(cols)),
    });
  }
}

export async function ptyKill(id: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("pty_kill", { id });
    return;
  }
  previewBuffers.delete(id);
}

export async function ptyJumpDir(
  id: string,
  dir: string,
  isTui: boolean,
  bracketed: boolean
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<string>("pty_jump_dir", { id, dir, isTui, bracketed });
    return;
  }
  const quoted = `'${dir.replace(/'/g, "'\\''")}'`;
  await ptyWrite(id, `\x15cd -- ${quoted}\r`);
}

export async function ptyRestart(
  id: string,
  rows: number,
  cols: number,
  shell?: string | null,
  cwd?: string | null
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("pty_restart", {
      id,
      rows: Math.max(1, Math.floor(rows)),
      cols: Math.max(1, Math.floor(cols)),
      shell: shell ?? null,
      cwd: cwd ?? null,
    });
    return;
  }
  previewBuffers.set(id, "");
  emitPreviewOutput(id, `\x1b[2J\x1b[H${PROMPT}`);
}

export async function forceQuitApp(): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await invoke("force_quit_app");
      return;
    } catch {
      // Fall back to window.close()
    }
  }
  window.close();
}

export async function listenPtyOutput(
  handler: OutputListener
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen<PtyOutputPayload>("pty-output", (event) => {
      handler(event.payload);
    });
  }
  previewOutputListeners.add(handler);
  return () => {
    previewOutputListeners.delete(handler);
  };
}

export async function listenPtyExit(handler: ExitListener): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen<PtyExitPayload>("pty-exit", (event) => {
      handler(event.payload);
    });
  }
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
  if (isTauriRuntime()) {
    return invoke<AiResponse>("ai_query", {
      prompt: params.prompt,
      mode: params.mode,
      backend: params.backend,
      ollamaModel: params.ollamaModel,
      ollama_model: params.ollamaModel,
    });
  }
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
    const suggested = q.includes("large") || q.includes("100mb")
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
  [/(\bBearer\s+)[A-Za-z0-9._-]{20,}/gi, "$1[REDACTED]"],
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
  if (
    item.mode !== "enhance" &&
    item.mode !== "cmd" &&
    item.mode !== "ask"
  ) {
    return null;
  }
  const prompt =
    typeof item.prompt === "string"
      ? Array.from(redactPreviewSecrets(item.prompt.trim())).slice(0, 2000).join("")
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
  return { id, mode: item.mode, prompt, response, backend, elapsed_ms, created_at };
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

export async function loadAiHistory(): Promise<AiHistoryEntry[]> {
  if (isTauriRuntime()) {
    return invoke<AiHistoryEntry[]>("load_ai_history");
  }
  return readPreviewAiHistory();
}

export async function appendAiHistory(
  entry: AiHistoryEntry
): Promise<AiHistoryEntry[]> {
  if (isTauriRuntime()) {
    return invoke<AiHistoryEntry[]>("append_ai_history", { entry });
  }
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

export async function deleteAiHistoryEntry(
  id?: string | null
): Promise<AiHistoryEntry[]> {
  if (isTauriRuntime()) {
    return invoke<AiHistoryEntry[]>("delete_ai_history_entry", {
      id: id ?? null,
    });
  }
  if (!id) {
    writePreviewAiHistory([]);
    return [];
  }
  const next = readPreviewAiHistory().filter((item) => item.id !== id);
  writePreviewAiHistory(next);
  return next;
}
