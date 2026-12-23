export type SurfaceStyle = "glass" | "solid";

export type ThemePresetId =
  | "obsidian_glass"
  | "nordic_frost"
  | "cyber_dusk"
  | "solid_graphite"
  | "daylight_paper"
  | "cloudy_mist"
  | "one_dark"
  | "retro_crt";

export type CursorStyle = "bar" | "block" | "underline";

export type AiBackendId = "auto" | "claude" | "ollama" | "agy";

export type AiMode = "enhance" | "cmd" | "ask";

export type SplitDirection = "horizontal" | "vertical";

export type TabIconId =
  | "auto"
  | "terminal"
  | "sparkles"
  | "bot"
  | "cpu"
  | "code"
  | "file-edit"
  | "file-code"
  | "git-branch"
  | "activity"
  | "container"
  | "server"
  | "folder"
  | "flame";

export type DockZone = "left" | "right" | "top" | "bottom" | "center";

export interface PaneRuntimeMeta {
  cwd?: string | null;
  fg_process?: string | null;
}

export type SplitNode =
  | { type: "leaf"; paneId: string }
  | {
      type: "split";
      id: string;
      direction: SplitDirection;
      ratio?: number;
      first: SplitNode;
      second: SplitNode;
    };

export interface AppConfig {
  surface_style: SurfaceStyle;
  opacity: number;
  preset: ThemePresetId;
  font_size: number;
  font_family: string;
  padding: number;
  cursor_style: CursorStyle;
  ai_backend: AiBackendId;
  ollama_model: string;
  shell: string | null;
  ambient_gradient: boolean;
  gradient_intensity: number;
  window_radius: number;
  accent_override: string | null;
  onboarding_completed: boolean;
  shortcuts: Record<string, string>;
  tui_mouse_selection: boolean;
  auto_update: boolean;
}

export interface ToolStatus {
  id: string;
  name: string;
  description: string;
  category: string;
  installed: boolean;
  install_cmd: string;
  default_selected?: boolean;
}

export interface ToolInstallItemResult {
  id: string;
  name: string;
  success: boolean;
  message: string;
}

export interface ToolInstallProgressPayload {
  active: boolean;
  current_id: string | null;
  current_name: string | null;
  step: string;
  completed: number;
  total: number;
  queue?: string[];
  percent?: number | null;
  bytes_done?: number;
  bytes_total?: number;
  speed_bps?: number;
  elapsed_ms?: number;
  logs?: string[];
  results: ToolInstallItemResult[];
}

export type AppUpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "verifying"
  | "ready_to_restart"
  | "error";

export interface AppUpdateState {
  phase: AppUpdatePhase;
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  applied_version: string | null;
  release_url: string | null;
  release_notes: string | null;
  asset_name: string | null;
  asset_size: number;
  bytes_done: number;
  speed_bps: number;
  percent: number | null;
  can_self_update: boolean;
  message: string;
}

export interface ShellOption {
  id: string;
  label: string;
  path: string;
}

export interface AiResponse {
  text: string;
  is_error: boolean;
  elapsed_ms: number;
  backend: string;
}

export interface AiHistoryEntry {
  id: string;
  mode: AiMode;
  prompt: string;
  response: string;
  backend: string;
  elapsed_ms: number;
  created_at: number;
}

export interface PtyOutputPayload {
  id: string;
  data: string;
}

export interface PtyExitPayload {
  id: string;
}

export interface TerminalTab {
  id: string;
  title: string;
  customTitle?: boolean;
  icon?: TabIconId;
  root: SplitNode;
  activePaneId: string;
}

export type FloatingPinPosition =
  | "center"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export interface TerminalSession {
  id: string;
  name: string;
  tabs: TerminalTab[];
  activeTabId: string;
  floatingPaneId: string | null;
  floatingVisible: boolean;
  floatingPin?: FloatingPinPosition;
  floatingSize?: { w: number; h: number };
  createdAt: number;
  paneCwds?: Record<string, string>;
}

export type ActiveModal =
  | "none"
  | "settings"
  | "history"
  | "sessions"
  | "zoxide"
  | "files"
  | "dirs";

export type SettingsSection =
  | "appearance"
  | "typography"
  | "ai"
  | "shortcuts"
  | "about";
