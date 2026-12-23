/// <reference types="vite/client" />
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
  PaneRuntimeMeta,
  PtyExitPayload,
  PtyOutputPayload,
  ShellOption,
  ToolInstallProgressPayload,
  ToolStatus,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

type OutputListener = (payload: PtyOutputPayload) => void;
type ExitListener = (payload: PtyExitPayload) => void;

let mockPromise: Promise<typeof import("./tauriPreviewMock")> | null = null;
function loadPreviewMock() {
  return (mockPromise ??= import("./tauriPreviewMock"));
}

const ptyWriteChains = new Map<string, Promise<void>>();
const ptyWriteEpochs = new Map<string, number>();

function bumpPtyWriteEpoch(id: string): number {
  const next = (ptyWriteEpochs.get(id) ?? 0) + 1;
  ptyWriteEpochs.set(id, next);
  return next;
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

const EMPTY_APP_UPDATE_STATE: AppUpdateState = {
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
  message: "",
};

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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.loadConfig(sanitizeConfig);
  }
  return { ...DEFAULT_CONFIG };
}

export async function saveConfig(config: AppConfig): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("save_config", { config });
    return;
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    mock.saveConfig(config);
  }
}

export async function exportShortcutsFile(json: string): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("export_shortcuts_file", { json });
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.exportShortcutsFile(json);
  }
  return "";
}

export async function loadSessionsJson(): Promise<string | null> {
  if (isTauriRuntime()) {
    return invoke<string | null>("load_sessions");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.loadSessionsJson();
  }
  return null;
}

export async function saveSessionsJson(json: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("save_sessions", { json });
    return;
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    mock.saveSessionsJson(json);
  }
}

export async function checkTools(): Promise<ToolStatus[]> {
  if (isTauriRuntime()) {
    return invoke<ToolStatus[]>("check_tools");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.checkTools();
  }
  return [];
}

export async function installTools(
  toolIds: string[]
): Promise<ToolInstallProgressPayload> {
  if (isTauriRuntime()) {
    return invoke<ToolInstallProgressPayload>("install_tools", { toolIds });
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.installTools(toolIds);
  }
  return { ...EMPTY_TOOL_INSTALL_STATE };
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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.onToolInstallProgress(handler);
  }
  return () => {};
}

export async function getAppUpdateState(): Promise<AppUpdateState> {
  if (isTauriRuntime()) {
    return invoke<AppUpdateState>("get_app_update_state");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.getAppUpdateState();
  }
  return { ...EMPTY_APP_UPDATE_STATE };
}

export async function checkAppUpdate(): Promise<AppUpdateState> {
  if (isTauriRuntime()) {
    return invoke<AppUpdateState>("check_app_update");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.checkAppUpdate();
  }
  return { ...EMPTY_APP_UPDATE_STATE };
}

export async function installAppUpdate(): Promise<AppUpdateState> {
  if (isTauriRuntime()) {
    return invoke<AppUpdateState>("install_app_update");
  }
  return { ...EMPTY_APP_UPDATE_STATE };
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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.onAppUpdateProgress(handler);
  }
  return () => {};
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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.listShells();
  }
  return [];
}

export async function listDirs(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("list_dirs");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.listDirs();
  }
  return [];
}

export async function listFiles(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("list_files");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.listFiles();
  }
  return [];
}

export async function loadZoxideDirs(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("load_zoxide_dirs");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.loadZoxideDirs();
  }
  return [];
}

export async function loadHistory(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("load_history");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.loadHistory();
  }
  return [];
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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    mock.ptySpawn(id, rows, cols);
  }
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

export async function ptyGetPaneMeta(
  ids: string[]
): Promise<Record<string, PaneRuntimeMeta>> {
  if (ids.length === 0) return {};
  if (isTauriRuntime()) {
    try {
      return await invoke<Record<string, PaneRuntimeMeta>>("pty_get_pane_meta", {
        ids,
      });
    } catch {
      return {};
    }
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.ptyGetPaneMeta(ids);
  }
  return {};
}

export async function getHomeDir(): Promise<string | null> {
  if (isTauriRuntime()) {
    try {
      return await invoke<string | null>("get_home_dir");
    } catch {
      return null;
    }
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.getHomeDir();
  }
  return null;
}

