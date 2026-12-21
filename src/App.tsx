import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlertTriangle,
  AppWindow,
  ArrowDownLeft,
  ArrowDownRight,
  ArrowUpLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Columns2,
  Layers,
  Lock,
  Minus,
  Plus,
  Search,
  Settings,
  Sparkles,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { AiCommandBar } from "./components/AiCommandBar";
import { QuickOverlay } from "./components/QuickOverlay";
import { TerminalContextMenu } from "./components/TerminalContextMenu";
import {
  FLOATING_PIN_OPTIONS,
  clampFloatingSize,
  collectLeafIds,
  computeAccentContrast,
  createSession,
  createTab,
  formatBytesCompact,
  getDefaultFloatingSize,
  nextId,
  parseSavedSessions,
  removeLeaf,
  renderTuiBlockBar,
  sanitizeSessionLabel,
  splitLeaf,
} from "./treeUtils";

const SettingsModal = React.lazy(() =>
  import("./components/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  }))
);

const OnboardingModal = React.lazy(() =>
  import("./components/OnboardingModal").then((m) => ({
    default: m.OnboardingModal,
  }))
);
import {
  TerminalPane,
  clearTerminalSearch,
  clearTerminalViewport,
  copyTerminalText,
  focusRegisteredTerminal,
  setDisplayRefreshRate,
  getTerminalSelection,
  getTerminalSelectionForAi,
  getVisibleTerminalText,
  isTerminalBracketedPaste,
  isTerminalTui,
  pasteIntoTerminal,
  restartTerminalPane,
  sanitizeBracketedPaste,
  searchTerminal,
  selectAllTerminal,
  writeToRegisteredTerminal,
} from "./components/TerminalPane";
import { getShortcut, matchesShortcut } from "./shortcuts";
import {
  cancelToolInstall,
  checkAppUpdate,
  forceQuitApp,
  getAppUpdateState,
  getDisplayRefreshRate,
  getHomeDir,
  getToolInstallState,
  installAppUpdate,
  installTools,
  isTauriRuntime,
  listenPtyExit,
  listenPtyOutput,
  listDirs,
  listFiles,
  loadConfig,
  loadHistory,
  loadSessionsJson,
  loadZoxideDirs,
  onAppUpdateProgress,
  onToolInstallProgress,
  ptyGetCwds,
  ptyJumpDir,
  ptyKill,
  ptyWrite,
  relaunchApp,
  saveConfig,
  saveSessionsJson,
} from "./tauriBridge";
import { DEFAULT_CONFIG } from "./themes";
import type {
  ActiveModal,
  AiBackendId,
  AiMode,
  AppConfig,
  AppUpdateState,
  FloatingPinPosition,
  SettingsSection,
  SplitDirection,
  SplitNode,
  TerminalSession,
  TerminalTab,
  ToolInstallProgressPayload,
} from "./types";

export const App: React.FC = () => {
  const initialSession = useMemo(() => createSession("main"), []);
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">(
    "idle"
  );
  const [sessions, setSessions] = useState<TerminalSession[]>([initialSession]);
  const [homeDir, setHomeDir] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string>(
    initialSession.id
  );
  const [floatingFocused, setFloatingFocused] = useState(false);
  const [isFloatingResizing, setIsFloatingResizing] = useState(false);
  const floatingPaneRef = useRef<HTMLElement | null>(null);
  const [locked, setLocked] = useState(false);
  const [keyMode, setKeyMode] = useState<"normal" | "pane" | "tab">("normal");
  const [activeModal, setActiveModal] = useState<ActiveModal>("none");
  const [settingsInitialSection, setSettingsInitialSection] =
    useState<SettingsSection>("appearance");
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [toolInstallState, setToolInstallState] =
    useState<ToolInstallProgressPayload | null>(null);
  const [installBannerDismissed, setInstallBannerDismissed] = useState(false);
  const [appUpdateState, setAppUpdateState] =
    useState<AppUpdateState | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [aiBarOpen, setAiBarOpen] = useState(false);
  const [aiInitialPrompt, setAiInitialPrompt] = useState<string | undefined>(
    undefined
  );
  const [aiInitialMode, setAiInitialMode] = useState<AiMode | undefined>(
    undefined
  );
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    paneId: string;
    selection: string;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchNotFound, setSearchNotFound] = useState(false);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabDraft, setEditingTabDraft] = useState("");
  const [tabIndicator, setTabIndicator] = useState<{
    left: number;
    width: number;
    ready: boolean;
  }>({ left: 0, width: 0, ready: false });
  const [diskHistory, setDiskHistory] = useState<string[]>([]);
  const [zoxideDirs, setZoxideDirs] = useState<string[]>([]);
  const [allDirs, setAllDirs] = useState<string[]>([]);
  const [filesList, setFilesList] = useState<string[]>([]);
  const [sessionCommands, setSessionCommands] = useState<string[]>([]);

  const saveTimerRef = useRef<number | null>(null);
  const configSaveDebounceRef = useRef<number | null>(null);
  const autoUpdateTimerRef = useRef<number | null>(null);
  const sessionsHydratedRef = useRef(false);
  const sessionsSaveTimerRef = useRef<number | null>(null);
  const lastSavedSessionsJsonRef = useRef<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const tabsContainerRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameFinishedRef = useRef(false);
  const editingTabIdRef = useRef<string | null>(null);
  editingTabIdRef.current = editingTabId;
  const pendingFocusPaneRef = useRef<string | null>(null);
  const cwdDirtyRef = useRef(true);
  const closingRef = useRef(false);
  const activeModalRef = useRef<ActiveModal>("none");
  activeModalRef.current = activeModal;
  const activeSessionIdRef = useRef<string>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const homeDirRef = useRef<string | null>(null);
  homeDirRef.current = homeDir;
  const overlayCacheRef = useRef({
    dirsAt: 0,
    dirsCount: 0,
    filesAt: 0,
    filesCount: 0,
  });

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? sessions[0];
  const activeTab =
    activeSession.tabs.find((t) => t.id === activeSession.activeTabId) ??
    activeSession.tabs[0];

  const targetPaneId =
    activeSession.floatingPaneId &&
    activeSession.floatingVisible &&
    floatingFocused
      ? activeSession.floatingPaneId
      : activeTab.activePaneId;

  const focusActiveTerminal = useCallback(
    (explicitPaneId?: string) => {
      const id = explicitPaneId ?? targetPaneId;
      window.requestAnimationFrame(() => {
        if (editingTabIdRef.current !== null) return;
        focusRegisteredTerminal(id);
      });
    },
    [targetPaneId]
  );
  const focusActiveTerminalRef = useRef(focusActiveTerminal);
  focusActiveTerminalRef.current = focusActiveTerminal;

  useEffect(() => {
    const paneId = pendingFocusPaneRef.current;
    if (!paneId) return;
    pendingFocusPaneRef.current = null;
    focusActiveTerminalRef.current(paneId);
  }, [sessions]);

  const measureTabIndicator = useCallback(() => {
    const container = tabsContainerRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(".tab-pill.is-active");
    if (!activeEl) {
      setTabIndicator((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const nextLeft = activeEl.offsetLeft;
    const nextWidth = activeEl.offsetWidth;
    setTabIndicator((prev) =>
      prev.ready && prev.left === nextLeft && prev.width === nextWidth
        ? prev
        : { left: nextLeft, width: nextWidth, ready: true }
    );
  }, []);

  useLayoutEffect(() => {
    measureTabIndicator();
    const container = tabsContainerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const activeEl = container.querySelector<HTMLElement>(".tab-pill.is-active");
    const ro = new ResizeObserver(measureTabIndicator);
    ro.observe(container);
    if (activeEl) ro.observe(activeEl);
    return () => ro.disconnect();
  }, [
    measureTabIndicator,
    activeSession.id,
    activeTab.id,
    activeSession.tabs,
    editingTabId,
  ]);

  useEffect(() => {
    const container = tabsContainerRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(".tab-pill.is-active");
    activeEl?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    measureTabIndicator();
  }, [
    activeSession.id,
    activeTab.id,
    activeSession.tabs.length,
    measureTabIndicator,
  ]);

  useEffect(() => {
    if (!editingTabId) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [editingTabId]);

  const startTabRename = useCallback((tab: TerminalTab) => {
    renameFinishedRef.current = false;
    editingTabIdRef.current = tab.id;
    setEditingTabId(tab.id);
    setEditingTabDraft(tab.title);
  }, []);

  const commitTabRename = useCallback(
    (tabId: string, save: boolean) => {
      if (renameFinishedRef.current) return;
      renameFinishedRef.current = true;
      editingTabIdRef.current = null;
      const trimmed = sanitizeSessionLabel(editingTabDraft, 48);
      setEditingTabId(null);
      if (save && trimmed) {
        setSessions((prev) =>
          prev.map((sess) =>
            sess.id !== activeSession.id
              ? sess
              : {
                  ...sess,
                  tabs: sess.tabs.map((t) =>
                    t.id === tabId ? { ...t, title: trimmed } : t
                  ),
                }
          )
        );
      }
    },
    [activeSession.id, editingTabDraft]
  );

  const handleCloseSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchNotFound(false);
    clearTerminalSearch(targetPaneId);
    focusActiveTerminal();
  }, [targetPaneId, focusActiveTerminal]);

  const handleRunSearch = useCallback(
    (direction: "next" | "prev", queryOverride?: string) => {
      const q = queryOverride ?? searchQuery;
      if (!q) {
        clearTerminalSearch(targetPaneId);
        setSearchNotFound(false);
        return;
      }
      const found = searchTerminal(targetPaneId, q, direction, {
        caseSensitive: searchCaseSensitive,
        regex: searchRegex,
      });
      setSearchNotFound(!found);
    },
    [targetPaneId, searchQuery, searchCaseSensitive, searchRegex]
  );

  useEffect(() => {
    if (!searchOpen) return;
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    if (!searchQuery) {
      clearTerminalSearch(targetPaneId);
      setSearchNotFound(false);
      return;
    }
    const found = searchTerminal(targetPaneId, searchQuery, "next", {
      caseSensitive: searchCaseSensitive,
      regex: searchRegex,
    });
    setSearchNotFound(!found);
  }, [searchOpen, searchQuery, searchCaseSensitive, searchRegex, targetPaneId]);

  // Match application-layer redraw/coalesce cadence to the active monitor's native refresh rate.
  useEffect(() => {
    let disposed = false;
    let timer: number | null = null;
    const syncRefreshRate = () => {
      void getDisplayRefreshRate().then((hz) => {
        if (!disposed) setDisplayRefreshRate(hz);
      });
    };
    const scheduleSync = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        syncRefreshRate();
      }, 250);
    };
    syncRefreshRate();
    window.addEventListener("focus", scheduleSync);
    window.addEventListener("resize", scheduleSync);
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener("focus", scheduleSync);
      window.removeEventListener("resize", scheduleSync);
    };
  }, []);

  // Hydrate config and shell history on startup
  useEffect(() => {
    if (!isTauriRuntime()) {
      document.documentElement.dataset.browserPreview = "true";
    }
    void loadConfig().then((loaded) => {
      setConfig(loaded);
      if (!loaded.onboarding_completed) {
        setShowOnboarding(true);
      }
      document.documentElement.classList.add("app-ready");
      if (loaded.auto_update && isTauriRuntime()) {
        if (autoUpdateTimerRef.current) {
          window.clearTimeout(autoUpdateTimerRef.current);
        }
        autoUpdateTimerRef.current = window.setTimeout(() => {
          void checkAppUpdate()
            .then((res) => {
              setAppUpdateState(res);
              if (res.update_available && res.can_self_update) {
                void installAppUpdate().catch(() => {});
              }
            })
            .catch(() => {});
        }, 4000);
      }
    });
    let unlistenToolProgress: (() => void) | undefined;
    let unlistenUpdateProgress: (() => void) | undefined;
    let toolEffectDisposed = false;
    void getToolInstallState()
      .then((state) => {
        if (!toolEffectDisposed && (state.active || state.total > 0)) {
          setToolInstallState(state);
        }
      })
      .catch(() => {});
    void onToolInstallProgress((payload) => {
      if (toolEffectDisposed) return;
      setToolInstallState(payload);
      if (payload.active) {
        setInstallBannerDismissed(false);
      }
    }).then((unlisten) => {
      if (toolEffectDisposed) {
        unlisten();
      } else {
        unlistenToolProgress = unlisten;
      }
    });
    void getAppUpdateState()
      .then((state) => {
        if (!toolEffectDisposed) {
          setAppUpdateState(state);
        }
      })
      .catch(() => {});
    void onAppUpdateProgress((payload) => {
      if (toolEffectDisposed) return;
      setAppUpdateState(payload);
      if (
        payload.phase === "downloading" ||
        payload.phase === "ready_to_restart"
      ) {
        setUpdateBannerDismissed(false);
      }
    }).then((unlisten) => {
      if (toolEffectDisposed) {
        unlisten();
      } else {
        unlistenUpdateProgress = unlisten;
      }
    });
    void Promise.all([getHomeDir(), loadSessionsJson()])
      .then(([home, raw]) => {
        setHomeDir(home);
        if (!raw) return;
        lastSavedSessionsJsonRef.current = raw;
        const restored = parseSavedSessions(raw);
        if (!restored) return;
        const normPath = (p: string) => p.replace(/[\\/]+$/, "");
        const namedWorkspaces = restored.sessions.filter(
          (s) => s.name !== "main" && s.name !== "previous"
        );
        const autoCandidate = restored.sessions.find(
          (s) =>
            (s.name === "main" || s.name === "previous") &&
            (s.tabs.length > 1 ||
              collectLeafIds(s.tabs[0].root).length > 1 ||
              Object.values(s.paneCwds ?? {}).some(
                (cwd) => !home || normPath(cwd) !== normPath(home)
              ))
        );
        const previousAuto = autoCandidate
          ? { ...autoCandidate, name: "previous" }
          : null;
        setSessions((prev) => [
          prev[0],
          ...namedWorkspaces,
          ...(previousAuto ? [previousAuto] : []),
        ]);
      })
      .finally(() => {
        sessionsHydratedRef.current = true;
      });
    return () => {
      toolEffectDisposed = true;
      unlistenToolProgress?.();
      unlistenUpdateProgress?.();
      if (autoUpdateTimerRef.current) {
        window.clearTimeout(autoUpdateTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (
      !toolInstallState ||
      toolInstallState.active ||
      toolInstallState.total === 0 ||
      installBannerDismissed
    ) {
      return;
    }
    const allSucceeded = toolInstallState.results.every((r) => r.success);
    if (!allSucceeded) return;
    const timer = window.setTimeout(() => {
      setInstallBannerDismissed(true);
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [toolInstallState, installBannerDismissed]);

  // Debounce-save sessions whenever sessions or activeSessionId change
  useEffect(() => {
    if (!sessionsHydratedRef.current) return;
    if (sessionsSaveTimerRef.current !== null) {
      window.clearTimeout(sessionsSaveTimerRef.current);
    }
    sessionsSaveTimerRef.current = window.setTimeout(() => {
      sessionsSaveTimerRef.current = null;
      const serialized = JSON.stringify({ sessions, activeSessionId });
      if (serialized === lastSavedSessionsJsonRef.current) return;
      lastSavedSessionsJsonRef.current = serialized;
      void saveSessionsJson(serialized).catch(() => {
        if (lastSavedSessionsJsonRef.current === serialized) {
          lastSavedSessionsJsonRef.current = null;
        }
      });
    }, 1200);
    return () => {
      if (sessionsSaveTimerRef.current !== null) {
        window.clearTimeout(sessionsSaveTimerRef.current);
        sessionsSaveTimerRef.current = null;
      }
    };
  }, [sessions, activeSessionId]);

  const handleRenameSession = useCallback(
    (sessionId: string, newName: string) => {
      const trimmed = sanitizeSessionLabel(newName, 64);
      if (!trimmed) return;
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, name: trimmed } : s))
      );
    },
    []
  );

  // Sync CSS tokens to root element whenever config changes
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = config.preset;
    root.dataset.surface = config.surface_style;
    const effectiveOpacity =
      config.surface_style === "glass" ? config.opacity : 1;
    root.style.setProperty("--app-opacity", effectiveOpacity.toFixed(2));
    root.style.setProperty("--window-radius", `${config.window_radius}px`);
    root.style.setProperty(
      "--gradient-intensity",
      config.gradient_intensity.toFixed(2)
    );
    if (config.accent_override) {
      root.style.setProperty("--color-accent", config.accent_override);
      root.style.setProperty(
        "--color-accent-contrast",
        computeAccentContrast(config.accent_override)
      );
      root.style.setProperty(
        "--color-accent-soft",
        `${config.accent_override}29`
      );
    } else {
      root.style.removeProperty("--color-accent");
      root.style.removeProperty("--color-accent-contrast");
      root.style.removeProperty("--color-accent-soft");
    }
  }, [
    config.preset,
    config.surface_style,
    config.opacity,
    config.window_radius,
    config.gradient_intensity,
    config.accent_override,
  ]);

  const removePaneById = useCallback((paneId: string) => {
    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.floatingPaneId === paneId) {
          return {
            ...sess,
            floatingPaneId: null,
            floatingVisible: false,
            floatingPin: undefined,
            floatingSize: undefined,
          };
        }

        const prevActiveIdx = sess.tabs.findIndex(
          (t) => t.id === sess.activeTabId
        );
        let tabChanged = false;
        const nextTabs: TerminalTab[] = [];

        for (const tab of sess.tabs) {
          const leafIds = collectLeafIds(tab.root);
          const idx = leafIds.indexOf(paneId);
          if (idx === -1) {
            nextTabs.push(tab);
            continue;
          }
          tabChanged = true;
          const nextRoot = removeLeaf(tab.root, paneId);
          if (nextRoot) {
            const remaining = collectLeafIds(nextRoot);
            const nextActivePane =
              tab.activePaneId === paneId
                ? remaining[Math.max(0, idx - 1)] ?? remaining[0]
                : tab.activePaneId;
            nextTabs.push({
              ...tab,
              root: nextRoot,
              activePaneId: nextActivePane,
            });
          }
          // If tab had 1 pane, omit tab for now; if no tabs remain we create a fresh one below
        }

        if (!tabChanged) return sess;

        if (nextTabs.length === 0) {
          if (isTauriRuntime()) {
            void getCurrentWindow().close();
            return sess;
          }
          const freshTab = createTab(1);
          if (sess.id === activeSessionIdRef.current) {
            pendingFocusPaneRef.current = freshTab.activePaneId;
          }
          return {
            ...sess,
            tabs: [freshTab],
            activeTabId: freshTab.id,
          };
        }

        const activeStillExists = nextTabs.some(
          (t) => t.id === sess.activeTabId
        );
        if (!activeStillExists) {
          const nextActiveTab =
            nextTabs[
              Math.min(Math.max(0, prevActiveIdx - 1), nextTabs.length - 1)
            ];
          if (sess.id === activeSessionIdRef.current) {
            pendingFocusPaneRef.current = nextActiveTab.activePaneId;
          }
          return {
            ...sess,
            tabs: nextTabs,
            activeTabId: nextActiveTab.id,
          };
        }
        return {
          ...sess,
          tabs: nextTabs,
          activeTabId: sess.activeTabId,
        };
      })
    );
  }, []);

  // Global Tauri / preview PTY output & exit subscriptions
  useEffect(() => {
    let unlistenOut: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;
    let cancelled = false;

    void listenPtyOutput((payload) => {
      cwdDirtyRef.current = true;
      writeToRegisteredTerminal(payload.id, payload.data);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenOut = fn;
    });

    void listenPtyExit((payload) => {
      removePaneById(payload.id);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenExit = fn;
    });

    return () => {
      cancelled = true;
      unlistenOut?.();
      unlistenExit?.();
    };
  }, [removePaneById]);

  const recordSessionCommand = useCallback((cmd: string) => {
    const clean = cmd.trim();
    if (!clean) return;
    setSessionCommands((prev) =>
      [clean, ...prev.filter((item) => item !== clean)].slice(0, 200)
    );
  }, []);

  useEffect(() => {
    return () => {
      if (configSaveDebounceRef.current) {
        window.clearTimeout(configSaveDebounceRef.current);
      }
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const handleInstallAppUpdate = useCallback(() => {
    setUpdateBannerDismissed(false);
    setAppUpdateState((prev) => ({
      current_version: prev?.current_version ?? __APP_VERSION__,
      latest_version: prev?.latest_version ?? null,
      update_available: prev?.update_available ?? true,
      applied_version: prev?.applied_version ?? null,
      release_url: prev?.release_url ?? null,
      release_notes: prev?.release_notes ?? null,
      asset_name: prev?.asset_name ?? null,
      asset_size: prev?.asset_size ?? 0,
      phase: "downloading",
      bytes_done: 0,
      speed_bps: 0,
      percent: 0,
      can_self_update: prev?.can_self_update ?? true,
      message: "Preparing Reonucleus update…",
    }));
    void installAppUpdate()
      .then((returned) => {
        setAppUpdateState((prev) => {
          if (
            prev &&
            returned.phase === "downloading" &&
            returned.bytes_done === 0 &&
            (prev.phase === "verifying" ||
              prev.phase === "ready_to_restart" ||
              prev.phase === "error" ||
              (prev.phase === "downloading" && prev.bytes_done > 0))
          ) {
            return prev;
          }
          return returned;
        });
      })
      .catch((err) => {
        setAppUpdateState((prev) => ({
          current_version: prev?.current_version ?? __APP_VERSION__,
          latest_version: prev?.latest_version ?? null,
          update_available: prev?.update_available ?? false,
          applied_version: prev?.applied_version ?? null,
          release_url: prev?.release_url ?? null,
          release_notes: prev?.release_notes ?? null,
          asset_name: prev?.asset_name ?? null,
          asset_size: prev?.asset_size ?? 0,
          phase: "error",
          bytes_done: 0,
          speed_bps: 0,
          percent: null,
          can_self_update: prev?.can_self_update ?? false,
          message:
            err instanceof Error ? err.message : "Failed to start app update",
        }));
      });
  }, []);

  const handleCheckAppUpdate = useCallback(
    (autoInstallIfAvailable = false) => {
      void checkAppUpdate()
        .then((res) => {
          setAppUpdateState((prev) => {
            if (
              prev &&
              (prev.phase === "downloading" || prev.phase === "verifying") &&
              res.phase !== "downloading" &&
              res.phase !== "verifying"
            ) {
              return prev;
            }
            return res;
          });
          if (
            autoInstallIfAvailable &&
            res.update_available &&
            res.can_self_update
          ) {
            handleInstallAppUpdate();
          }
        })
        .catch((err) => {
          if (!autoInstallIfAvailable) {
            setAppUpdateState((prev) => ({
              current_version: prev?.current_version ?? __APP_VERSION__,
              latest_version: prev?.latest_version ?? null,
              update_available: false,
              applied_version: prev?.applied_version ?? null,
              release_url: prev?.release_url ?? null,
              release_notes: prev?.release_notes ?? null,
              asset_name: prev?.asset_name ?? null,
              asset_size: prev?.asset_size ?? 0,
              phase: "error",
              bytes_done: 0,
              speed_bps: 0,
              percent: null,
              can_self_update: prev?.can_self_update ?? false,
              message:
                err instanceof Error ? err.message : "Update check failed",
            }));
          }
        });
    },
    [handleInstallAppUpdate]
  );

  const handleRelaunchApp = useCallback(() => {
    void saveSessionsJson(
      JSON.stringify({ sessions, activeSessionId })
    ).finally(() => {
      void relaunchApp().catch((err) => {
        setAppUpdateState((prev) =>
          prev
            ? {
                ...prev,
                phase: "error",
                message:
                  err instanceof Error
                    ? err.message
                    : "Failed to relaunch Reonucleus",
              }
            : prev
        );
      });
    });
  }, [sessions, activeSessionId]);

  const handleUpdateConfig = useCallback(
    (patch: Partial<AppConfig>) => {
      setConfig((prev) => {
        const next = { ...prev, ...patch };
        if (patch.auto_update === true && !prev.auto_update && isTauriRuntime()) {
          window.setTimeout(() => handleCheckAppUpdate(true), 50);
        }
        if (configSaveDebounceRef.current) {
          window.clearTimeout(configSaveDebounceRef.current);
        }
        configSaveDebounceRef.current = window.setTimeout(() => {
          void saveConfig(next)
            .then(() => {
              setSaveStatus("saved");
              if (saveTimerRef.current) {
                window.clearTimeout(saveTimerRef.current);
              }
              saveTimerRef.current = window.setTimeout(() => {
                setSaveStatus("idle");
              }, 1800);
            })
            .catch(() => {
              setSaveStatus("error");
            });
        }, 180);
        return next;
      });
    },
    [handleCheckAppUpdate]
  );

  const handleStartBackgroundInstall = useCallback(
    (toolIds: string[]) => {
      if (toolIds.length === 0) return;
      setInstallBannerDismissed(false);
      if (toolIds.includes("ollama")) {
        const patch: Partial<AppConfig> = { ai_backend: "ollama" };
        if (
          config.ollama_model === "llama3.2" ||
          !config.ollama_model.trim()
        ) {
          patch.ollama_model = "qwen3:1.7b";
        }
        handleUpdateConfig(patch);
      }
      setToolInstallState({
        active: true,
        current_id: toolIds[0] ?? null,
        current_name: null,
        step: "Starting background tool setup…",
        completed: 0,
        total: toolIds.length,
        queue: [...toolIds],
        percent: null,
        bytes_done: 0,
        bytes_total: 0,
        speed_bps: 0,
        elapsed_ms: 0,
        logs: [
          `00:00.0  ▸ queued ${toolIds.length} package${toolIds.length === 1 ? "" : "s"} (${toolIds.join(", ")})`,
        ],
        results: [],
      });
      void installTools(toolIds)
        .then((returnedState) => {
          setToolInstallState((prev) =>
            !prev ||
            !returnedState.active ||
            (prev.active && prev.completed === 0 && prev.results.length === 0)
              ? returnedState
              : prev
          );
        })
        .catch((err) => {
          setToolInstallState({
            active: false,
            current_id: null,
            current_name: null,
            step: "",
            completed: toolIds.length,
            total: toolIds.length,
            results: toolIds.map((id) => ({
              id,
              name: id,
              success: false,
              message:
                err instanceof Error ? err.message : "Tool installation failed",
            })),
          });
        });
    },
    [config.ollama_model, handleUpdateConfig]
  );

  const handleCancelBackgroundInstall = useCallback(() => {
    void cancelToolInstall()
      .then((returnedState) => {
        setToolInstallState(returnedState);
      })
      .catch(() => {
        // Ignore transient IPC errors; the progress stream updates on completion.
      });
  }, []);

  // Actions
  const updatePaneCwd = useCallback(
    (paneId: string, cwd: string) => {
      const clean = cwd.trim();
      if (!paneId || !clean) return;
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSession.id) return sess;
          if (sess.paneCwds?.[paneId] === clean) return sess;
          return {
            ...sess,
            paneCwds: { ...(sess.paneCwds ?? {}), [paneId]: clean },
          };
        })
      );
    },
    [activeSession.id]
  );

  const handleCommandEntered = useCallback(
    (paneId: string, cmd: string) => {
      cwdDirtyRef.current = true;
      recordSessionCommand(cmd);
      const trimmed = cmd.trim();
      const match = trimmed.match(/^(?:cd|Set-Location)(?:\s+(?:--\s+)?(.+))?$/i);
      if (!match) return;
      let target = (match[1] ?? "").trim();
      if (
        (target.startsWith("'") && target.endsWith("'")) ||
        (target.startsWith('"') && target.endsWith('"'))
      ) {
        target = target.slice(1, -1);
      }
      const home = homeDirRef.current;
      if (!target || target === "~") {
        if (home) updatePaneCwd(paneId, home);
        return;
      }
      if (target.startsWith("~/") || target.startsWith("~\\")) {
        if (home) {
          const base = home.replace(/[\\/]+$/, "");
          updatePaneCwd(paneId, `${base}/${target.slice(2)}`);
        }
        return;
      }
      if (target.startsWith("/") || /^[A-Za-z]:[\\/]/.test(target)) {
        updatePaneCwd(paneId, target);
        return;
      }
      setSessions((prev) => {
        let changed = false;
        const next = prev.map((sess) => {
          const ownsPane =
            sess.floatingPaneId === paneId ||
            sess.tabs.some((t) => collectLeafIds(t.root).includes(paneId));
          if (!ownsPane) return sess;
          const baseDir = sess.paneCwds?.[paneId] ?? home;
          if (!baseDir) return sess;
          const sep = baseDir.includes("\\") ? "\\" : "/";
          const drivePrefix = /^[A-Za-z]:/.test(baseDir)
            ? baseDir.slice(0, 2)
            : "";
          const rest = drivePrefix ? baseDir.slice(2) : baseDir;
          const parts = rest.split(/[\\/]+/).filter(Boolean);
          for (const seg of target.split(/[\\/]+/)) {
            if (!seg || seg === ".") continue;
            if (seg === "..") parts.pop();
            else parts.push(seg);
          }
          const resolved = drivePrefix
            ? `${drivePrefix}${sep}${parts.join(sep)}`
            : `/${parts.join("/")}`;
          if (sess.paneCwds?.[paneId] === resolved) return sess;
          changed = true;
          return {
            ...sess,
            paneCwds: { ...(sess.paneCwds ?? {}), [paneId]: resolved },
          };
        });
        return changed ? next : prev;
      });
    },
    [recordSessionCommand, updatePaneCwd]
  );

  const handleFocusSplitPane = useCallback((paneId: string) => {
    setFloatingFocused(false);
    setSessions((prev) => {
      let anyChanged = false;
      const next = prev.map((s) => {
        let sessChanged = false;
        const nextTabs = s.tabs.map((t) => {
          if (
            t.activePaneId === paneId ||
            !collectLeafIds(t.root).includes(paneId)
          ) {
            return t;
          }
          sessChanged = true;
          return { ...t, activePaneId: paneId };
        });
        if (!sessChanged) return s;
        anyChanged = true;
        return { ...s, tabs: nextTabs };
      });
      return anyChanged ? next : prev;
    });
  }, []);

  const handleFocusFloatingPane = useCallback(() => {
    setFloatingFocused(true);
  }, []);

  // Poll live CWDs for all panes in the active session
  useEffect(() => {
    cwdDirtyRef.current = true;
    const paneIds = [
      ...activeSession.tabs.flatMap((t) => collectLeafIds(t.root)),
      ...(activeSession.floatingPaneId ? [activeSession.floatingPaneId] : []),
    ];
    if (paneIds.length === 0) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden" || !cwdDirtyRef.current) return;
      cwdDirtyRef.current = false;
      void ptyGetCwds(paneIds).then((cwds) => {
        const entries = Object.entries(cwds);
        if (entries.length === 0) return;
        setSessions((prev) => {
          let anyChanged = false;
          const next = prev.map((sess) => {
            if (sess.id !== activeSession.id) return sess;
            let changed = false;
            const nextCwds = { ...(sess.paneCwds ?? {}) };
            for (const [id, dir] of entries) {
              if (dir && nextCwds[id] !== dir) {
                nextCwds[id] = dir;
                changed = true;
              }
            }
            if (!changed) return sess;
            anyChanged = true;
            return { ...sess, paneCwds: nextCwds };
          });
          return anyChanged ? next : prev;
        });
      });
    }, 3000);

    return () => window.clearInterval(timer);
  }, [activeSession.id, activeSession.tabs, activeSession.floatingPaneId]);

  const handleNewTab = useCallback(() => {
    let createdPaneId = "";
    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== activeSession.id) return sess;
        const activeTab = sess.tabs.find((t) => t.id === sess.activeTabId);
        const inheritedCwd = activeTab ? sess.paneCwds?.[activeTab.activePaneId] : undefined;
        const newTab = createTab(sess.tabs.length + 1);
        createdPaneId = newTab.activePaneId;
        return {
          ...sess,
          tabs: [...sess.tabs, newTab],
          activeTabId: newTab.id,
          ...(inheritedCwd
            ? { paneCwds: { ...(sess.paneCwds ?? {}), [newTab.activePaneId]: inheritedCwd } }
            : {}),
        };
      })
    );
    setFloatingFocused(false);
    window.setTimeout(() => {
      if (createdPaneId) focusRegisteredTerminal(createdPaneId);
    }, 24);
  }, [activeSession.id]);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      setEditingTabId((cur) => {
        if (cur === tabId) {
          renameFinishedRef.current = true;
          return null;
        }
        return cur;
      });
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSession.id) return sess;
          if (sess.tabs.length <= 1) {
            const fresh = createTab(1);
            pendingFocusPaneRef.current = fresh.activePaneId;
            return {
              ...sess,
              tabs: [fresh],
              activeTabId: fresh.id,
            };
          }
          const idx = sess.tabs.findIndex((t) => t.id === tabId);
          const remaining = sess.tabs.filter((t) => t.id !== tabId);
          if (sess.activeTabId === tabId) {
            const nextActiveTab = remaining[Math.max(0, idx - 1)];
            pendingFocusPaneRef.current = nextActiveTab.activePaneId;
            return {
              ...sess,
              tabs: remaining,
              activeTabId: nextActiveTab.id,
            };
          }
          return {
            ...sess,
            tabs: remaining,
          };
        })
      );
    },
    [activeSession.id]
  );

  const handleSplit = useCallback(
    (vertical = false, explicitDirection?: SplitDirection) => {
      let createdPaneId = "";
      const direction: SplitDirection =
        explicitDirection ??
        (vertical
          ? "vertical"
          : window.innerWidth < 640
            ? "vertical"
            : "horizontal");

      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSession.id) return sess;
          let inheritedCwd: string | undefined;
          const nextTabs = sess.tabs.map((tab) => {
            if (tab.id !== sess.activeTabId) return tab;
            const newPaneId = nextId("pane");
            createdPaneId = newPaneId;
            inheritedCwd = sess.paneCwds?.[tab.activePaneId];
            return {
              ...tab,
              root: splitLeaf(tab.root, tab.activePaneId, newPaneId, direction),
              activePaneId: newPaneId,
            };
          });
          return {
            ...sess,
            tabs: nextTabs,
            ...(inheritedCwd && createdPaneId
              ? { paneCwds: { ...(sess.paneCwds ?? {}), [createdPaneId]: inheritedCwd } }
              : {}),
          };
        })
      );
      setFloatingFocused(false);
      window.setTimeout(() => {
        if (createdPaneId) focusRegisteredTerminal(createdPaneId);
      }, 24);
    },
    [activeSession.id]
  );

  const handleCloseActivePane = useCallback(() => {
    if (
      activeSession.floatingPaneId &&
      activeSession.floatingVisible &&
      floatingFocused
    ) {
      const floatId = activeSession.floatingPaneId;
      setFloatingFocused(false);
      void ptyKill(floatId);
      removePaneById(floatId);
      focusActiveTerminal(activeTab.activePaneId);
      return;
    }
    void ptyKill(activeTab.activePaneId);
    removePaneById(activeTab.activePaneId);
  }, [
    activeSession.floatingPaneId,
    activeSession.floatingVisible,
    floatingFocused,
    activeTab.activePaneId,
    removePaneById,
    focusActiveTerminal,
  ]);

  const handleCyclePaneFocus = useCallback(
    (delta: -1 | 1) => {
      const leafIds = collectLeafIds(activeTab.root);
      if (leafIds.length <= 1) return;
      const idx = leafIds.indexOf(activeTab.activePaneId);
      const nextIdx = (idx + delta + leafIds.length) % leafIds.length;
      const nextPaneId = leafIds[nextIdx];
      setFloatingFocused(false);
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== activeSession.id
            ? sess
            : {
                ...sess,
                tabs: sess.tabs.map((tab) =>
                  tab.id !== sess.activeTabId
                    ? tab
                    : { ...tab, activePaneId: nextPaneId }
                ),
              }
        )
      );
      focusActiveTerminal(nextPaneId);
    },
    [activeSession.id, activeTab, focusActiveTerminal]
  );

  const handleCycleTab = useCallback(
    (delta: -1 | 1) => {
      if (activeSession.tabs.length <= 1) return;
      const idx = activeSession.tabs.findIndex(
        (t) => t.id === activeSession.activeTabId
      );
      const nextIdx =
        (idx + delta + activeSession.tabs.length) % activeSession.tabs.length;
      const nextTab = activeSession.tabs[nextIdx];
      setFloatingFocused(false);
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== activeSession.id
            ? sess
            : { ...sess, activeTabId: nextTab.id }
        )
      );
      focusActiveTerminal(nextTab.activePaneId);
    },
    [activeSession, focusActiveTerminal]
  );

  const handleJumpToTab = useCallback(
    (index: number) => {
      const target = activeSession.tabs[index];
      if (!target) return;
      setFloatingFocused(false);
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== activeSession.id
            ? sess
            : { ...sess, activeTabId: target.id }
        )
      );
      focusActiveTerminal(target.activePaneId);
    },
    [activeSession, focusActiveTerminal]
  );

  const handleSetFloatingPin = useCallback(
    (sessionId: string, nextPin: FloatingPinPosition) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const prevPin = s.floatingPin ?? "center";
          const curSize = s.floatingSize ?? getDefaultFloatingSize(prevPin);
          let nextSize = s.floatingSize;
          if (prevPin === "center" && nextPin !== "center") {
            if (curSize.w === 76 && curSize.h === 72) {
              nextSize = { w: 46, h: 44 };
            }
          } else if (prevPin !== "center" && nextPin === "center") {
            if (curSize.w === 46 && curSize.h === 44) {
              nextSize = { w: 76, h: 72 };
            }
          }
          return {
            ...s,
            floatingPin: nextPin,
            ...(nextSize ? { floatingSize: nextSize } : {}),
          };
        })
      );
    },
    []
  );

  const handleResetFloatingSize = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        const pin = s.floatingPin ?? "center";
        return {
          ...s,
          floatingSize: getDefaultFloatingSize(pin),
        };
      })
    );
  }, []);

  const handleFloatingResizeStart = useCallback(
    (
      e: React.PointerEvent<HTMLDivElement>,
      sessionId: string,
      corner: "nw" | "ne" | "sw" | "se"
    ) => {
      e.preventDefault();
      e.stopPropagation();
      const stage = e.currentTarget.closest(".terminal-stage");
      if (!stage) return;
      const stageRect = stage.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;

      const sess = sessions.find((s) => s.id === sessionId);
      if (!sess) return;
      const pin = sess.floatingPin ?? "center";
      const startSize = sess.floatingSize ?? getDefaultFloatingSize(pin);
      const startX = e.clientX;
      const startY = e.clientY;
      const scale = pin === "center" ? 2 : 1;
      const dirX = corner === "ne" || corner === "se" ? 1 : -1;
      const dirY = corner === "sw" || corner === "se" ? 1 : -1;

      setIsFloatingResizing(true);

      const onMove = (ev: PointerEvent) => {
        const dxPct =
          ((ev.clientX - startX) / stageRect.width) * 100 * scale * dirX;
        const dyPct =
          ((ev.clientY - startY) / stageRect.height) * 100 * scale * dirY;
        const nextSize = clampFloatingSize({
          w: startSize.w + dxPct,
          h: startSize.h + dyPct,
        });
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId ? { ...s, floatingSize: nextSize } : s
          )
        );
      };

      const onUp = () => {
        setIsFloatingResizing(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [sessions]
  );

  const handleFloatingHeaderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>, sessionId: string) => {
      if ((e.target as HTMLElement).closest("button")) return;
      const stage = e.currentTarget.closest(".terminal-stage");
      if (!stage) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;

      const onUp = (ev: PointerEvent) => {
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 10) return;
        const rect = stage.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const rx = (ev.clientX - rect.left) / rect.width;
        const ry = (ev.clientY - rect.top) / rect.height;
        let nextPin: FloatingPinPosition;
        if (rx >= 0.33 && rx <= 0.67 && ry >= 0.33 && ry <= 0.67) {
          nextPin = "center";
        } else if (ry < 0.5) {
          nextPin = rx < 0.5 ? "top-left" : "top-right";
        } else {
          nextPin = rx < 0.5 ? "bottom-left" : "bottom-right";
        }
        handleSetFloatingPin(sessionId, nextPin);
      };

      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [handleSetFloatingPin]
  );

  useEffect(() => {
    const el = floatingPaneRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.deltaY < 0 ? 4 : -4;
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== activeSessionId) return s;
          const pin = s.floatingPin ?? "center";
          const cur = s.floatingSize ?? getDefaultFloatingSize(pin);
          const next = clampFloatingSize({
            w: cur.w + step,
            h: e.shiftKey ? cur.h : cur.h + step,
          });
          return { ...s, floatingSize: next };
        })
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      el.removeEventListener("wheel", onWheel, { capture: true });
    };
  }, [
    activeSessionId,
    activeSession.floatingPaneId,
    activeSession.floatingVisible,
  ]);

  const handleToggleFloating = useCallback(() => {
    let targetFocusId = "";
    let willShow = false;

    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== activeSession.id) return sess;
        if (!sess.floatingPaneId) {
          const floatId = nextId("float");
          targetFocusId = floatId;
          willShow = true;
          return {
            ...sess,
            floatingPaneId: floatId,
            floatingVisible: true,
            floatingPin: undefined,
            floatingSize: undefined,
          };
        }
        willShow = !sess.floatingVisible;
        targetFocusId = willShow ? sess.floatingPaneId : activeTab.activePaneId;
        return {
          ...sess,
          floatingVisible: willShow,
        };
      })
    );

    setFloatingFocused(willShow);
    window.setTimeout(() => {
      if (targetFocusId) focusRegisteredTerminal(targetFocusId);
    }, 24);
  }, [activeSession.id, activeTab.activePaneId]);

  const handleCloseFloating = useCallback(() => {
    if (!activeSession.floatingPaneId) return;
    const floatId = activeSession.floatingPaneId;
    setFloatingFocused(false);
    removePaneById(floatId);
    focusActiveTerminal(activeTab.activePaneId);
  }, [
    activeSession.floatingPaneId,
    activeTab.activePaneId,
    removePaneById,
    focusActiveTerminal,
  ]);

  const handleOpenHistory = useCallback(() => {
    setAiBarOpen(false);
    const opening = activeModalRef.current !== "history";
    const next: ActiveModal = opening ? "history" : "none";
    activeModalRef.current = next;
    setActiveModal(next);
    if (opening) {
      void loadHistory().then((items) => setDiskHistory(items));
    }
  }, []);

  const handleOpenZoxide = useCallback(() => {
    setAiBarOpen(false);
    const opening = activeModalRef.current !== "zoxide";
    const next: ActiveModal = opening ? "zoxide" : "none";
    activeModalRef.current = next;
    setActiveModal(next);
    if (opening) {
      void loadZoxideDirs().then((dirs) => setZoxideDirs(dirs));
    }
  }, []);

  const handleOpenDirs = useCallback(() => {
    setAiBarOpen(false);
    const opening = activeModalRef.current !== "dirs";
    const next: ActiveModal = opening ? "dirs" : "none";
    activeModalRef.current = next;
    setActiveModal(next);
    if (opening) {
      const cache = overlayCacheRef.current;
      if (cache.dirsCount === 0 || Date.now() - cache.dirsAt > 10_000) {
        void listDirs().then((dirs) => {
          overlayCacheRef.current.dirsAt = Date.now();
          overlayCacheRef.current.dirsCount = dirs.length;
          setAllDirs(dirs);
        });
      }
    }
  }, []);

  const handleOpenFiles = useCallback(() => {
    setAiBarOpen(false);
    const opening = activeModalRef.current !== "files";
    const next: ActiveModal = opening ? "files" : "none";
    activeModalRef.current = next;
    setActiveModal(next);
    if (opening) {
      const cache = overlayCacheRef.current;
      if (cache.filesCount === 0 || Date.now() - cache.filesAt > 10_000) {
        void listFiles().then((files) => {
          overlayCacheRef.current.filesAt = Date.now();
          overlayCacheRef.current.filesCount = files.length;
          setFilesList(files);
        });
      }
    }
  }, []);

  const handleOpenContextMenu = useCallback(
    (x: number, y: number, paneId: string) => {
      const selection = getTerminalSelection(paneId);
      setContextMenu({ x, y, paneId, selection });
    },
    []
  );

  const handleToggleAiBar = useCallback(() => {
    setActiveModal("none");
    setContextMenu(null);
    if (aiBarOpen) {
      setAiBarOpen(false);
      setAiInitialPrompt(undefined);
      setAiInitialMode(undefined);
      focusActiveTerminal();
      return;
    }
    const sel = getTerminalSelectionForAi(targetPaneId);
    if (sel) {
      setAiInitialPrompt(sel);
      setAiInitialMode("enhance");
    } else {
      setAiInitialPrompt(undefined);
      setAiInitialMode(undefined);
    }
    setAiBarOpen(true);
  }, [aiBarOpen, targetPaneId, focusActiveTerminal]);

  const handleSendToActivePane = useCallback(
    (text: string, execute: boolean) => {
      const sanitized = sanitizeBracketedPaste(text).replace(/[\r\n]+$/, "");
      const bracketed = isTerminalBracketedPaste(targetPaneId);
      if (!execute) {
        const safeInsert = sanitized.replace(/\r/g, "");
        const payload = bracketed
          ? `\x1b[200~${safeInsert}\x1b[201~`
          : safeInsert;
        void ptyWrite(targetPaneId, payload);
      } else {
        const body =
          bracketed && sanitized.includes("\n")
            ? `\x1b[200~${sanitized}\x1b[201~`
            : sanitized;
        void ptyWrite(targetPaneId, `${body}\r`);
        cwdDirtyRef.current = true;
        recordSessionCommand(sanitized.replace(/^\x15/, ""));
      }
      setActiveModal("none");
      setAiBarOpen(false);
      setAiInitialPrompt(undefined);
      setAiInitialMode(undefined);
      focusActiveTerminal(targetPaneId);
    },
    [targetPaneId, recordSessionCommand, focusActiveTerminal]
  );

  const handleAiChangeBackend = useCallback(
    (nextBackend: AiBackendId) => {
      handleUpdateConfig({ ai_backend: nextBackend });
    },
    [handleUpdateConfig]
  );

  const handleAiInsert = useCallback(
    (text: string) => {
      handleSendToActivePane(text, false);
    },
    [handleSendToActivePane]
  );

  const handleAiRun = useCallback(
    (text: string) => {
      handleSendToActivePane(text, true);
    },
    [handleSendToActivePane]
  );

  const handleAiClose = useCallback(() => {
    setAiBarOpen(false);
    setAiInitialPrompt(undefined);
    setAiInitialMode(undefined);
    focusActiveTerminal();
  }, [focusActiveTerminal]);

  // Capture-phase keyboard shortcut router
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.ctrlKey &&
        e.altKey &&
        e.shiftKey &&
        !e.metaKey &&
        (e.code === "KeyQ" || e.key.toLowerCase() === "q")
      ) {
        e.preventDefault();
        e.stopPropagation();
        void forceQuitApp();
        return;
      }

      // Allow SettingsModal shortcut recorder to capture raw key events
      if (document.documentElement.dataset.recordingShortcut === "true") {
        return;
      }

      // Let inline tab rename input handle typing without global shortcuts hijacking it
      if (
        e.target instanceof HTMLElement &&
        e.target.classList.contains("tab-pill-rename-input")
      ) {
        return;
      }

      // Lock Mode toggle (default Ctrl+G)
      if (matchesShortcut(e, getShortcut(config, "lock_mode"))) {
        e.preventDefault();
        e.stopPropagation();
        setLocked((prev) => {
          const next = !prev;
          if (next) {
            setActiveModal("none");
            setAiBarOpen(false);
            setSearchOpen(false);
            setContextMenu(null);
          }
          return next;
        });
        focusActiveTerminal();
        return;
      }

      if (locked) {
        return;
      }

      // Active chord mode (Pane / Tab)
      if (keyMode !== "normal") {
        if (
          e.key === "Control" ||
          e.key === "Alt" ||
          e.key === "Shift" ||
          e.key === "Meta"
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();

        if (e.key === "Escape") {
          setKeyMode("normal");
          return;
        }

        const k = e.key.toLowerCase();
        if (keyMode === "pane") {
          if (k === "n" || k === "r") handleSplit(false, "horizontal");
          else if (k === "d") handleSplit(true, "vertical");
          else if (k === "x") handleCloseActivePane();
          else if (k === "w" || k === "f") handleToggleFloating();
          else if (k === "h" || e.key === "ArrowLeft") handleCyclePaneFocus(-1);
          else if (k === "l" || e.key === "ArrowRight") handleCyclePaneFocus(1);
        } else if (keyMode === "tab") {
          if (k === "n") handleNewTab();
          else if (k === "x") handleCloseTab(activeTab.id);
          else if (k === "h" || e.key === "ArrowLeft") handleCycleTab(-1);
          else if (k === "l" || e.key === "ArrowRight") handleCycleTab(1);
          else if (e.key >= "1" && e.key <= "9") {
            handleJumpToTab(Number(e.key) - 1);
          }
        }
        setKeyMode("normal");
        return;
      }

      // In-terminal output search (default Ctrl+Shift+F)
      if (matchesShortcut(e, getShortcut(config, "search_terminal"))) {
        e.preventDefault();
        e.stopPropagation();
        setActiveModal("none");
        setAiBarOpen(false);
        setSearchOpen(true);
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
        return;
      }

      // Ctrl+P: enter Pane chord mode; Ctrl+Shift+T: enter Tab chord mode
      if (
        activeModal === "none" &&
        !aiBarOpen &&
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        if (!e.shiftKey && (e.code === "KeyP" || e.key.toLowerCase() === "p")) {
          e.preventDefault();
          e.stopPropagation();
          setKeyMode("pane");
          return;
        }
        if (e.shiftKey && (e.code === "KeyT" || e.key.toLowerCase() === "t")) {
          e.preventDefault();
          e.stopPropagation();
          setKeyMode("tab");
          return;
        }
      }

      // Quick file picker (default Ctrl+T)
      if (
        activeModal === "none" &&
        !aiBarOpen &&
        matchesShortcut(e, getShortcut(config, "files"))
      ) {
        e.preventDefault();
        e.stopPropagation();
        handleOpenFiles();
        return;
      }

      // History overlay (default Ctrl+R)
      if (matchesShortcut(e, getShortcut(config, "history"))) {
        e.preventDefault();
        e.stopPropagation();
        handleOpenHistory();
        return;
      }

      // Sessions overlay (default Ctrl+Shift+O)
      if (matchesShortcut(e, getShortcut(config, "sessions"))) {
        e.preventDefault();
        e.stopPropagation();
        setAiBarOpen(false);
        setActiveModal((prev) => (prev === "sessions" ? "none" : "sessions"));
        return;
      }

      // Settings (default Alt+,)
      if (matchesShortcut(e, getShortcut(config, "settings"))) {
        e.preventDefault();
        e.stopPropagation();
        setAiBarOpen(false);
        setSettingsInitialSection("appearance");
        setActiveModal((prev) => (prev === "settings" ? "none" : "settings"));
        return;
      }

      // New tab (default Alt+T)
      if (matchesShortcut(e, getShortcut(config, "new_tab"))) {
        e.preventDefault();
        e.stopPropagation();
        setActiveModal("none");
        handleNewTab();
        return;
      }

      // Split pane (default Alt+N; also supports Shift+Alt+N to flip axis when default)
      const splitCombo = getShortcut(config, "split_pane");
      if (
        matchesShortcut(e, splitCombo) ||
        (splitCombo === "Alt+N" && matchesShortcut(e, "Alt+Shift+N"))
      ) {
        e.preventDefault();
        e.stopPropagation();
        setActiveModal("none");
        handleSplit(e.shiftKey);
        return;
      }

      // Close active pane (default Alt+W)
      if (matchesShortcut(e, getShortcut(config, "close_pane"))) {
        e.preventDefault();
        e.stopPropagation();
        handleCloseActivePane();
        return;
      }

      // Focus previous pane (default Alt+H)
      if (matchesShortcut(e, getShortcut(config, "focus_prev_pane"))) {
        e.preventDefault();
        e.stopPropagation();
        handleCyclePaneFocus(-1);
        return;
      }

      // Focus next pane (default Alt+L)
      if (matchesShortcut(e, getShortcut(config, "focus_next_pane"))) {
        e.preventDefault();
        e.stopPropagation();
        handleCyclePaneFocus(1);
        return;
      }

      // Floating scratchpad (default Alt+F)
      if (matchesShortcut(e, getShortcut(config, "toggle_floating"))) {
        e.preventDefault();
        e.stopPropagation();
        setActiveModal("none");
        handleToggleFloating();
        return;
      }

      // Zoxide jump (default Alt+Z)
      if (matchesShortcut(e, getShortcut(config, "zoxide"))) {
        e.preventDefault();
        e.stopPropagation();
        handleOpenZoxide();
        return;
      }

      // Quick directory picker (default Alt+C)
      if (matchesShortcut(e, getShortcut(config, "dirs"))) {
        e.preventDefault();
        e.stopPropagation();
        handleOpenDirs();
        return;
      }

      // AI Command Bar (default Alt+A)
      if (matchesShortcut(e, getShortcut(config, "ai_bar"))) {
        e.preventDefault();
        e.stopPropagation();
        handleToggleAiBar();
        return;
      }

      if (e.key === "F1" && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        setAiBarOpen(false);
        setSettingsInitialSection("shortcuts");
        setActiveModal("settings");
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === "?" || (e.code === "Slash" && e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          setAiBarOpen(false);
          setSettingsInitialSection("shortcuts");
          setActiveModal("settings");
          return;
        }

        if (activeModal === "none" && !aiBarOpen && e.key === "ArrowLeft") {
          e.preventDefault();
          e.stopPropagation();
          handleCycleTab(-1);
          return;
        }

        if (activeModal === "none" && !aiBarOpen && e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          handleCycleTab(1);
          return;
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [
    config,
    locked,
    keyMode,
    activeModal,
    aiBarOpen,
    activeTab.id,
    focusActiveTerminal,
    handleOpenHistory,
    handleOpenZoxide,
    handleOpenDirs,
    handleOpenFiles,
    handleNewTab,
    handleCloseTab,
    handleSplit,
    handleCloseActivePane,
    handleCyclePaneFocus,
    handleCycleTab,
    handleJumpToTab,
    handleToggleFloating,
    handleToggleAiBar,
  ]);

  const hasMinimizedFloating =
    Boolean(activeSession.floatingPaneId) && !activeSession.floatingVisible;

  const handleWindowMinimize = useCallback(() => {
    if (isTauriRuntime()) {
      void getCurrentWindow().minimize();
    }
  }, []);

  const handleWindowToggleMaximize = useCallback(() => {
    if (isTauriRuntime()) {
      void getCurrentWindow().toggleMaximize();
    }
  }, []);

  const handleWindowClose = useCallback((force?: boolean) => {
    if (force || closingRef.current) {
      void forceQuitApp();
      return;
    }
    closingRef.current = true;
    if (isTauriRuntime()) {
      void getCurrentWindow().close();
    } else {
      window.close();
    }
    window.setTimeout(() => {
      void forceQuitApp();
    }, 500);
  }, []);

  return (
    <div className="app-shell">
      {config.ambient_gradient && (
        <div className="ambient-backdrop" aria-hidden="true" />
      )}
      <header
        className="topbar"
        data-tauri-drag-region
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget) {
            handleWindowToggleMaximize();
          }
        }}
      >
        <div className="topbar-left">
          <button
            type="button"
            className={`topbar-session-pill${
              activeModal === "sessions" ? " is-active" : ""
            }`}
            title={`Sessions (${getShortcut(config, "sessions")})`}
            aria-label={`Session ${activeSession.name}, open sessions (${getShortcut(config, "sessions")})`}
            aria-expanded={activeModal === "sessions"}
            onClick={() => {
              setAiBarOpen(false);
              setActiveModal((prev) =>
                prev === "sessions" ? "none" : "sessions"
              );
            }}
          >
            <span className="topbar-session-dot" aria-hidden="true" />
            <Layers size={13} className="topbar-session-icon" aria-hidden="true" />
            <span className="topbar-session-name">{activeSession.name}</span>
            <ChevronDown size={12} className="topbar-session-chevron" aria-hidden="true" />
          </button>

          <span className="topbar-divider" aria-hidden="true" />

          <div
            ref={tabsContainerRef}
            className="topbar-tabs"
            role="tablist"
            aria-label="Terminal tabs"
          >
            {activeSession.tabs.map((tab) => {
              const isTabActive = tab.id === activeTab.id;
              const showCloseAlways = activeSession.tabs.length > 1;
              const isEditing = editingTabId === tab.id;
              const splitCount = collectLeafIds(tab.root).length;
              return (
                <div
                  key={tab.id}
                  className={`tab-pill${isTabActive ? " is-active" : ""}${
                    showCloseAlways ? " has-multi" : ""
                  }`}
                >
                  <div className="tab-pill-body">
                    {isEditing ? (
                      <div className="tab-pill-trigger is-editing">
                        <span className="tab-pill-glyph" aria-hidden="true">
                          <Terminal
                            size={11}
                            className="tab-pill-icon"
                            aria-hidden="true"
                          />
                        </span>
                        <input
                          ref={renameInputRef}
                          type="text"
                          className="tab-pill-rename-input"
                          value={editingTabDraft}
                          maxLength={48}
                          aria-label="Rename tab"
                          autoComplete="off"
                          spellCheck={false}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingTabDraft(e.target.value)}
                          onBlur={() => commitTabRename(tab.id, true)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitTabRename(tab.id, true);
                              focusActiveTerminal();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              commitTabRename(tab.id, false);
                              focusActiveTerminal();
                            }
                          }}
                        />
                        {splitCount > 1 && (
                          <span
                            className="tab-split-count"
                            aria-label={`${splitCount} split panes`}
                          >
                            {splitCount}
                          </span>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isTabActive}
                        className="tab-pill-trigger"
                        title={`${tab.title} · Double-click to rename`}
                        onClick={(e) => {
                          if (e.detail >= 2) return;
                          if (
                            activeModal !== "none" &&
                            activeModal !== "settings"
                          ) {
                            setActiveModal("none");
                          }
                          setFloatingFocused(false);
                          setSessions((prev) =>
                            prev.map((sess) =>
                              sess.id !== activeSession.id
                                ? sess
                                : { ...sess, activeTabId: tab.id }
                            )
                          );
                          focusActiveTerminal(tab.activePaneId);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startTabRename(tab);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "F2") {
                            e.preventDefault();
                            e.stopPropagation();
                            startTabRename(tab);
                          }
                        }}
                      >
                        <span className="tab-pill-glyph" aria-hidden="true">
                          <Terminal
                            size={11}
                            className="tab-pill-icon"
                            aria-hidden="true"
                          />
                        </span>
                        <span className="tab-pill-label">{tab.title}</span>
                        {splitCount > 1 && (
                          <span
                            className="tab-split-count"
                            aria-label={`${splitCount} split panes`}
                          >
                            {splitCount}
                          </span>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="tab-pill-close"
                      aria-label={`Close ${tab.title}`}
                      title="Close tab"
                      onClick={() => handleCloseTab(tab.id)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
            <span
              className="topbar-tab-indicator"
              aria-hidden="true"
              style={{
                transform: `translate3d(${tabIndicator.left}px, 0, 0)`,
                width: `${tabIndicator.width}px`,
                opacity: tabIndicator.ready ? 1 : 0,
              }}
            />
          </div>

          <button
            type="button"
            className="topbar-add-btn"
            aria-label="New tab (Alt+T)"
            title="New tab (Alt+T)"
            onClick={handleNewTab}
          >
            <Plus size={14} aria-hidden="true" />
          </button>

          <div
            className="topbar-drag-spacer"
            data-tauri-drag-region
            onDoubleClick={handleWindowToggleMaximize}
          />
        </div>

        <div className="topbar-right">
          {locked && (
            <button
              type="button"
              className="locked-pill"
              title="Lock Mode active — press Ctrl+G or click to unlock"
              aria-label="Locked mode active, unlock shortcuts (Ctrl+G)"
              onClick={() => {
                setLocked(false);
                focusActiveTerminal();
              }}
            >
              <Lock size={12} aria-hidden="true" />
              <span>Locked</span>
            </button>
          )}

          <div
            className="topbar-actions-group"
            role="toolbar"
            aria-label="Terminal actions"
          >
            <button
              type="button"
              className="topbar-util-btn"
              title="Split pane (Alt+N · Shift+Click to flip axis)"
              aria-label="Split pane (Alt+N)"
              onClick={(e) => handleSplit(e.shiftKey)}
            >
              <Columns2 size={14} aria-hidden="true" />
              <span className="topbar-util-label">Split</span>
            </button>

            <button
              type="button"
              className={`topbar-util-btn${
                activeSession.floatingVisible ? " is-active" : ""
              }`}
              title="Floating pane (Alt+F)"
              aria-label="Floating pane (Alt+F)"
              aria-pressed={activeSession.floatingVisible}
              onClick={handleToggleFloating}
            >
              <AppWindow size={14} aria-hidden="true" />
              <span className="topbar-util-label">Float</span>
              {hasMinimizedFloating && (
                <span className="running-dot" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              className={`topbar-util-btn is-ai${aiBarOpen ? " is-active" : ""}`}
              title="AI Command Bar (Alt+A)"
              aria-label="AI Command Bar (Alt+A)"
              aria-pressed={aiBarOpen}
              onClick={handleToggleAiBar}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span className="topbar-util-label">AI</span>
            </button>

            <button
              type="button"
              className={`topbar-util-btn${
                activeModal === "settings" ? " is-active" : ""
              }`}
              title="Settings (Alt+,)"
              aria-label="Settings (Alt+,)"
              onClick={() => {
                setAiBarOpen(false);
                setSettingsInitialSection("appearance");
                setActiveModal((prev) =>
                  prev === "settings" ? "none" : "settings"
                );
              }}
            >
              <Settings size={14} aria-hidden="true" />
              <span className="topbar-util-label">Settings</span>
            </button>
          </div>

          <span className="topbar-divider" aria-hidden="true" />

          <div className="window-controls" aria-label="Window controls">
            <button
              type="button"
              className="win-ctrl-btn"
              title="Minimize"
              aria-label="Minimize window"
              onClick={handleWindowMinimize}
            >
              <Minus size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="win-ctrl-btn"
              title="Maximize"
              aria-label="Toggle maximize window"
              onClick={handleWindowToggleMaximize}
            >
              <Square size={11} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="win-ctrl-btn win-ctrl-close"
              title="Close window (Shift+Click or Ctrl+Alt+Shift+Q to Force Quit)"
              aria-label="Close window"
              onClick={(e) => handleWindowClose(e.shiftKey)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <main className="terminal-stage" aria-label="Terminal workspace">
        {sessions.map((sess) => {
          const isSessionActive = sess.id === activeSession.id;
          return (
            <div
              key={sess.id}
              className="session-layer"
              style={{ display: isSessionActive ? "flex" : "none" }}
            >
              {sess.tabs.map((tab) => {
                const isTabActive =
                  isSessionActive && tab.id === sess.activeTabId;
                const leafCount = collectLeafIds(tab.root).length;
                const isSplit = leafCount > 1;

                const renderSplitNode = (node: SplitNode): React.ReactNode => {
                  if (node.type === "leaf") {
                    const isPaneActive =
                      isTabActive &&
                      node.paneId === tab.activePaneId &&
                      !(sess.floatingVisible && floatingFocused);
                    return (
                      <TerminalPane
                        key={node.paneId}
                        paneId={node.paneId}
                        config={config}
                        isActive={isPaneActive}
                        isVisible={isTabActive}
                        isSplit={isSplit}
                        onFocus={handleFocusSplitPane}
                        onCommandEntered={handleCommandEntered}
                        onOpenContextMenu={handleOpenContextMenu}
                        initialCwd={sess.paneCwds?.[node.paneId] ?? null}
                      />
                    );
                  }

                  return (
                    <div
                      key={node.id}
                      className={`split-branch ${
                        node.direction === "horizontal"
                          ? "is-horizontal"
                          : "is-vertical"
                      }`}
                    >
                      {renderSplitNode(node.first)}
                      <div className="split-divider" aria-hidden="true" />
                      {renderSplitNode(node.second)}
                    </div>
                  );
                };

                return (
                  <div
                    key={tab.id}
                    className={`tab-pane-grid${isSplit ? " is-split-grid" : ""}`}
                    style={{ display: isTabActive ? "flex" : "none" }}
                  >
                    {renderSplitNode(tab.root)}
                  </div>
                );
              })}

              {sess.floatingPaneId &&
                (() => {
                  const fPin = sess.floatingPin ?? "center";
                  const fSize =
                    sess.floatingSize ?? getDefaultFloatingSize(fPin);
                  return (
                    <section
                      ref={isSessionActive ? floatingPaneRef : undefined}
                      data-pin={fPin}
                      style={{ width: `${fSize.w}%`, height: `${fSize.h}%` }}
                      className={`floating-pane-window${
                        isSessionActive && sess.floatingVisible ? " is-open" : ""
                      }${isFloatingResizing ? " is-resizing" : ""}`}
                      aria-label="Floating scratchpad terminal"
                      aria-hidden={!(isSessionActive && sess.floatingVisible)}
                      onMouseDown={() => {
                        if (!floatingFocused) setFloatingFocused(true);
                      }}
                    >
                      <header
                        className="floating-pane-header"
                        onPointerDown={(e) =>
                          handleFloatingHeaderPointerDown(e, sess.id)
                        }
                      >
                        <div className="floating-pane-title">
                          <AppWindow size={15} aria-hidden="true" />
                          <span>Floating Scratchpad</span>
                          <span className="floating-pane-hint">Alt+F</span>
                        </div>
                        <div className="floating-pane-actions">
                          <button
                            type="button"
                            className="floating-size-pill"
                            title="Ctrl+Scroll or drag corners to resize (click to reset)"
                            onClick={() => handleResetFloatingSize(sess.id)}
                          >
                            {Math.round(fSize.w)}×{Math.round(fSize.h)}%
                          </button>
                          <div
                            className="floating-pin-group"
                            role="group"
                            aria-label="Pin floating pane position"
                          >
                            {FLOATING_PIN_OPTIONS.map((opt) => {
                              const Icon =
                                opt.id === "top-left"
                                  ? ArrowUpLeft
                                  : opt.id === "top-right"
                                  ? ArrowUpRight
                                  : opt.id === "center"
                                  ? CircleDot
                                  : opt.id === "bottom-left"
                                  ? ArrowDownLeft
                                  : ArrowDownRight;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  className={`floating-pin-btn${
                                    fPin === opt.id ? " is-active" : ""
                                  }`}
                                  title={opt.label}
                                  aria-label={opt.label}
                                  aria-pressed={fPin === opt.id}
                                  onClick={() =>
                                    handleSetFloatingPin(sess.id, opt.id)
                                  }
                                >
                                  <Icon size={15} aria-hidden="true" />
                                </button>
                              );
                            })}
                          </div>
                          <button
                            type="button"
                            className="floating-win-btn"
                            aria-label="Minimize floating pane"
                            title="Minimize (Alt+F)"
                            onClick={handleToggleFloating}
                          >
                            <Minus size={15} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="floating-win-btn is-close"
                            aria-label="Close floating pane"
                            title="Close pane (Alt+W)"
                            onClick={handleCloseFloating}
                          >
                            <X size={15} aria-hidden="true" />
                          </button>
                        </div>
                      </header>
                      <div className="floating-pane-body">
                        <TerminalPane
                          paneId={sess.floatingPaneId}
                          config={config}
                          isActive={
                            isSessionActive &&
                            sess.floatingVisible &&
                            floatingFocused
                          }
                          isVisible={isSessionActive && sess.floatingVisible}
                          isSplit={false}
                          onFocus={handleFocusFloatingPane}
                          onCommandEntered={handleCommandEntered}
                          onOpenContextMenu={handleOpenContextMenu}
                          initialCwd={
                            sess.paneCwds?.[sess.floatingPaneId] ??
                            sess.paneCwds?.[activeTab.activePaneId] ??
                            null
                          }
                        />
                      </div>
                      {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                        <div
                          key={corner}
                          className={`floating-resize-handle is-${corner}`}
                          onPointerDown={(e) =>
                            handleFloatingResizeStart(e, sess.id, corner)
                          }
                          aria-hidden="true"
                        />
                      ))}
                    </section>
                  );
                })()}
            </div>
          );
        })}

        {searchOpen && (
          <div
            className={`terminal-search-bar${
              searchNotFound && searchQuery ? " is-not-found" : ""
            }`}
            role="search"
            aria-label="Search terminal output"
          >
            <Search
              size={15}
              className="terminal-search-icon"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              className="terminal-search-input"
              placeholder="Find in terminal…"
              aria-label="Search terminal output"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  handleCloseSearch();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  handleRunSearch(e.shiftKey ? "prev" : "next");
                }
              }}
            />
            <div className="terminal-search-actions">
              <button
                type="button"
                className={`terminal-search-btn${
                  searchCaseSensitive ? " is-active" : ""
                }`}
                aria-label="Case sensitive"
                aria-pressed={searchCaseSensitive}
                title="Match Case"
                onClick={() => setSearchCaseSensitive((prev) => !prev)}
              >
                Aa
              </button>
              <button
                type="button"
                className={`terminal-search-btn${
                  searchRegex ? " is-active" : ""
                }`}
                aria-label="Use regular expression"
                aria-pressed={searchRegex}
                title="Use Regular Expression"
                onClick={() => setSearchRegex((prev) => !prev)}
              >
                .*
              </button>
              <span className="terminal-search-sep" aria-hidden="true" />
              <button
                type="button"
                className="terminal-search-btn"
                aria-label="Previous match"
                title="Previous match (Shift+Enter)"
                onClick={() => handleRunSearch("prev")}
              >
                <ChevronUp size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="terminal-search-btn"
                aria-label="Next match"
                title="Next match (Enter)"
                onClick={() => handleRunSearch("next")}
              >
                <ChevronDown size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="terminal-search-btn"
                aria-label="Close search"
                title="Close (Esc)"
                onClick={handleCloseSearch}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {aiBarOpen && (
          <AiCommandBar
            backend={config.ai_backend}
            ollamaModel={config.ollama_model}
            initialPrompt={aiInitialPrompt}
            initialMode={aiInitialMode}
            onChangeBackend={handleAiChangeBackend}
            onInsertText={handleAiInsert}
            onRunText={handleAiRun}
            onClose={handleAiClose}
          />
        )}
        <div className="sr-only" role="status" aria-live="polite">
          {locked
            ? "Terminal shortcuts locked"
            : keyMode === "pane"
              ? "Pane chord mode active"
              : keyMode === "tab"
                ? "Tab chord mode active"
                : ""}
        </div>
        <div className="sr-only" role="status" aria-live="polite">
          {searchOpen && searchNotFound && searchQuery ? "No matches found" : ""}
        </div>
        {keyMode !== "normal" && (
          <div className="keymode-pill">
            <span className="keymode-badge">{keyMode.toUpperCase()}</span>
            <span className="keymode-hints">
              {keyMode === "pane"
                ? "n/r right · d down · x close · w float · h/l focus · Esc"
                : "n new · x close · h/l switch · 1-9 jump · Esc"}
            </span>
          </div>
        )}
        {(() => {
          const showToolPill =
            !showOnboarding &&
            toolInstallState !== null &&
            (toolInstallState.active ||
              (toolInstallState.total > 0 && !installBannerDismissed));
          const showUpdatePill =
            activeModal !== "settings" &&
            !updateBannerDismissed &&
            appUpdateState !== null &&
            (appUpdateState.phase === "downloading" ||
              appUpdateState.phase === "verifying" ||
              appUpdateState.phase === "ready_to_restart");
          if (!showToolPill && !showUpdatePill) return null;

          return (
            <div className="status-pill-stack">
              {showUpdatePill && appUpdateState && (
                <div className="tool-install-pill" role="status" aria-live="polite">
                  {appUpdateState.phase === "ready_to_restart" ? (
                    <>
                      <Check
                        size={14}
                        className="tool-install-pill-icon is-success"
                        aria-hidden="true"
                      />
                      <span className="tool-install-pill-text">
                        Reonucleus v{appUpdateState.applied_version ?? appUpdateState.latest_version} ready
                      </span>
                      <button
                        type="button"
                        className="tool-install-pill-link"
                        title="Closes active tabs and relaunches Reonucleus"
                        onClick={handleRelaunchApp}
                      >
                        Relaunch
                      </button>
                      <button
                        type="button"
                        className="tool-install-pill-close"
                        aria-label="Dismiss update notification"
                        onClick={() => setUpdateBannerDismissed(true)}
                      >
                        <X size={15} aria-hidden="true" />
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="tool-install-pill-meter" aria-hidden="true">
                        [
                        {renderTuiBlockBar(
                          appUpdateState.phase === "verifying"
                            ? 1
                            : Math.max(0, Math.min(1, (appUpdateState.percent ?? 8) / 100)),
                          8
                        )}
                        ] {Math.round(appUpdateState.percent ?? 0)}%
                      </span>
                      <span className="tool-install-pill-text">
                        {appUpdateState.phase === "verifying"
                          ? "Verifying update…"
                          : `Updating to v${appUpdateState.latest_version ?? ""}…`}
                      </span>
                      <button
                        type="button"
                        className="tool-install-pill-link"
                        onClick={() => {
                          setSettingsInitialSection("about");
                          setActiveModal("settings");
                        }}
                      >
                        Details
                      </button>
                    </>
                  )}
                </div>
              )}

              {showToolPill && toolInstallState && (
                <div className="tool-install-pill" role="status" aria-live="polite">
                  {toolInstallState.active ? (
                    (() => {
                      const stepPct =
                        typeof toolInstallState.percent === "number" &&
                        Number.isFinite(toolInstallState.percent)
                          ? Math.max(0, Math.min(100, toolInstallState.percent))
                          : null;
                      const ratio =
                        stepPct !== null
                          ? stepPct / 100
                          : toolInstallState.total > 0
                            ? Math.min(
                                0.99,
                                (toolInstallState.completed + 0.12) /
                                  toolInstallState.total
                              )
                            : 0;
                      const pctNum = Math.round(ratio * 100);
                      const speedText =
                        (toolInstallState.speed_bps ?? 0) > 0
                          ? ` · ${formatBytesCompact(toolInstallState.speed_bps ?? 0)}/s`
                          : "";
                      return (
                        <>
                          <span className="tool-install-pill-meter" aria-hidden="true">
                            [{renderTuiBlockBar(ratio, 8)}] {pctNum}%
                          </span>
                          <span className="tool-install-pill-text">
                            {(toolInstallState.step ||
                              `Installing ${toolInstallState.current_name ?? "tools"}…`) +
                              speedText}
                          </span>
                          <button
                            type="button"
                            className="tool-install-pill-link"
                            onClick={() => setShowOnboarding(true)}
                          >
                            TUI ↗
                          </button>
                        </>
                      );
                    })()
                  ) : (() => {
                    const failedCount = toolInstallState.results.filter(
                      (r) => !r.success
                    ).length;
                    if (failedCount === 0) {
                      return (
                        <>
                          <Check
                            size={14}
                            className="tool-install-pill-icon is-success"
                            aria-hidden="true"
                          />
                          <span className="tool-install-pill-text">
                            Tools ready ({toolInstallState.results.length} installed)
                          </span>
                          <button
                            type="button"
                            className="tool-install-pill-close"
                            aria-label="Dismiss tool setup status"
                            onClick={() => setInstallBannerDismissed(true)}
                          >
                            <X size={15} aria-hidden="true" />
                          </button>
                        </>
                      );
                    }
                    return (
                      <>
                        <AlertTriangle
                          size={14}
                          className="tool-install-pill-icon is-warn"
                          aria-hidden="true"
                        />
                        <span className="tool-install-pill-text">
                          {`${failedCount} tool setup issue${failedCount > 1 ? "s" : ""}`}
                        </span>
                        <button
                          type="button"
                          className="tool-install-pill-link"
                          onClick={() => setShowOnboarding(true)}
                        >
                          Details
                        </button>
                        <button
                          type="button"
                          className="tool-install-pill-close"
                          aria-label="Dismiss tool setup status"
                          onClick={() => setInstallBannerDismissed(true)}
                        >
                          <X size={15} aria-hidden="true" />
                        </button>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          );
        })()}
      </main>

      {activeModal === "settings" && (
        <React.Suspense fallback={null}>
          <SettingsModal
            config={config}
            saveStatus={saveStatus}
            initialSection={settingsInitialSection}
            updateState={appUpdateState}
            onUpdateConfig={handleUpdateConfig}
            onCheckUpdate={() => handleCheckAppUpdate(false)}
            onInstallUpdate={handleInstallAppUpdate}
            onRelaunchApp={handleRelaunchApp}
            onOpenOnboarding={() => {
              setActiveModal("none");
              setShowOnboarding(true);
            }}
            onClose={() => {
              setActiveModal("none");
              focusActiveTerminal();
            }}
          />
        </React.Suspense>
      )}

      {showOnboarding && (
        <React.Suspense fallback={null}>
          <OnboardingModal
            installState={toolInstallState}
            onStartBackgroundInstall={handleStartBackgroundInstall}
            onCancelInstall={handleCancelBackgroundInstall}
            onMarkSeen={() => {
              if (!config.onboarding_completed) {
                handleUpdateConfig({ onboarding_completed: true });
              }
            }}
            onComplete={() => {
              setShowOnboarding(false);
              if (!config.onboarding_completed) {
                handleUpdateConfig({ onboarding_completed: true });
              }
              focusActiveTerminal();
            }}
          />
        </React.Suspense>
      )}

      {activeModal === "files" && (
        <QuickOverlay
          mode="files"
          files={filesList}
          onInsertFile={(file) => handleSendToActivePane(file, false)}
          onClose={() => {
            setActiveModal("none");
            focusActiveTerminal();
          }}
        />
      )}

      {activeModal === "dirs" && (
        <QuickOverlay
          mode="dirs"
          dirs={allDirs}
          onJumpDir={(dir) => {
            const isTui = isTerminalTui(targetPaneId);
            const bracketed = isTerminalBracketedPaste(targetPaneId);
            void ptyJumpDir(targetPaneId, dir, isTui, bracketed);
            cwdDirtyRef.current = true;
            if (!isTui) {
              updatePaneCwd(targetPaneId, dir);
            }
            setActiveModal("none");
            focusActiveTerminal(targetPaneId);
          }}
          onInsertDir={(dir) => handleSendToActivePane(dir, false)}
          onClose={() => {
            setActiveModal("none");
            focusActiveTerminal();
          }}
        />
      )}

      {activeModal === "zoxide" && (
        <QuickOverlay
          mode="zoxide"
          dirs={zoxideDirs}
          onJumpDir={(dir) => {
            const isTui = isTerminalTui(targetPaneId);
            const bracketed = isTerminalBracketedPaste(targetPaneId);
            void ptyJumpDir(targetPaneId, dir, isTui, bracketed);
            cwdDirtyRef.current = true;
            if (!isTui) {
              updatePaneCwd(targetPaneId, dir);
            }
            setActiveModal("none");
            focusActiveTerminal(targetPaneId);
          }}
          onInsertDir={(dir) => handleSendToActivePane(dir, false)}
          onClose={() => {
            setActiveModal("none");
            focusActiveTerminal();
          }}
        />
      )}

      {activeModal === "history" && (
        <QuickOverlay
          mode="history"
          sessionCommands={sessionCommands}
          diskHistory={diskHistory}
          onRunCommand={(cmd) => handleSendToActivePane(cmd, true)}
          onInsertCommand={(cmd) => handleSendToActivePane(cmd, false)}
          onClose={() => {
            setActiveModal("none");
            focusActiveTerminal();
          }}
        />
      )}

      {activeModal === "sessions" && (
        <QuickOverlay
          mode="sessions"
          sessions={sessions}
          activeSessionId={activeSession.id}
          homeDir={homeDir}
          onSelectSession={(id) => {
            setActiveSessionId(id);
            setFloatingFocused(false);
            setActiveModal("none");
            const chosen = sessions.find((s) => s.id === id);
            const chosenTab = chosen?.tabs.find(
              (t) => t.id === chosen.activeTabId
            );
            if (chosenTab) {
              focusActiveTerminal(chosenTab.activePaneId);
            }
          }}
          onCreateSession={(name) => {
            const created = createSession(name);
            setSessions((prev) => [...prev, created]);
            setActiveSessionId(created.id);
            setFloatingFocused(false);
            setActiveModal("none");
            window.setTimeout(() => {
              focusRegisteredTerminal(created.tabs[0].activePaneId);
            }, 24);
          }}
          onDeleteSession={(id) => {
            setSessions((prev) => prev.filter((s) => s.id !== id));
          }}
          onRenameSession={handleRenameSession}
          onClose={() => {
            setActiveModal("none");
            focusActiveTerminal();
          }}
        />
      )}
      {contextMenu && (
        <TerminalContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          hasSelection={contextMenu.selection.length > 0}
          tuiMouseSelection={config.tui_mouse_selection}
          onCopy={() => {
            const { selection, paneId } = contextMenu;
            setContextMenu(null);
            void copyTerminalText(paneId, selection);
            focusActiveTerminal(paneId);
          }}
          onPaste={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            void pasteIntoTerminal(paneId);
            focusActiveTerminal(paneId);
          }}
          onEnhanceInAi={() => {
            const { paneId } = contextMenu;
            const formatted = getTerminalSelectionForAi(paneId) || contextMenu.selection;
            setContextMenu(null);
            setActiveModal("none");
            setAiInitialPrompt(formatted);
            setAiInitialMode("enhance");
            setAiBarOpen(true);
          }}
          onCopyVisibleScreen={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            const visible = getVisibleTerminalText(paneId);
            void copyTerminalText(paneId, visible);
            focusActiveTerminal(paneId);
          }}
          onSelectAll={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            selectAllTerminal(paneId);
          }}
          onToggleTuiMouseSelection={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            handleUpdateConfig({
              tui_mouse_selection: !config.tui_mouse_selection,
            });
            focusActiveTerminal(paneId);
          }}
          onFind={() => {
            setContextMenu(null);
            setActiveModal("none");
            setAiBarOpen(false);
            setSearchOpen(true);
            window.requestAnimationFrame(() => {
              searchInputRef.current?.focus();
              searchInputRef.current?.select();
            });
          }}
          onSplitRight={() => {
            setContextMenu(null);
            handleSplit(false, "horizontal");
          }}
          onSplitDown={() => {
            setContextMenu(null);
            handleSplit(true, "vertical");
          }}
          onClearTerminal={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            clearTerminalViewport(paneId);
            focusActiveTerminal(paneId);
          }}
          onResetPane={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            void restartTerminalPane(
              paneId,
              config.shell,
              activeSession.paneCwds?.[paneId] ?? homeDir
            );
          }}
          onClosePane={() => {
            setContextMenu(null);
            handleCloseActivePane();
          }}
          onClose={() => {
            const paneId = contextMenu.paneId;
            setContextMenu(null);
            focusActiveTerminal(paneId);
          }}
        />
      )}
    </div>
  );
};
