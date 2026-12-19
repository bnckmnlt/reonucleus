import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  Info,
  Keyboard,
  type LucideIcon,
  Palette,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Type,
  Upload,
  X,
} from "lucide-react";
import { exportShortcutsFile, listShells } from "../tauriBridge";
import { formatBytesCompact } from "../treeUtils";
import {
  buildShortcutsExportJson,
  formatKeyEvent,
  getShortcut,
  MAX_SHORTCUTS_IMPORT_BYTES,
  parseShortcutsImportJson,
  type ShortcutActionId,
} from "../shortcuts";
import { FONT_FAMILY_OPTIONS, THEME_PRESET_LIST } from "../themes";
import { Select } from "./Select";
import type {
  AiBackendId,
  AppConfig,
  AppUpdateState,
  CursorStyle,
  SettingsSection,
  ShellOption,
} from "../types";

interface SettingsModalProps {
  config: AppConfig;
  saveStatus: "idle" | "saved" | "error";
  initialSection?: SettingsSection;
  updateState?: AppUpdateState | null;
  onUpdateConfig: (patch: Partial<AppConfig>) => void;
  onCheckUpdate?: () => void;
  onInstallUpdate?: () => void;
  onRelaunchApp?: () => void;
  onOpenOnboarding?: () => void;
  onClose: () => void;
}

const NAV_ITEMS: Array<{
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
}> = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "typography", label: "Typography", icon: Type },
  { id: "ai", label: "AI Assistant", icon: Sparkles },
  { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
  { id: "about", label: "About", icon: Info },
];

const ACCENT_SWATCHES: Array<{ label: string; value: string | null }> = [
  { label: "Theme default", value: null },
  { label: "Sky", value: "#58a6ff" },
  { label: "Indigo", value: "#7c9bff" },
  { label: "Emerald", value: "#34d399" },
  { label: "Rose", value: "#f472b6" },
  { label: "Amber", value: "#f59e0b" },
  { label: "Violet", value: "#a78bfa" },
];

interface ShortcutRowDef {
  id?: ShortcutActionId;
  action: string;
  detail: string;
  keys?: string[];
}