export async function getDisplayRefreshRate(): Promise<number> {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    return 60;
  }
  const hz = await new Promise<number>((resolve) => {
    const deltas: number[] = [];
    let lastTs: number | null = null;
    let totalFrames = 0;
    const sample = (ts: number) => {
      totalFrames += 1;
      if (lastTs !== null) {
        const dt = ts - lastTs;
        if (dt >= 2 && dt <= 50) deltas.push(dt);
      }
      lastTs = ts;
      if (deltas.length >= 6 || totalFrames >= 14) {
        if (deltas.length === 0) {
          resolve(60);
          return;
        }
        deltas.sort((a, b) => a - b);
        const median = deltas[Math.floor(deltas.length / 2)];
        resolve(Math.max(30, Math.min(360, Math.round(1000 / median))));
        return;
      }
      window.requestAnimationFrame(sample);
    };
    window.requestAnimationFrame(sample);
  });
  if (isTauriRuntime()) {
    void invoke<number>("set_display_refresh_rate", { hz }).catch(() => {});
  }
  return hz;
}

export function ptyWrite(id: string, data: string): Promise<void> {
  if (isTauriRuntime()) {
    // Rust pty_write is a synchronous ~100ns bounded try_send preserving strict FIFO IPC order.
    return invoke<void>("pty_write", { id, data }).catch(() => {});
  }
  const epoch = ptyWriteEpochs.get(id) ?? 0;
  const prev = ptyWriteChains.get(id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    if ((ptyWriteEpochs.get(id) ?? 0) !== epoch) {
      return;
    }
    if (import.meta.env.DEV) {
      const mock = await loadPreviewMock();
      mock.ptyWrite(id, data);
    }
  });
  const cleanup = () => {
    if (ptyWriteChains.get(id) === next) {
      ptyWriteChains.delete(id);
    }
  };
  ptyWriteChains.set(id, next);
  next.then(cleanup, cleanup);
  return next;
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
  bumpPtyWriteEpoch(id);
  ptyWriteChains.delete(id);
  if (isTauriRuntime()) {
    await invoke("pty_kill", { id });
    ptyWriteEpochs.delete(id);
    return;
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    mock.ptyKill(id);
  }
  ptyWriteEpochs.delete(id);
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
  if (import.meta.env.DEV) {
    const quoted = `'${dir.replace(/'/g, "'\\''")}'`;
    await ptyWrite(id, `\x15cd -- ${quoted}\r`);
  }
}

export async function ptyRestart(
  id: string,
  rows: number,
  cols: number,
  shell?: string | null,
  cwd?: string | null
): Promise<void> {
  bumpPtyWriteEpoch(id);
  ptyWriteChains.delete(id);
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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    mock.ptyRestart(id);
  }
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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.listenPtyOutput(handler);
  }
  return () => {};
}

export async function listenPtyExit(handler: ExitListener): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen<PtyExitPayload>("pty-exit", (event) => {
      handler(event.payload);
    });
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.listenPtyExit(handler);
  }
  return () => {};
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
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.aiQuery(params);
  }
  return {
    text: "AI backend unavailable outside Tauri runtime.",
    is_error: true,
    elapsed_ms: 0,
    backend: "none",
  };
}

export async function loadAiHistory(): Promise<AiHistoryEntry[]> {
  if (isTauriRuntime()) {
    return invoke<AiHistoryEntry[]>("load_ai_history");
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.loadAiHistory();
  }
  return [];
}

export async function appendAiHistory(
  entry: AiHistoryEntry
): Promise<AiHistoryEntry[]> {
  if (isTauriRuntime()) {
    return invoke<AiHistoryEntry[]>("append_ai_history", { entry });
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.appendAiHistory(entry);
  }
  return [];
}

export async function deleteAiHistoryEntry(
  id?: string | null
): Promise<AiHistoryEntry[]> {
  if (isTauriRuntime()) {
    return invoke<AiHistoryEntry[]>("delete_ai_history_entry", {
      id: id ?? null,
    });
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.deleteAiHistoryEntry(id);
  }
  return [];
}

let lastOpenedLinkKey = "";
let lastOpenedLinkAt = -Infinity;

export async function openTerminalLink(
  paneId: string | null,
  target: string
): Promise<string | null> {
  const clean = target.trim();
  if (!clean) return null;
  const now = performance.now();
  const key = `${paneId ?? ""}\0${clean}`;
  if (key === lastOpenedLinkKey && now - lastOpenedLinkAt < 120) {
    return null;
  }
  lastOpenedLinkKey = key;
  lastOpenedLinkAt = now;
  if (isTauriRuntime()) {
    try {
      return await invoke<string>("open_terminal_link", {
        paneId,
        target: clean,
      });
    } catch {
      return null;
    }
  }
  if (import.meta.env.DEV) {
    const mock = await loadPreviewMock();
    return mock.openTerminalLink(paneId, clean);
  }
  return null;
}