const SHORTCUT_GROUPS: Array<{
  title: string;
  rows: ShortcutRowDef[];
}> = [
  {
    title: "Tabs & Split Panes",
    rows: [
      { id: "new_tab", action: "New tab", detail: "Open a shell tab in the active session" },
      { id: "split_pane", action: "Split active pane", detail: "Divide pane (hold Shift to flip axis)" },
      { id: "close_pane", action: "Close active pane", detail: "Terminate focused split, floating pane, or tab" },
      { id: "focus_prev_pane", action: "Focus previous pane", detail: "Move keyboard focus to the previous split pane" },
      { id: "focus_next_pane", action: "Focus next pane", detail: "Move keyboard focus to the next split pane" },
      { action: "Switch tabs", detail: "Move directly to the previous or next tab", keys: ["Alt", "← / →"] },
      { id: "toggle_floating", action: "Floating scratchpad", detail: "Show or minimize the centered floating terminal" },
      { id: "sessions", action: "Switch or create session", detail: "Jump between named workspaces" },
      { id: "lock_mode", action: "Toggle Lock Mode", detail: "Pass all key combinations straight to the terminal" },
      { action: "Emergency Force Quit", detail: "Immediately terminate all shells and exit if unresponsive", keys: ["Ctrl", "Alt", "Shift", "Q"] },
    ],
  },
  {
    title: "Zellij / Omakub Chord Modes",
    rows: [
      {
        action: "Pane mode",
        detail: "n/r right · d down · x close · w/f float · h/l focus · Esc",
        keys: ["Ctrl", "P"],
      },
      {
        action: "Tab mode",
        detail: "n new · x close · h/l switch · 1-9 jump · Esc",
        keys: ["Ctrl", "Shift", "T"],
      },
    ],
  },
  {
    title: "AI, Search, History & Settings",
    rows: [
      { id: "ai_bar", action: "AI Command Bar", detail: "Enhance prompts, suggest shell commands, or ask AI" },
      { id: "search_terminal", action: "Search terminal output", detail: "Find text or regex in the active terminal" },
      { id: "history", action: "Command history", detail: "Search disk and in-session shell history" },
      { id: "settings", action: "Settings", detail: "Open appearance, font, and AI preferences" },
      { action: "Shortcuts help", detail: "Jump straight to this keyboard reference", keys: ["Alt+?", "F1"] },
    ],
  },
  {
    title: "Shell & Productivity",
    rows: [
      { id: "zoxide", action: "Zoxide interactive jump", detail: "Fuzzy directory jump overlay (zi)" },
      { id: "dirs", action: "Quick directory picker", detail: "Browse and jump to workspace directories" },
      { id: "files", action: "Quick file picker", detail: "Fuzzy file selector overlay" },
      { action: "Clear screen", detail: "Clear terminal viewport", keys: ["Ctrl", "L"] },
      { action: "Interrupt process", detail: "Send SIGINT to running command", keys: ["Ctrl", "C"] },
      { action: "Exit / EOF", detail: "Close shell or end input stream", keys: ["Ctrl", "D"] },
      { action: "Line start / end", detail: "Jump cursor to beginning or end of line", keys: ["Ctrl", "A / E"] },
      { action: "Clear before / after cursor", detail: "Kill text to start or end of line", keys: ["Ctrl", "U / K"] },
      { action: "Delete word", detail: "Delete previous word", keys: ["Ctrl", "W"] },
      { action: "Copy / Paste", detail: "Copy selection or paste from clipboard", keys: ["Ctrl", "Shift", "C / V"] },
    ],
  },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  config,
  saveStatus,
  initialSection = "appearance",
  updateState,
  onUpdateConfig,
  onCheckUpdate,
  onInstallUpdate,
  onRelaunchApp,
  onOpenOnboarding,
  onClose,
}) => {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [shortcutIoStatus, setShortcutIoStatus] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);
  const [shells, setShells] = useState<ShellOption[]>([
    { id: "auto", label: "Auto (System Default)", path: "" },
  ]);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const shortcutFileInputRef = useRef<HTMLInputElement | null>(null);

  const shortcutConflicts = useMemo(() => {
    const byCombo = new Map<string, Array<{ id: ShortcutActionId; label: string }>>();
    for (const group of SHORTCUT_GROUPS) {
      for (const row of group.rows) {
        if (!row.id) continue;
        const combo = getShortcut(config, row.id).toLowerCase();
        const list = byCombo.get(combo) ?? [];
        list.push({ id: row.id, label: row.action });
        byCombo.set(combo, list);
      }
    }
    const conflicts = new Map<ShortcutActionId, string>();
    for (const entries of byCombo.values()) {
      if (entries.length > 1) {
        for (const entry of entries) {
          const others = entries
            .filter((o) => o.id !== entry.id)
            .map((o) => o.label);
          conflicts.set(entry.id, others[0] ?? "another action");
        }
      }
    }
    return conflicts;
  }, [config]);

  useEffect(() => {
    if (!recordingId) {
      delete document.documentElement.dataset.recordingShortcut;
      return;
    }
    document.documentElement.dataset.recordingShortcut = "true";
    const onCaptureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingId(null);
        return;
      }
      const combo = formatKeyEvent(e);
      if (!combo) return;
      const hasModifier = e.ctrlKey || e.altKey || e.metaKey;
      const isFnKey = /^F([1-9]|1[0-2])$/.test(e.key);
      if (!hasModifier && !isFnKey) return;
      onUpdateConfig({
        shortcuts: { ...config.shortcuts, [recordingId]: combo },
      });
      setRecordingId(null);
    };
    window.addEventListener("keydown", onCaptureKey, { capture: true });
    return () => {
      window.removeEventListener("keydown", onCaptureKey, { capture: true });
      delete document.documentElement.dataset.recordingShortcut;
    };
  }, [recordingId, config.shortcuts, onUpdateConfig]);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    let cancelled = false;
    void listShells()
      .then((list) => {
        if (!cancelled && list.length > 0) {
          setShells(list);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const firstBtn = dialogRef.current?.querySelector<HTMLElement>(
      ".settings-nav-btn.is-active"
    );
    firstBtn?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }

    if (e.key === "Tab" && dialogRef.current) {
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const handleExportShortcuts = async () => {
    setShortcutIoStatus(null);
    try {
      const json = buildShortcutsExportJson(config, __APP_VERSION__);
      const target = await exportShortcutsFile(json);
      if (!target || target.toLowerCase() === "cancelled") {
        return;
      }
      setShortcutIoStatus({
        kind: "success",
        message: `Exported shortcuts to ${target}`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : String(err ?? "Export failed");
      if (msg.toLowerCase() === "cancelled") return;
      setShortcutIoStatus({
        kind: "error",
        message: msg,
      });
    }
  };

  const handleImportShortcutsFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setShortcutIoStatus(null);
    try {
      if (file.size > MAX_SHORTCUTS_IMPORT_BYTES) {
        setShortcutIoStatus({
          kind: "error",
          message: "Shortcuts file exceeds the 64 KB limit.",
        });
        return;
      }
      const rawText = await file.text();
      const parsed = parseShortcutsImportJson(rawText);
      setRecordingId(null);
      onUpdateConfig({ shortcuts: parsed.overrides });
      const skippedNote =
        parsed.skippedCount > 0 ? ` (${parsed.skippedCount} skipped)` : "";
      setShortcutIoStatus({
        kind: "success",
        message: `Imported ${parsed.importedCount} shortcut${
          parsed.importedCount === 1 ? "" : "s"
        }${skippedNote}`,
      });
    } catch (err) {
      setShortcutIoStatus({
        kind: "error",
        message:
          err instanceof Error
            ? err.message
            : "Could not import shortcuts file.",
      });
    } finally {
      e.target.value = "";
    }
  };

  const activeTitle =
    NAV_ITEMS.find((item) => item.id === section)?.label ?? "Settings";
  const isGlass = config.surface_style === "glass";
  const opacityPct = Math.round(config.opacity * 100);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        onKeyDown={handleKeyDown}
      >
        <aside className="settings-sidebar" aria-label="Settings categories">
          <nav className="settings-nav">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`settings-nav-btn${active ? " is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setSection(item.id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
          <div className="settings-sidebar-footer">
            <kbd className="keycap">Esc</kbd>
            <span>Close</span>
          </div>
        </aside>

        <div className="settings-main">
          <header className="settings-header">
            <h2 id="settings-modal-title" className="settings-title">
              {activeTitle}
            </h2>
            <div className="settings-header-actions">
              <div
                className={`saved-badge${
                  saveStatus === "saved"
                    ? " is-visible"
                    : saveStatus === "error"
                      ? " is-visible is-error"
                      : ""
                }`}
                role="status"
                aria-live="polite"
              >
                {saveStatus === "saved" && (
                  <>
                    <Check size={14} aria-hidden="true" />
                    <span>Saved</span>
                  </>
                )}
                {saveStatus === "error" && <span>Save failed</span>}
              </div>
              <button
                type="button"
                className="icon-close-btn"
                aria-label="Close settings"
                onClick={onClose}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="settings-scroll">
            {section === "appearance" && (
              <>
                <div className="setting-group">
                  <h3 className="setting-group-label">Window surface</h3>
                  <div className="setting-card">
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="translucent-glass-switch"
                          className="setting-row-title"
                        >
                          Translucent glass
                        </label>
                        <p className="setting-row-subtitle">
                          Blend terminal surface with desktop backdrop
                        </p>
                      </div>
                      <button
                        id="translucent-glass-switch"
                        type="button"
                        role="switch"
                        aria-checked={isGlass}
                        className={`pill-switch${isGlass ? " is-on" : ""}`}
                        onClick={() =>
                          onUpdateConfig({
                            surface_style: isGlass ? "solid" : "glass",
                          })
                        }
                      >
                        <span className="pill-switch-thumb" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="window-opacity-range"
                          className="setting-row-title"
                        >
                          Window opacity
                        </label>
                        <p className="setting-row-subtitle">
                          {isGlass
                            ? "Surface density from 60% to 100%"
                            : "Enable translucent glass to preview opacity"}
                        </p>
                      </div>
                      <div className="slider-control">
                        <input
                          id="window-opacity-range"
                          name="window_opacity"
                          type="range"
                          min={60}
                          max={100}
                          step={1}
                          value={opacityPct}
                          disabled={!isGlass}
                          onChange={(e) =>
                            onUpdateConfig({
                              opacity: Number(e.target.value) / 100,
                            })
                          }
                        />
                        <span className="slider-value">
                          {isGlass ? `${opacityPct}%` : "100%"}
                        </span>
                      </div>
                    </div>

                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="ambient-gradient-switch"
                          className="setting-row-title"
                        >
                          Ambient gradient
                        </label>
                        <p className="setting-row-subtitle">
                          Subtle Warp-style atmospheric backdrop glow
                        </p>
                      </div>
                      <button
                        id="ambient-gradient-switch"
                        type="button"
                        role="switch"
                        aria-checked={config.ambient_gradient}
                        className={`pill-switch${config.ambient_gradient ? " is-on" : ""}`}
                        onClick={() =>
                          onUpdateConfig({
                            ambient_gradient: !config.ambient_gradient,
                          })
                        }
                      >
                        <span className="pill-switch-thumb" aria-hidden="true" />
                      </button>
                    </div>

                    {config.ambient_gradient && (
                      <div className="setting-row">
                        <div className="setting-row-copy">
                          <label
                            htmlFor="gradient-intensity-range"
                            className="setting-row-title"
                          >
                            Gradient intensity
                          </label>
                          <p className="setting-row-subtitle">
                            Atmospheric glow strength (0% to 100%)
                          </p>
                        </div>
                        <div className="slider-control">
                          <input
                            id="gradient-intensity-range"
                            name="gradient_intensity"
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Math.round(config.gradient_intensity * 100)}
                            onChange={(e) =>
                              onUpdateConfig({
                                gradient_intensity: Number(e.target.value) / 100,
                              })
                            }
                          />
                          <span className="slider-value">
                            {Math.round(config.gradient_intensity * 100)}%
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="window-radius-range"
                          className="setting-row-title"
                        >
                          Window corner radius
                        </label>
                        <p className="setting-row-subtitle">
                          Outer frameless window corner rounding (0px to 20px)
                        </p>
                      </div>
                      <div className="slider-control">
                        <input
                          id="window-radius-range"
                          name="window_radius"
                          type="range"
                          min={0}
                          max={20}
                          step={1}
                          value={config.window_radius}
                          onChange={(e) =>
                            onUpdateConfig({
                              window_radius: Number(e.target.value),
                            })
                          }
                        />
                        <span className="slider-value">
                          {config.window_radius}px
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="setting-group">
                  <h3 className="setting-group-label">Accent color</h3>
                  <div className="setting-card">
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <div className="setting-row-title">Highlight accent</div>
                        <p className="setting-row-subtitle">
                          Override the active theme accent across tabs and controls
                        </p>
                      </div>
                      <div className="accent-swatch-row" role="radiogroup" aria-label="Accent color">
                        {ACCENT_SWATCHES.map((swatch) => {
                          const selected = config.accent_override === swatch.value;
                          return (
                            <button
                              key={swatch.label}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              title={swatch.label}
                              className={`accent-swatch-btn${selected ? " is-selected" : ""}${
                                swatch.value === null ? " is-default" : ""
                              }`}
                              style={
                                swatch.value
                                  ? { backgroundColor: swatch.value }
                                  : undefined
                              }
                              onClick={() =>
                                onUpdateConfig({ accent_override: swatch.value })
                              }
                            >
                              {swatch.value === null && "Auto"}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="setting-group">
                  <h3 className="setting-group-label">Theme preset</h3>
                  <div
                    className="theme-preset-grid"
                    role="radiogroup"
                    aria-label="Theme preset"
                  >
                    {THEME_PRESET_LIST.map((preset) => {
                      const selected = config.preset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          className={`theme-preset-card${
                            selected ? " is-selected" : ""
                          }`}
                          onClick={() => onUpdateConfig({ preset: preset.id })}
                        >
                          <div className="theme-preset-top">
                            <div className="theme-swatches" aria-hidden="true">
                              {preset.swatches.map((hex, idx) => (
                                <span
                                  key={idx}
                                  className="theme-swatch-dot"
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                            </div>
                            {selected && (
                              <span
                                className="theme-selected-check"
                                aria-hidden="true"
                              >
                                <Check size={15} />
                              </span>
                            )}
                          </div>
                          <div className="theme-preset-name">{preset.name}</div>
                          <div className="theme-preset-sub">
                            {preset.subtitle}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {section === "typography" && (
              <div className="setting-group">
                <h3 className="setting-group-label">Terminal text & cursor</h3>
                <div className="setting-card">
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <label
                        htmlFor="terminal-font-select"
                        className="setting-row-title"
                      >
                        Terminal font
                      </label>
                      <p className="setting-row-subtitle">
                        Nerd Font–compatible monospace face for icons & ligatures
                      </p>
                    </div>
                    <Select
                      id="terminal-font-select"
                      value={config.font_family}
                      ariaLabel="Terminal font"
                      options={FONT_FAMILY_OPTIONS}
                      onChange={(v) => onUpdateConfig({ font_family: v })}
                    />
                  </div>

                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <label
                        htmlFor="font-size-range"
                        className="setting-row-title"
                      >
                        Font size
                      </label>
                      <p className="setting-row-subtitle">
                        Monospace character scale across panes
                      </p>
                    </div>
                    <div className="slider-control">
                      <input
                        id="font-size-range"
                        name="font_size"
                        type="range"
                        min={11}
                        max={22}
                        step={1}
                        value={config.font_size}
                        onChange={(e) =>
                          onUpdateConfig({
                            font_size: Number(e.target.value),
                          })
                        }
                      />
                      <span className="slider-value">{config.font_size} px</span>
                    </div>
                  </div>

                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <label
                        htmlFor="inner-padding-range"
                        className="setting-row-title"
                      >
                        Inner padding
                      </label>
                      <p className="setting-row-subtitle">
                        Breathing room around terminal cells
                      </p>
                    </div>
                    <div className="slider-control">
                      <input
                        id="inner-padding-range"
                        name="padding"
                        type="range"
                        min={4}
                        max={32}
                        step={2}
                        value={config.padding}
                        onChange={(e) =>
                          onUpdateConfig({
                            padding: Number(e.target.value),
                          })
                        }
                      />
                      <span className="slider-value">{config.padding} px</span>
                    </div>
                  </div>

                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <span
                        id="cursor-style-label"
                        className="setting-row-title"
                      >
                        Cursor style
                      </span>
                      <p className="setting-row-subtitle">
                        Caret shape inside active terminal panes
                      </p>
                    </div>
                    <div
                      className="segmented-control"
                      role="radiogroup"
                      aria-labelledby="cursor-style-label"
                    >
                      {(
                        [
                          { id: "bar", label: "Bar" },
                          { id: "block", label: "Block" },
                          { id: "underline", label: "Underline" },
                        ] as Array<{ id: CursorStyle; label: string }>
                      ).map((opt) => {
                        const active = config.cursor_style === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`segmented-btn${
                              active ? " is-active" : ""
                            }`}
                            onClick={() =>
                              onUpdateConfig({ cursor_style: opt.id })
                            }
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <label
                        htmlFor="tui-mouse-selection-switch"
                        className="setting-row-title"
                      >
                        Mouse selection in CLI apps
                      </label>
                      <p className="setting-row-subtitle">
                        Drag to select text inside TUI apps like Claude, Agy, and Codex (Shift+Click for TUI clicks)
                      </p>
                    </div>
                    <button
                      id="tui-mouse-selection-switch"
                      type="button"
                      role="switch"
                      aria-checked={config.tui_mouse_selection}
                      className={`pill-switch${config.tui_mouse_selection ? " is-on" : ""}`}
                      onClick={() =>
                        onUpdateConfig({
                          tui_mouse_selection: !config.tui_mouse_selection,
                        })
                      }
                    >
                      <span className="pill-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {section === "ai" && (
              <>
                <div className="setting-group">
                  <h3 className="setting-group-label">CLI provider</h3>
                  <div className="setting-card">
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="ai-backend-select"
                          className="setting-row-title"
                        >
                          AI backend
                        </label>
                        <p className="setting-row-subtitle">
                          Local CLI binary invoked by Alt+A command bar
                        </p>
                      </div>
                      <Select
                        id="ai-backend-select"
                        value={config.ai_backend}
                        ariaLabel="AI backend"
                        options={[
                          { value: "ollama", label: "ollama (built-in local AI)" },
                          { value: "auto", label: "auto (prefer local ollama)" },
                          { value: "agy", label: "agy" },
                          { value: "claude", label: "claude (subscription CLI)" },
                        ]}
                        onChange={(v) =>
                          onUpdateConfig({
                            ai_backend: v as AiBackendId,
                          })
                        }
                      />
                    </div>

                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="ollama-model-input"
                          className="setting-row-title"
                        >
                          Ollama model
                        </label>
                        <p className="setting-row-subtitle">
                          Lightweight local reasoning model (default: qwen3:1.7b, auto-pulled by Tool Setup)
                        </p>
                      </div>
                      <input
                        id="ollama-model-input"
                        name="ollama_model"
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        className="setting-input"
                        placeholder="qwen3:1.7b"
                        value={config.ollama_model}
                        onChange={(e) =>
                          onUpdateConfig({ ollama_model: e.target.value })
                        }
                      />
                    </div>

                    {onOpenOnboarding && (
                      <div className="setting-row">
                        <div className="setting-row-copy">
                          <div className="setting-row-title">
                            Local AI &amp; CLI Tool Setup
                          </div>
                          <p className="setting-row-subtitle">
                            Install or repair headless Ollama + Qwen3 1.7B and recommended CLI tools
                          </p>
                        </div>
                        <button
                          type="button"
                          className="onboarding-skip-btn"
                          onClick={onOpenOnboarding}
                        >
                          Run Tool Setup
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="setting-group">
                  <h3 className="setting-group-label">Shell environment</h3>
                  <div className="setting-card">
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="default-shell-select"
                          className="setting-row-title"
                        >
                          Default shell
                        </label>
                        <p className="setting-row-subtitle">
                          Auto-detected shells on your system (takes effect on new tabs/panes)
                        </p>
                      </div>
                      <Select
                        id="default-shell-select"
                        value={config.shell ?? ""}
                        ariaLabel="Default shell"
                        options={shells.map((s) => ({
                          value: s.path,
                          label: s.label,
                        }))}
                        onChange={(val) =>
                          onUpdateConfig({ shell: val ? val : null })
                        }
                      />
                    </div>
                  </div>
                </div>
              </>
            )}

            {section === "shortcuts" && (
              <>
                <input
                  ref={shortcutFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  tabIndex={-1}
                  aria-hidden="true"
                  className="sr-only"
                  onChange={(e) => {
                    void handleImportShortcutsFile(e);
                  }}
                />

                <div className="shortcuts-toolbar">
                  <p className="shortcuts-toolbar-hint">
                    Click any highlighted shortcut to rebind it. Press Esc to cancel.
                  </p>
                  <div className="shortcuts-toolbar-actions">
                    <button
                      type="button"
                      className="shortcuts-io-btn"
                      onClick={() => shortcutFileInputRef.current?.click()}
                    >
                      <Upload size={14} aria-hidden="true" />
                      <span>Import…</span>
                    </button>
                    <button
                      type="button"
                      className="shortcuts-io-btn"
                      onClick={() => {
                        void handleExportShortcuts();
                      }}
                    >
                      <Download size={14} aria-hidden="true" />
                      <span>Export</span>
                    </button>
                    <button
                      type="button"
                      className="shortcuts-reset-btn"
                      disabled={Object.keys(config.shortcuts ?? {}).length === 0}
                      onClick={() => {
                        setRecordingId(null);
                        setShortcutIoStatus(null);
                        onUpdateConfig({ shortcuts: {} });
                      }}
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      <span>Reset defaults</span>
                    </button>
                  </div>
                </div>

                <p
                  className={
                    shortcutIoStatus
                      ? `shortcuts-io-status${
                          shortcutIoStatus.kind === "error" ? " is-error" : ""
                        }`
                      : "sr-only"
                  }
                  role="status"
                  aria-live="polite"
                >
                  {shortcutIoStatus?.message ?? ""}
                </p>

                {SHORTCUT_GROUPS.map((group) => (
                  <div key={group.title} className="setting-group">
                    <h3 className="setting-group-label">{group.title}</h3>
                    <div className="setting-card">
                      {group.rows.map((row) => {
                        const isRebindable = Boolean(row.id);
                        const isRecording = Boolean(row.id && recordingId === row.id);
                        const conflictWith = row.id
                          ? shortcutConflicts.get(row.id)
                          : undefined;
                        const displayKeys = row.id
                          ? getShortcut(config, row.id).split("+")
                          : (row.keys ?? []);

                        return (
                          <div key={row.action} className="setting-row">
                            <div className="setting-row-copy">
                              <div className="setting-row-title">{row.action}</div>
                              <p className="setting-row-subtitle">{row.detail}</p>
                            </div>
                            <div className="shortcut-row-controls">
                              {conflictWith && !isRecording && (
                                <span
                                  className="shortcut-conflict-badge"
                                  role="alert"
                                  title={`Conflicts with ${conflictWith}`}
                                >
                                  <AlertTriangle size={14} aria-hidden="true" />
                                  <span>Conflicts with {conflictWith}</span>
                                </span>
                              )}
                              {isRebindable && row.id ? (
                                <button
                                  type="button"
                                  className={`shortcut-rebind-btn${
                                    isRecording ? " is-recording" : ""
                                  }${conflictWith ? " has-conflict" : ""}`}
                                  aria-label={
                                    isRecording
                                      ? `Recording shortcut for ${row.action}. Press keys or Escape to cancel.`
                                      : `Rebind ${row.action}, currently ${getShortcut(config, row.id)}`
                                  }
                                  aria-live="polite"
                                  onClick={() =>
                                    setRecordingId((prev) =>
                                      prev === row.id ? null : row.id!
                                    )
                                  }
                                >
                                  {isRecording ? (
                                    <span className="shortcut-recording-label">
                                      Press keys...
                                    </span>
                                  ) : (
                                    <span className="keycap-group">
                                      {displayKeys.map((k, idx) => (
                                        <React.Fragment key={`${k}-${idx}`}>
                                          {idx > 0 && (
                                            <span
                                              className="keycap-plus"
                                              aria-hidden="true"
                                            >
                                              +
                                            </span>
                                          )}
                                          <kbd className="keycap">{k}</kbd>
                                        </React.Fragment>
                                      ))}
                                    </span>
                                  )}
                                </button>
                              ) : (
                                <div className="keycap-group">
                                  {displayKeys.map((k, idx) => (
                                    <React.Fragment key={`${k}-${idx}`}>
                                      {idx > 0 && (
                                        <span
                                          className="keycap-plus"
                                          aria-hidden="true"
                                        >
                                          +
                                        </span>
                                      )}
                                      <kbd className="keycap">{k}</kbd>
                                    </React.Fragment>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </>
            )}

            {section === "about" && (
              <>
                <div className="setting-group">
                  <h3 className="setting-group-label">Software updates</h3>
                  <div className="setting-card">
                    <div className="setting-row">
                      {(() => {
                        const phase = updateState?.phase ?? "idle";
                        const pct =
                          typeof updateState?.percent === "number" &&
                          Number.isFinite(updateState.percent)
                            ? Math.max(0, Math.min(100, updateState.percent))
                            : null;
                        const speedText =
                          (updateState?.speed_bps ?? 0) > 0
                            ? ` · ${formatBytesCompact(updateState?.speed_bps ?? 0)}/s`
                            : "";

                        let title = `Version v${__APP_VERSION__}`;
                        if (phase === "checking") {
                          title = "Checking for updates…";
                        } else if (phase === "up_to_date") {
                          title = "Reonucleus is up to date";
                        } else if (phase === "available") {
                          title = `Update available: v${updateState?.latest_version ?? ""}`;
                        } else if (phase === "downloading") {
                          title = `Downloading v${updateState?.latest_version ?? ""}…`;
                        } else if (phase === "verifying") {
                          title = `Verifying SHA-256 & installing v${updateState?.latest_version ?? ""}…`;
                        } else if (phase === "ready_to_restart") {
                          title = `Updated to v${updateState?.applied_version ?? updateState?.latest_version ?? ""}`;
                        } else if (phase === "error") {
                          title = "Update check failed";
                        }

                        return (
                          <>
                            <div className="setting-row-copy">
                              <div className="setting-row-title">{title}</div>
                              {phase === "error" ? (
                                <p className="tool-error-note" role="alert">
                                  <AlertTriangle size={12} aria-hidden="true" />
                                  <span>
                                    {updateState?.message || "Unable to complete update"}
                                  </span>
                                </p>
                              ) : phase === "downloading" || phase === "verifying" ? (
                                <div className="update-progress-wrap">
                                  <p className="setting-row-subtitle">
                                    {phase === "verifying"
                                      ? "Verifying SHA-256 digest & swapping binary…"
                                      : updateState && updateState.asset_size > 0
                                        ? `${Math.round(pct ?? 0)}% · ${formatBytesCompact(updateState.bytes_done)} / ${formatBytesCompact(updateState.asset_size)}${speedText}`
                                        : updateState?.message || "Downloading release…"}
                                  </p>
                                  <div
                                    className="tui-rail-track"
                                    role="progressbar"
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-valuenow={Math.round(pct ?? 0)}
                                    aria-label="App update download progress"
                                  >
                                    <div
                                      className="tui-rail-fill"
                                      style={{
                                        transform: `scaleX(${Math.max(0.04, (pct ?? 8) / 100)})`,
                                      }}
                                    />
                                  </div>
                                </div>
                              ) : (
                                <p className="setting-row-subtitle">
                                  {phase === "available" && updateState?.can_self_update
                                    ? `${
                                        updateState.asset_size > 0
                                          ? `${formatBytesCompact(updateState.asset_size)} · `
                                          : ""
                                      }SHA-256 verified portable binary from GitHub Releases`
                                    : phase === "ready_to_restart"
                                      ? "Installed on disk — active in new windows automatically, or relaunch Reonucleus now (closes open tabs)"
                                      : updateState?.message ||
                                        "Check GitHub Releases for the latest Linux & Windows build"}
                                </p>
                              )}
                            </div>
                            <div className="update-actions">
                              {phase === "ready_to_restart" && onRelaunchApp ? (
                                <button
                                  type="button"
                                  className="onboarding-primary-btn"
                                  onClick={onRelaunchApp}
                                >
                                  <RotateCcw size={14} aria-hidden="true" />
                                  <span>Relaunch Terminal</span>
                                </button>
                              ) : phase === "available" &&
                                updateState?.can_self_update &&
                                onInstallUpdate ? (
                                <button
                                  type="button"
                                  className="onboarding-primary-btn"
                                  onClick={onInstallUpdate}
                                >
                                  <Download size={14} aria-hidden="true" />
                                  <span>Update Now</span>
                                </button>
                              ) : phase === "downloading" || phase === "verifying" ? (
                                <button
                                  type="button"
                                  className="onboarding-primary-btn"
                                  disabled
                                >
                                  <Download size={14} aria-hidden="true" />
                                  <span>Updating…</span>
                                </button>
                              ) : (
                                onCheckUpdate && (
                                  <button
                                    type="button"
                                    className="onboarding-skip-btn"
                                    disabled={phase === "checking"}
                                    onClick={onCheckUpdate}
                                  >
                                    <RefreshCw size={14} aria-hidden="true" />
                                    <span>
                                      {phase === "checking"
                                        ? "Checking…"
                                        : phase === "error"
                                          ? "Retry"
                                          : phase === "up_to_date"
                                            ? "Check Again"
                                            : "Check for Updates"}
                                    </span>
                                  </button>
                                )
                              )}
                            </div>
                          </>
                        );
                      })()}
                    </div>

                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <label
                          htmlFor="auto-update-switch"
                          className="setting-row-title"
                        >
                          Automatic updates
                        </label>
                        <p className="setting-row-subtitle">
                          Download and stage new releases in the background (applies on next launch without closing active shells)
                        </p>
                      </div>
                      <button
                        id="auto-update-switch"
                        type="button"
                        role="switch"
                        aria-checked={config.auto_update}
                        className={`pill-switch${config.auto_update ? " is-on" : ""}`}
                        onClick={() =>
                          onUpdateConfig({ auto_update: !config.auto_update })
                        }
                      >
                        <span className="pill-switch-thumb" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="setting-group">
                  <h3 className="setting-group-label">Application details</h3>
                  <div className="setting-card">
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <div className="setting-row-title">Reonucleus</div>
                        <p className="setting-row-subtitle">
                          Native Rust + Tauri 2 terminal with splits, floating
                          scratchpad, and AI
                        </p>
                      </div>
                      <span className="version-pill">v{__APP_VERSION__}</span>
                    </div>
                    {onOpenOnboarding && (
                      <div className="setting-row">
                        <div className="setting-row-copy">
                          <div className="setting-row-title">CLI Tool Setup</div>
                          <p className="setting-row-subtitle">
                            Check or install Starship, Zoxide, fzf, Ollama, and Claude CLI
                          </p>
                        </div>
                        <button
                          type="button"
                          className="onboarding-skip-btn"
                          onClick={onOpenOnboarding}
                        >
                          Run Tool Setup
                        </button>
                      </div>
                    )}
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <div className="setting-row-title">Terminal engine</div>
                        <p className="setting-row-subtitle">
                          portable-pty + @xterm/xterm 5.5 + FitAddon
                        </p>
                      </div>
                      <span className="muted-meta">xterm-256color</span>
                    </div>
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <div className="setting-row-title">Configuration file</div>
                        <p className="setting-row-subtitle">
                          Auto-saved whenever you adjust a preference
                        </p>
                      </div>
                      <code className="inline-code">
                        ~/.config/warp-term/config.json
                      </code>
                    </div>
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <div className="setting-row-title">
                          GNOME default terminal
                        </div>
                        <p className="setting-row-subtitle">
                          Bind system Ctrl+Alt+T shortcut from your shell
                        </p>
                      </div>
                      <code className="inline-code">reonucleus --set-default</code>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
