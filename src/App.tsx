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
  X,
} from "lucide-react";
import { AiCommandBar } from "./components/AiCommandBar";
import { QuickOverlay } from "./components/QuickOverlay";
import {
  TabIdentityPopover,
  renderTabIconGlyph,
} from "./components/TabIdentityPopover";
import { TerminalContextMenu } from "./components/TerminalContextMenu";
import {
  FLOATING_PIN_OPTIONS,
  clampFloatingSize,
  collectLeafIds,
  computeAccentContrast,
  computeDockZone,
  computeTabReorderIndex,
  createSession,
  createTab,
  dockSubtreeAtPane,
  formatBytesCompact,
  formatTabCwdPrefix,
  getDefaultFloatingSize,
  moveLeafToZone,
  nextId,
  parseSavedSessions,
  removeLeaf,
  renderTuiBlockBar,
  reorderTabs,
  resolveTabDisplayIdentity,
  sanitizeSessionLabel,
  splitLeaf,
  swapLeavesInTree,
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
  ptyGetPaneMeta,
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
  DockZone,
  FloatingPinPosition,
  SettingsSection,
  SplitDirection,
  SplitNode,
  TabIconId,
  TerminalSession,
  TerminalTab,
  ToolInstallProgressPayload,
} from "./types";

interface PaneSlotRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type DockHoverTarget =
  | {
      kind: "pane";
      targetTabId: string;
      targetPaneId: string;
      zone: DockZone;
      rect: PaneSlotRect;
    }
  | { kind: "tab-bar"; insertIndex: number; indicatorLeft: number }
  | { kind: "float-btn" }
  | null;

interface DragLayoutCache {
  topbarBottom: number;
  floatRect: {
    left: number;
    right: number;
    top: number;
    bottom: number;
  } | null;
  tabsLeft: number;
  pills: Array<{
    left: number;
    width: number;
    offsetLeft: number;
    offsetWidth: number;
  }>;
  layerRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } | null;
  slots: Array<{
    paneId: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
    relLeft: number;
    relTop: number;
    relWidth: number;
    relHeight: number;
  }>;
}

type ActiveDragState =
  | {
      kind: "tab";
      sessionId: string;
      tabId: string;
      label: string;
      icon: Exclude<TabIconId, "auto">;
      previewTabId: string;
      inStage: boolean;
      hover: DockHoverTarget;
    }
  | {
      kind: "pane";
      sessionId: string;
      sourceTabId: string;
      paneId: string;
      label: string;
      icon: Exclude<TabIconId, "auto">;
      originStreakX: number;
      originStreakPct: number;
      hover: DockHoverTarget;
    };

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
  const [tabPopover, setTabPopover] = useState<{
    tabId: string;
    x: number;
    y: number;
    triggerEl?: HTMLElement | null;
  } | null>(null);
  const [paneFgProcesses, setPaneFgProcesses] = useState<
    Record<string, string | null>
  >({});
  const [paneOscTitles, setPaneOscTitles] = useState<Record<string, string>>(
    {}
  );
  const [paneActiveCommands, setPaneActiveCommands] = useState<
    Record<string, string>
  >({});
  const [slotRects, setSlotRects] = useState<Record<string, PaneSlotRect>>({});
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);
  const [dragAnnouncement, setDragAnnouncement] = useState("");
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
  const topbarRef = useRef<HTMLElement | null>(null);
  const tabsContainerRef = useRef<HTMLDivElement | null>(null);
  const floatBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeSessionLayerRef = useRef<HTMLDivElement | null>(null);
  const activeGridRef = useRef<HTMLDivElement | null>(null);
  const activeFloatingBodyRef = useRef<HTMLDivElement | null>(null);
  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const dragLayoutCacheRef = useRef<DragLayoutCache | null>(null);
  const dragStateRef = useRef<ActiveDragState | null>(null);
  dragStateRef.current = activeDrag;
  const dragAnnounceFlipRef = useRef(false);
  const announceDrag = useCallback((message: string) => {
    dragAnnounceFlipRef.current = !dragAnnounceFlipRef.current;
    setDragAnnouncement(
      dragAnnounceFlipRef.current ? `${message}\u00A0` : message
    );
  }, []);
  const suppressNextTabClickRef = useRef(false);
  const quickMetaTimerRef = useRef<number | null>(null);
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
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const tabIndicatorRef = useRef(tabIndicator);
  tabIndicatorRef.current = tabIndicator;
  const slotRectsRef = useRef(slotRects);
  slotRectsRef.current = slotRects;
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

  // When dragging a tab onto the stage, display the preview target tab underneath if dragging the currently active tab
  const displayedTab =
    activeDrag?.kind === "tab" &&
    activeDrag.sessionId === activeSession.id &&
    activeDrag.inStage
      ? activeSession.tabs.find((t) => t.id === activeDrag.previewTabId) ??
        activeTab
      : activeTab;

  const displayedTabIdentities = useMemo(() => {
    const map = new Map<
      string,
      {
        label: string;
        icon: Exclude<TabIconId, "auto">;
        detectedLabel: string | null;
        cwdPrefix: string;
        fullCwd: string;
      }
    >();
    activeSession.tabs.forEach((tab, idx) => {
      const paneId = tab.activePaneId;
      const fgProcess = paneFgProcesses[paneId] ?? null;
      const oscTitle = paneOscTitles[paneId] ?? null;
      const activeCommand = paneActiveCommands[paneId] ?? null;
      const resolved = resolveTabDisplayIdentity({
        tab,
        fallbackIndex: idx + 1,
        fgProcess,
        oscTitle,
        activeCommand,
      });
      const rawCwd = activeSession.paneCwds?.[paneId] ?? homeDir ?? "";
      map.set(tab.id, {
        label: resolved.label,
        icon: resolved.icon,
        detectedLabel: resolved.detected?.label ?? null,
        cwdPrefix: formatTabCwdPrefix(rawCwd, homeDir),
        fullCwd: rawCwd,
      });
    });
    return map;
  }, [
    activeSession.tabs,
    activeSession.paneCwds,
    paneFgProcesses,
    paneOscTitles,
    paneActiveCommands,
    homeDir,
  ]);
  const displayedTabIdentitiesRef = useRef(displayedTabIdentities);
  displayedTabIdentitiesRef.current = displayedTabIdentities;

  const measureSlotRects = useCallback(() => {
    const layer = activeSessionLayerRef.current;
    const grid = activeGridRef.current;
    if (!layer || !grid) return;
    const layerRect = layer.getBoundingClientRect();
    if (layerRect.width <= 0 || layerRect.height <= 0) return;
    const layerW = Math.round(layerRect.width);
    const layerH = Math.round(layerRect.height);
    const slots = grid.querySelectorAll<HTMLElement>("[data-slot-pane-id]");
    const next: Record<string, PaneSlotRect> = {};
    slots.forEach((el) => {
      const id = el.dataset.slotPaneId;
      if (!id) return;
      const r = el.getBoundingClientRect();
      const left = Math.max(0, Math.round(r.left - layerRect.left));
      const top = Math.max(0, Math.round(r.top - layerRect.top));
      const right = Math.min(layerW, Math.round(r.right - layerRect.left));
      const bottom = Math.min(layerH, Math.round(r.bottom - layerRect.top));
      next[id] = {
        left,
        top,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      };
    });
    const floatBody = activeFloatingBodyRef.current;
    const floatWin = floatingPaneRef.current;
    const floatId = floatBody?.dataset.floatingSlotId;
    if (floatBody && floatWin && floatId) {
      const bodyW = floatBody.offsetWidth;
      const bodyH = floatBody.offsetHeight;
      if (bodyW > 0 && bodyH > 0) {
        const isCentered = floatWin.dataset.pin === "center";
        const winLeft = isCentered
          ? floatWin.offsetLeft - floatWin.offsetWidth / 2
          : floatWin.offsetLeft;
        const winTop = isCentered
          ? floatWin.offsetTop - floatWin.offsetHeight / 2
          : floatWin.offsetTop;
        next[floatId] = {
          left: Math.round(
            winLeft + floatWin.clientLeft + floatBody.offsetLeft
          ),
          top: Math.round(winTop + floatWin.clientTop + floatBody.offsetTop),
          width: Math.max(0, Math.round(bodyW)),
          height: Math.max(0, Math.round(bodyH)),
        };
      }
    }
    const prev = slotRectsRef.current;
    const prevKeys = Object.keys(prev);
    const nextKeys = Object.keys(next);
    if (prevKeys.length === nextKeys.length) {
      let same = true;
      for (const k of nextKeys) {
        const a = prev[k];
        const b = next[k];
        if (
          !a ||
          a.left !== b.left ||
          a.top !== b.top ||
          a.width !== b.width ||
          a.height !== b.height
        ) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    slotRectsRef.current = next;
    setSlotRects(next);
  }, []);

  useLayoutEffect(() => {
    measureSlotRects();
    const grid = activeGridRef.current;
    const layer = activeSessionLayerRef.current;
    if (!grid || !layer || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measureSlotRects);
    ro.observe(layer);
    ro.observe(grid);
    if (activeFloatingBodyRef.current) {
      ro.observe(activeFloatingBodyRef.current);
    }
    return () => ro.disconnect();
  }, [
    measureSlotRects,
    activeSession.id,
    displayedTab.id,
    displayedTab.root,
    activeSession.floatingPaneId,
    activeSession.floatingVisible,
    activeSession.floatingPin,
    activeSession.floatingSize,
  ]);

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
      if (!tabIndicatorRef.current.ready) return;
      const nextState = { ...tabIndicatorRef.current, ready: false };
      tabIndicatorRef.current = nextState;
      setTabIndicator(nextState);
      return;
    }
    const nextLeft = activeEl.offsetLeft;
    const nextWidth = activeEl.offsetWidth;
    const cur = tabIndicatorRef.current;
    if (cur.ready && cur.left === nextLeft && cur.width === nextWidth) {
      return;
    }
    const nextState = { left: nextLeft, width: nextWidth, ready: true };
    tabIndicatorRef.current = nextState;
    setTabIndicator(nextState);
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
    displayedTabIdentities,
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

  const startTabRename = useCallback(
    (tab: TerminalTab) => {
      renameFinishedRef.current = false;
      editingTabIdRef.current = tab.id;
      setTabPopover(null);
      setEditingTabId(tab.id);
      const identity = displayedTabIdentitiesRef.current.get(tab.id);
      setEditingTabDraft(tab.customTitle ? tab.title : (identity?.label ?? tab.title));
    },
    []
  );

  const commitTabRename = useCallback(
    (tabId: string, save: boolean) => {
      if (renameFinishedRef.current) return;
      renameFinishedRef.current = true;
      editingTabIdRef.current = null;
      const trimmed = sanitizeSessionLabel(editingTabDraft, 48);
      setEditingTabId(null);
      if (!save) return;
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== activeSession.id
            ? sess
            : {
                ...sess,
                tabs: sess.tabs.map((t, idx) => {
                  if (t.id !== tabId) return t;
                  if (!trimmed) {
                    // Clearing the title resets back to automatic harness/app naming
                    return {
                      ...t,
                      title: `Shell ${idx + 1}`,
                      customTitle: false,
                    };
                  }
                  return { ...t, title: trimmed, customTitle: true };
                }),
              }
        )
      );
    },
    [activeSession.id, editingTabDraft]
  );

  const handleSetTabIcon = useCallback(
    (tabId: string, icon: TabIconId, keepOpen = false) => {
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== activeSession.id
            ? sess
            : {
                ...sess,
                tabs: sess.tabs.map((t) =>
                  t.id === tabId
                    ? { ...t, icon: icon === "auto" ? undefined : icon }
                    : t
                ),
              }
        )
      );
      if (!keepOpen) {
        setTabPopover(null);
        focusActiveTerminal();
      }
    },
    [activeSession.id, focusActiveTerminal]
  );

  const handleResetTabIdentity = useCallback(
    (tabId: string) => {
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== activeSession.id
            ? sess
            : {
                ...sess,
                tabs: sess.tabs.map((t, idx) =>
                  t.id === tabId
                    ? {
                        ...t,
                        title: `Shell ${idx + 1}`,
                        customTitle: false,
                        icon: undefined,
                      }
                    : t
                ),
              }
        )
      );
      setTabPopover(null);
      focusActiveTerminal();
    },
    [activeSession.id, focusActiveTerminal]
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

  const refreshActivePaneMetaRef = useRef<() => void>(() => {});

  const handlePaneTitleChange = useCallback((paneId: string, title: string) => {
    setPaneOscTitles((prev) => {
      if ((prev[paneId] ?? "") === title) return prev;
      return { ...prev, [paneId]: title };
    });
    cwdDirtyRef.current = true;
    if (quickMetaTimerRef.current !== null) {
      window.clearTimeout(quickMetaTimerRef.current);
    }
    quickMetaTimerRef.current = window.setTimeout(() => {
      quickMetaTimerRef.current = null;
      refreshActivePaneMetaRef.current();
    }, 140);
  }, []);

  const handleCommandEntered = useCallback(
    (paneId: string, cmd: string) => {
      cwdDirtyRef.current = true;
      recordSessionCommand(cmd);
      const trimmed = cmd.trim();
      if (trimmed) {
        setPaneActiveCommands((prev) =>
          prev[paneId] === trimmed ? prev : { ...prev, [paneId]: trimmed }
        );
        if (quickMetaTimerRef.current !== null) {
          window.clearTimeout(quickMetaTimerRef.current);
        }
        quickMetaTimerRef.current = window.setTimeout(() => {
          quickMetaTimerRef.current = null;
          refreshActivePaneMetaRef.current();
        }, 180);
      }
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

  // Poll live CWDs + foreground app processes for all panes in the active session
  useEffect(() => {
    cwdDirtyRef.current = true;
    const paneIds = [
      ...activeSession.tabs.flatMap((t) => collectLeafIds(t.root)),
      ...(activeSession.floatingPaneId ? [activeSession.floatingPaneId] : []),
    ];
    if (paneIds.length === 0) return;

    const runMetaPoll = () => {
      if (
        document.visibilityState === "hidden" ||
        dragStateRef.current !== null
      ) {
        return;
      }
      cwdDirtyRef.current = false;
      void ptyGetPaneMeta(paneIds).then((metaMap) => {
        const entries = Object.entries(metaMap);
        if (entries.length > 0) {
          setSessions((prev) => {
            let anyChanged = false;
            const next = prev.map((sess) => {
              if (sess.id !== activeSession.id) return sess;
              let changed = false;
              const nextCwds = { ...(sess.paneCwds ?? {}) };
              for (const [id, meta] of entries) {
                if (meta.cwd && nextCwds[id] !== meta.cwd) {
                  nextCwds[id] = meta.cwd;
                  changed = true;
                }
              }
              if (!changed) return sess;
              anyChanged = true;
              return { ...sess, paneCwds: nextCwds };
            });
            return anyChanged ? next : prev;
          });
        }

        setPaneFgProcesses((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const id of paneIds) {
            const fg = metaMap[id]?.fg_process ?? null;
            if ((prev[id] ?? null) !== fg) {
              next[id] = fg;
              changed = true;
            }
          }
          return changed ? next : prev;
        });

        setPaneActiveCommands((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const id of paneIds) {
            if (prev[id] && !(metaMap[id]?.fg_process)) {
              delete next[id];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      });
    };

    refreshActivePaneMetaRef.current = runMetaPoll;
    // Initial short sync so left CWD prefix and app icon appear promptly
    const initTimer = window.setTimeout(runMetaPoll, 220);

    const timer = window.setInterval(() => {
      if (
        document.visibilityState === "hidden" ||
        !cwdDirtyRef.current ||
        dragStateRef.current !== null
      ) {
        return;
      }
      runMetaPoll();
    }, 1500);

    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(timer);
      if (quickMetaTimerRef.current !== null) {
        window.clearTimeout(quickMetaTimerRef.current);
        quickMetaTimerRef.current = null;
      }
    };
  }, [activeSession.id, activeSession.tabs, activeSession.floatingPaneId]);

  const handleMergeTabIntoTab = useCallback(
    (
      sourceTabId: string,
      targetTabId: string,
      targetPaneId: string,
      zone: Exclude<DockZone, "center">
    ) => {
      if (sourceTabId === targetTabId) return;
      let focusId = "";
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSessionIdRef.current) return sess;
          const src = sess.tabs.find((t) => t.id === sourceTabId);
          const dst = sess.tabs.find((t) => t.id === targetTabId);
          if (!src || !dst) return sess;
          const dstLeaves = collectLeafIds(dst.root);
          const effectiveTargetPaneId = dstLeaves.includes(targetPaneId)
            ? targetPaneId
            : dst.activePaneId;
          const nextRoot = dockSubtreeAtPane(
            dst.root,
            effectiveTargetPaneId,
            src.root,
            zone
          );
          focusId = src.activePaneId;
          const nextTabs = sess.tabs
            .filter((t) => t.id !== sourceTabId)
            .map((t) =>
              t.id !== targetTabId
                ? t
                : {
                    ...t,
                    root: nextRoot,
                    activePaneId: src.activePaneId,
                  }
            );
          return {
            ...sess,
            tabs: nextTabs,
            activeTabId: targetTabId,
          };
        })
      );
      setFloatingFocused(false);
      announceDrag(`Docked tab into ${zone} split`);
      window.setTimeout(() => {
        if (focusId) focusRegisteredTerminal(focusId);
      }, 24);
    },
    [announceDrag]
  );

  const handleExtractPaneToTab = useCallback(
    (sourceTabId: string, paneId: string, insertIndex?: number) => {
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSessionIdRef.current) return sess;
          const srcTab = sess.tabs.find((t) => t.id === sourceTabId);
          if (!srcTab) return sess;
          const leaves = collectLeafIds(srcTab.root);
          if (leaves.length <= 1 || !leaves.includes(paneId)) return sess;
          const reducedRoot = removeLeaf(srcTab.root, paneId);
          if (!reducedRoot) return sess;
          const remainingLeaves = collectLeafIds(reducedRoot);
          const newTab: TerminalTab = {
            id: nextId("tab"),
            title: `Shell ${sess.tabs.length + 1}`,
            root: { type: "leaf", paneId },
            activePaneId: paneId,
          };
          const updatedTabs = sess.tabs.map((t) =>
            t.id !== sourceTabId
              ? t
              : {
                  ...t,
                  root: reducedRoot,
                  activePaneId:
                    t.activePaneId === paneId
                      ? remainingLeaves[0]
                      : t.activePaneId,
                }
          );
          const targetIdx =
            typeof insertIndex === "number"
              ? Math.max(0, Math.min(updatedTabs.length, insertIndex))
              : updatedTabs.length;
          updatedTabs.splice(targetIdx, 0, newTab);
          return {
            ...sess,
            tabs: updatedTabs,
            activeTabId: newTab.id,
          };
        })
      );
      setFloatingFocused(false);
      announceDrag("Moved pane into new tab");
      window.setTimeout(() => focusRegisteredTerminal(paneId), 24);
    },
    [announceDrag]
  );

  const handleSwapOrMovePane = useCallback(
    (
      tabId: string,
      sourcePaneId: string,
      targetPaneId: string,
      zone: DockZone
    ) => {
      if (sourcePaneId === targetPaneId) return;
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSessionIdRef.current) return sess;
          return {
            ...sess,
            tabs: sess.tabs.map((t) => {
              if (t.id !== tabId) return t;
              const nextRoot = moveLeafToZone(
                t.root,
                sourcePaneId,
                targetPaneId,
                zone
              );
              return {
                ...t,
                root: nextRoot,
                activePaneId: sourcePaneId,
              };
            }),
          };
        })
      );
      setFloatingFocused(false);
      announceDrag(
        zone === "center"
          ? "Swapped split panes"
          : `Moved pane to ${zone} split`
      );
      window.setTimeout(() => focusRegisteredTerminal(sourcePaneId), 24);
    },
    [announceDrag]
  );

  const handlePromotePaneToFloat = useCallback(
    (sourceTabId: string, paneId: string) => {
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSessionIdRef.current) return sess;
          const srcTab = sess.tabs.find((t) => t.id === sourceTabId);
          if (!srcTab) return sess;
          const leaves = collectLeafIds(srcTab.root);
          if (!leaves.includes(paneId)) return sess;

          const existingFloat = sess.floatingPaneId;
          // Swap with existing floating pane if one exists; otherwise detach pane (or spawn a fresh base tab on 1-pane windows)
          if (existingFloat) {
            const replaceLeaf = (node: SplitNode): SplitNode => {
              if (node.type === "leaf") {
                return node.paneId === paneId
                  ? { type: "leaf", paneId: existingFloat }
                  : node;
              }
              return {
                ...node,
                first: replaceLeaf(node.first),
                second: replaceLeaf(node.second),
              };
            };
            return {
              ...sess,
              floatingPaneId: paneId,
              floatingVisible: true,
              tabs: sess.tabs.map((t) =>
                t.id !== sourceTabId
                  ? t
                  : {
                      ...t,
                      root: replaceLeaf(t.root),
                      activePaneId:
                        t.activePaneId === paneId
                          ? existingFloat
                          : t.activePaneId,
                    }
              ),
            };
          }

          if (leaves.length > 1) {
            const reduced = removeLeaf(srcTab.root, paneId);
            if (!reduced) return sess;
            const rem = collectLeafIds(reduced);
            return {
              ...sess,
              floatingPaneId: paneId,
              floatingVisible: true,
              tabs: sess.tabs.map((t) =>
                t.id !== sourceTabId
                  ? t
                  : {
                      ...t,
                      root: reduced,
                      activePaneId:
                        t.activePaneId === paneId ? rem[0] : t.activePaneId,
                    }
              ),
            };
          }

          if (sess.tabs.length > 1) {
            const idx = sess.tabs.findIndex((t) => t.id === sourceTabId);
            const remaining = sess.tabs.filter((t) => t.id !== sourceTabId);
            const nextActive = remaining[Math.max(0, idx - 1)] ?? remaining[0];
            return {
              ...sess,
              floatingPaneId: paneId,
              floatingVisible: true,
              tabs: remaining,
              activeTabId: nextActive.id,
            };
          }

          const inheritedCwd = sess.paneCwds?.[paneId];
          const freshTab = createTab(1);
          return {
            ...sess,
            floatingPaneId: paneId,
            floatingVisible: true,
            tabs: [freshTab],
            activeTabId: freshTab.id,
            ...(inheritedCwd
              ? {
                  paneCwds: {
                    ...(sess.paneCwds ?? {}),
                    [freshTab.activePaneId]: inheritedCwd,
                  },
                }
              : {}),
          };
        })
      );
      setFloatingFocused(true);
      announceDrag("Moved shell into floating pane");
      window.setTimeout(() => focusRegisteredTerminal(paneId), 24);
    },
    [announceDrag]
  );

  const handleSwapWithNextPane = useCallback(
    (paneId: string) => {
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSessionIdRef.current) return sess;
          return {
            ...sess,
            tabs: sess.tabs.map((t) => {
              const leaves = collectLeafIds(t.root);
              const idx = leaves.indexOf(paneId);
              if (idx === -1 || leaves.length < 2) return t;
              const partner = leaves[(idx + 1) % leaves.length];
              return {
                ...t,
                root: swapLeavesInTree(t.root, paneId, partner),
                activePaneId: paneId,
              };
            }),
          };
        })
      );
      announceDrag("Swapped split panes");
      window.setTimeout(() => focusRegisteredTerminal(paneId), 24);
    },
    [announceDrag]
  );

  const handleMoveTabByDelta = useCallback(
    (tabId: string, delta: -1 | 1) => {
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSessionIdRef.current) return sess;
          const idx = sess.tabs.findIndex((t) => t.id === tabId);
          if (idx === -1) return sess;
          const nextTabs = reorderTabs(sess.tabs, tabId, idx + delta);
          if (nextTabs === sess.tabs) return sess;
          return { ...sess, tabs: nextTabs };
        })
      );
    },
    []
  );

  const updateDragGhostPosition = useCallback((x: number, y: number) => {
    const ghost = dragGhostRef.current;
    if (ghost) {
      ghost.style.transform = `translate3d(${(x + 14).toFixed(1)}px, ${(y + 14).toFixed(1)}px, 0)`;
    }
  }, []);

  const resetDragGhostPosition = useCallback(() => {
    const ghost = dragGhostRef.current;
    if (ghost) {
      ghost.style.transform = "translate3d(-9999px, -9999px, 0)";
    }
  }, []);

  const measureDragLayoutCache = useCallback((): DragLayoutCache => {
    const topbarRect = topbarRef.current?.getBoundingClientRect();
    const floatElRect = floatBtnRef.current?.getBoundingClientRect();
    const tabsEl = tabsContainerRef.current;
    const tabsRect = tabsEl?.getBoundingClientRect();
    const pills: DragLayoutCache["pills"] = [];
    if (tabsEl) {
      const pillEls = tabsEl.querySelectorAll<HTMLElement>(".tab-pill");
      for (let i = 0; i < pillEls.length; i += 1) {
        const el = pillEls[i];
        const r = el.getBoundingClientRect();
        pills.push({
          left: r.left,
          width: r.width,
          offsetLeft: el.offsetLeft,
          offsetWidth: el.offsetWidth,
        });
      }
    }
    const layer = activeSessionLayerRef.current;
    const grid = activeGridRef.current;
    const rawLayerRect = layer?.getBoundingClientRect() ?? null;
    const layerRect =
      rawLayerRect && rawLayerRect.width > 0 && rawLayerRect.height > 0
        ? {
            left: rawLayerRect.left,
            top: rawLayerRect.top,
            right: rawLayerRect.right,
            bottom: rawLayerRect.bottom,
            width: rawLayerRect.width,
            height: rawLayerRect.height,
          }
        : null;
    const slots: DragLayoutCache["slots"] = [];
    if (layerRect && grid) {
      const layerW = Math.round(layerRect.width);
      const layerH = Math.round(layerRect.height);
      const slotEls = grid.querySelectorAll<HTMLElement>("[data-slot-pane-id]");
      for (let i = 0; i < slotEls.length; i += 1) {
        const el = slotEls[i];
        const paneId = el.dataset.slotPaneId;
        if (!paneId) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const relLeft = Math.max(0, Math.round(r.left - layerRect.left));
        const relTop = Math.max(0, Math.round(r.top - layerRect.top));
        const relRight = Math.min(layerW, Math.round(r.right - layerRect.left));
        const relBottom = Math.min(layerH, Math.round(r.bottom - layerRect.top));
        slots.push({
          paneId,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          relLeft,
          relTop,
          relWidth: Math.max(0, relRight - relLeft),
          relHeight: Math.max(0, relBottom - relTop),
        });
      }
    }
    const cache: DragLayoutCache = {
      topbarBottom: topbarRect ? topbarRect.bottom : 42,
      floatRect: floatElRect
        ? {
            left: floatElRect.left,
            right: floatElRect.right,
            top: floatElRect.top,
            bottom: floatElRect.bottom,
          }
        : null,
      tabsLeft: tabsRect ? tabsRect.left : 0,
      pills,
      layerRect,
      slots,
    };
    dragLayoutCacheRef.current = cache;
    return cache;
  }, []);

  // Compute hit-tested dock target from cached drag geometry (zero per-frame DOM reflows)
  const resolveHoverTarget = useCallback(
    (
      drag: ActiveDragState,
      clientX: number,
      clientY: number
    ): DockHoverTarget => {
      const cache = dragLayoutCacheRef.current ?? measureDragLayoutCache();

      // Drop onto Float button in topbar (for pane drag)
      if (
        drag.kind === "pane" &&
        cache.floatRect &&
        clientX >= cache.floatRect.left - 8 &&
        clientX <= cache.floatRect.right + 8 &&
        clientY >= cache.floatRect.top - 6 &&
        clientY <= cache.floatRect.bottom + 14
      ) {
        return { kind: "float-btn" };
      }

      // Pointer inside topbar band
      if (clientY <= cache.topbarBottom + 18) {
        if (drag.kind === "pane") {
          const sess = sessionsRef.current.find(
            (s) => s.id === drag.sessionId
          );
          const srcTab = sess?.tabs.find((t) => t.id === drag.sourceTabId);
          if (!srcTab || collectLeafIds(srcTab.root).length <= 1) {
            return null;
          }
          if (clientX < cache.tabsLeft - 24) return null;
          const pills = cache.pills;
          let insertIndex = pills.length;
          let indicatorLeft =
            pills.length > 0
              ? pills[pills.length - 1].offsetLeft +
                pills[pills.length - 1].offsetWidth +
                2
              : 0;
          for (let i = 0; i < pills.length; i += 1) {
            const p = pills[i];
            if (clientX < p.left + p.width * 0.5) {
              insertIndex = i;
              indicatorLeft = p.offsetLeft - 1;
              break;
            }
          }
          return { kind: "tab-bar", insertIndex, indicatorLeft };
        }
        return null;
      }

      // Pointer inside terminal stage -> hit test cached split slots
      const layerRect = cache.layerRect;
      if (
        !layerRect ||
        clientX < layerRect.left ||
        clientX > layerRect.right ||
        clientY < layerRect.top ||
        clientY > layerRect.bottom
      ) {
        return null;
      }

      for (let i = 0; i < cache.slots.length; i += 1) {
        const s = cache.slots[i];
        if (
          clientX >= s.left &&
          clientX <= s.right &&
          clientY >= s.top &&
          clientY <= s.bottom
        ) {
          if (drag.kind === "pane" && s.paneId === drag.paneId) {
            return null;
          }
          const relX = (clientX - s.left) / s.width;
          const relY = (clientY - s.top) / s.height;
          const zone = computeDockZone(relX, relY, drag.kind === "pane");
          const slotRect: PaneSlotRect = {
            left: s.relLeft,
            top: s.relTop,
            width: s.relWidth,
            height: s.relHeight,
          };
          return {
            kind: "pane",
            targetTabId:
              drag.kind === "tab" ? drag.previewTabId : drag.sourceTabId,
            targetPaneId: s.paneId,
            zone,
            rect: slotRect,
          };
        }
      }
      return null;
    },
    [measureDragLayoutCache]
  );

  // Vivaldi/Brave tab drag starter (reorders in topbar, splits in terminal stage)
  const handleTabPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, tab: TerminalTab) => {
      if (e.button !== 0 || editingTabIdRef.current !== null) return;
      const startX = e.clientX;
      const startY = e.clientY;
      let started = false;
      let rafId: number | null = null;
      let cacheRefreshRafId: number | null = null;
      let latestX = startX;
      let latestY = startY;

      const scheduleCacheRefresh = () => {
        dragLayoutCacheRef.current = null;
        if (cacheRefreshRafId !== null) {
          window.cancelAnimationFrame(cacheRefreshRafId);
        }
        cacheRefreshRafId = window.requestAnimationFrame(() => {
          cacheRefreshRafId = null;
          if (dragStateRef.current) {
            measureDragLayoutCache();
          }
        });
      };

      const stepMove = () => {
        rafId = null;
        const cur = dragStateRef.current;
        if (!cur || cur.kind !== "tab") return;
        const cache = dragLayoutCacheRef.current ?? measureDragLayoutCache();

        if (latestY <= cache.topbarBottom + 18) {
          const sess = sessionsRef.current.find((s) => s.id === cur.sessionId);
          if (sess && sess.tabs.length > 1) {
            const pills =
              cache.pills.length === sess.tabs.length
                ? cache.pills
                : measureDragLayoutCache().pills;
            const currentIdx = sess.tabs.findIndex((t) => t.id === cur.tabId);
            if (currentIdx !== -1 && pills.length === sess.tabs.length) {
              const targetIdx = computeTabReorderIndex(
                pills,
                currentIdx,
                latestX
              );
              if (targetIdx !== currentIdx) {
                setSessions((prev) =>
                  prev.map((s) => {
                    if (s.id !== cur.sessionId) return s;
                    const nextTabs = reorderTabs(s.tabs, cur.tabId, targetIdx);
                    return nextTabs === s.tabs ? s : { ...s, tabs: nextTabs };
                  })
                );
                scheduleCacheRefresh();
              }
            }
          }
          if (cur.hover !== null || cur.inStage) {
            const wasInStage = cur.inStage;
            const updated: ActiveDragState = {
              ...cur,
              inStage: false,
              hover: null,
            };
            dragStateRef.current = updated;
            setActiveDrag((prev) =>
              prev && prev.kind === "tab"
                ? { ...prev, inStage: false, hover: null }
                : prev
            );
            if (wasInStage) {
              scheduleCacheRefresh();
            }
          }
          return;
        }

        // Only dock-split if session has at least one other tab to split with
        const sess = sessionsRef.current.find((s) => s.id === cur.sessionId);
        if (!sess || sess.tabs.length <= 1) return;
        if (!cur.inStage) {
          const entered: ActiveDragState = { ...cur, inStage: true };
          dragStateRef.current = entered;
          setActiveDrag((prev) =>
            prev && prev.kind === "tab" ? { ...prev, inStage: true } : prev
          );
          if (cur.tabId === sess.activeTabId) {
            // Re-measure once after React swaps displayedTab to previewTabId so cached slot bounds
            // reflect the destination tab's real [data-slot-pane-id] elements.
            dragLayoutCacheRef.current = null;
            if (rafId === null) {
              rafId = window.requestAnimationFrame(stepMove);
            }
            return;
          }
        }
        const activeCur = dragStateRef.current;
        if (!activeCur || activeCur.kind !== "tab") return;
        const nextHover = resolveHoverTarget(activeCur, latestX, latestY);
        const same =
          activeCur.hover?.kind === nextHover?.kind &&
          (nextHover?.kind !== "pane" ||
            (activeCur.hover?.kind === "pane" &&
              activeCur.hover.targetPaneId === nextHover.targetPaneId &&
              activeCur.hover.zone === nextHover.zone &&
              activeCur.hover.targetTabId === nextHover.targetTabId));
        if (!same) {
          const updated: ActiveDragState = { ...activeCur, hover: nextHover };
          dragStateRef.current = updated;
          setActiveDrag((prev) =>
            prev && prev.kind === "tab" ? { ...prev, hover: nextHover } : prev
          );
        }
      };

      const onResize = () => {
        dragLayoutCacheRef.current = null;
      };

      const cleanup = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (cacheRefreshRafId !== null) {
          window.cancelAnimationFrame(cacheRefreshRafId);
          cacheRefreshRafId = null;
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("blur", onCancel);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("keydown", onKeyDown, true);
        dragLayoutCacheRef.current = null;
        resetDragGhostPosition();
      };

      const onCancel = () => {
        cleanup();
        suppressNextTabClickRef.current = false;
        dragStateRef.current = null;
        setActiveDrag(null);
      };

      const onVisibilityChange = () => {
        if (document.visibilityState === "hidden") {
          onCancel();
        }
      };

      const onKeyDown = (ke: KeyboardEvent) => {
        if (ke.key === "Escape") {
          ke.preventDefault();
          ke.stopPropagation();
          onCancel();
        }
      };

      const onMove = (me: PointerEvent) => {
        latestX = me.clientX;
        latestY = me.clientY;
        if (!started) {
          if (Math.hypot(latestX - startX, latestY - startY) < 6) return;
          started = true;
          suppressNextTabClickRef.current = true;
          setTabPopover(null);
          const sess = sessionsRef.current.find(
            (s) => s.id === activeSessionIdRef.current
          );
          if (!sess) {
            cleanup();
            suppressNextTabClickRef.current = false;
            return;
          }
          const idx = sess.tabs.findIndex((t) => t.id === tab.id);
          const fallbackTab =
            sess.activeTabId !== tab.id
              ? sess.tabs.find((t) => t.id === sess.activeTabId)
              : sess.tabs.filter((t) => t.id !== tab.id)[Math.max(0, idx - 1)] ??
                sess.tabs.find((t) => t.id !== tab.id);
          const idInfo = displayedTabIdentitiesRef.current.get(tab.id);
          measureDragLayoutCache();
          const nextDrag: ActiveDragState = {
            kind: "tab",
            sessionId: sess.id,
            tabId: tab.id,
            label: idInfo?.label ?? tab.title,
            icon: idInfo?.icon ?? "terminal",
            previewTabId: fallbackTab?.id ?? tab.id,
            inStage: false,
            hover: null,
          };
          dragStateRef.current = nextDrag;
          setActiveDrag(nextDrag);
        }
        updateDragGhostPosition(latestX, latestY);
        if (rafId === null) {
          rafId = window.requestAnimationFrame(stepMove);
        }
      };

      const onUp = () => {
        const cur = dragStateRef.current;
        cleanup();
        dragStateRef.current = null;
        setActiveDrag(null);
        if (started) {
          window.setTimeout(() => {
            suppressNextTabClickRef.current = false;
          }, 80);
        }
        if (
          cur &&
          cur.kind === "tab" &&
          cur.hover?.kind === "pane" &&
          cur.hover.zone !== "center"
        ) {
          handleMergeTabIntoTab(
            cur.tabId,
            cur.hover.targetTabId,
            cur.hover.targetPaneId,
            cur.hover.zone
          );
        }
      };

      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("resize", onResize, { passive: true });
      window.addEventListener("blur", onCancel);
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("keydown", onKeyDown, true);
    },
    [
      resolveHoverTarget,
      handleMergeTabIntoTab,
      measureDragLayoutCache,
      updateDragGhostPosition,
      resetDragGhostPosition,
    ]
  );

  // Hold-anywhere (480ms) main shell pane drag starter + scoped pane perimeter horizon glow
  const handlePaneLongPressStart = useCallback(
    (paneId: string, clientX: number, clientY: number) => {
      const sess = sessionsRef.current.find(
        (s) => s.id === activeSessionIdRef.current
      );
      if (!sess) return;
      const srcTab = sess.tabs.find((t) =>
        collectLeafIds(t.root).includes(paneId)
      );
      if (!srcTab) return;

      const cache = measureDragLayoutCache();
      const tabsRect = tabsContainerRef.current?.getBoundingClientRect();
      const ind = tabIndicatorRef.current;
      const streakCenterX = tabsRect
        ? tabsRect.left + ind.left + ind.width / 2
        : clientX;
      const layerLeft = cache.layerRect?.left ?? 0;
      const layerW = Math.max(1, cache.layerRect?.width ?? window.innerWidth);
      const originStreakX = streakCenterX - layerLeft;
      const originStreakPct = Math.max(
        6,
        Math.min(94, (originStreakX / layerW) * 100)
      );

      const idInfo = displayedTabIdentitiesRef.current.get(srcTab.id);
      const initialDrag: ActiveDragState = {
        kind: "pane",
        sessionId: sess.id,
        sourceTabId: srcTab.id,
        paneId,
        label: idInfo?.label ?? srcTab.title,
        icon: idInfo?.icon ?? "terminal",
        originStreakX,
        originStreakPct,
        hover: null,
      };
      dragStateRef.current = initialDrag;
      updateDragGhostPosition(clientX, clientY);
      setTabPopover(null);
      setActiveDrag(initialDrag);
      announceDrag(
        "Pane drag armed — drop on a pane edge to split, center to swap, Float button to float, or top bar for new tab"
      );

      let latestX = clientX;
      let latestY = clientY;
      let rafId: number | null = null;
      let sawPointerMove = false;
      let finished = false;

      const stepMove = () => {
        rafId = null;
        const cur = dragStateRef.current;
        if (!cur || cur.kind !== "pane") return;
        const nextHover = resolveHoverTarget(cur, latestX, latestY);
        const same =
          cur.hover?.kind === nextHover?.kind &&
          (nextHover?.kind === "float-btn" ||
            nextHover === null ||
            (nextHover.kind === "tab-bar" &&
              cur.hover?.kind === "tab-bar" &&
              cur.hover.insertIndex === nextHover.insertIndex) ||
            (nextHover.kind === "pane" &&
              cur.hover?.kind === "pane" &&
              cur.hover.targetPaneId === nextHover.targetPaneId &&
              cur.hover.zone === nextHover.zone));
        if (!same) {
          const updated: ActiveDragState = { ...cur, hover: nextHover };
          dragStateRef.current = updated;
          setActiveDrag(updated);
        }
      };

      const scheduleStep = () => {
        if (rafId === null) {
          rafId = window.requestAnimationFrame(stepMove);
        }
      };

      const onResize = () => {
        dragLayoutCacheRef.current = null;
      };

      const cleanup = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("mousemove", onMouseMoveFallback);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("mouseup", onUp, true);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("blur", onCancel);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("keydown", onKeyDown, true);
        dragLayoutCacheRef.current = null;
        resetDragGhostPosition();
      };

      const onCancel = () => {
        if (finished) return;
        finished = true;
        cleanup();
        dragStateRef.current = null;
        setActiveDrag(null);
      };

      const onVisibilityChange = () => {
        if (document.visibilityState === "hidden") {
          onCancel();
        }
      };

      const onKeyDown = (ke: KeyboardEvent) => {
        if (ke.key === "Escape") {
          ke.preventDefault();
          ke.stopPropagation();
          onCancel();
        }
      };

      const onPointerMove = (pe: PointerEvent) => {
        sawPointerMove = true;
        latestX = pe.clientX;
        latestY = pe.clientY;
        updateDragGhostPosition(latestX, latestY);
        scheduleStep();
      };

      const onMouseMoveFallback = (me: MouseEvent) => {
        if (sawPointerMove) return;
        latestX = me.clientX;
        latestY = me.clientY;
        updateDragGhostPosition(latestX, latestY);
        scheduleStep();
      };

      const onUp = (ue: Event) => {
        if (finished) return;
        finished = true;
        ue.preventDefault();
        ue.stopPropagation();
        const cur = dragStateRef.current;
        cleanup();
        dragStateRef.current = null;
        setActiveDrag(null);
        if (!cur || cur.kind !== "pane" || !cur.hover) return;
        if (cur.hover.kind === "pane") {
          handleSwapOrMovePane(
            cur.sourceTabId,
            cur.paneId,
            cur.hover.targetPaneId,
            cur.hover.zone
          );
        } else if (cur.hover.kind === "tab-bar") {
          handleExtractPaneToTab(
            cur.sourceTabId,
            cur.paneId,
            cur.hover.insertIndex
          );
        } else if (cur.hover.kind === "float-btn") {
          handlePromotePaneToFloat(cur.sourceTabId, cur.paneId);
        }
      };

      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("mousemove", onMouseMoveFallback, {
        passive: true,
      });
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("mouseup", onUp, true);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("resize", onResize, { passive: true });
      window.addEventListener("blur", onCancel);
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("keydown", onKeyDown, true);
    },
    [
      announceDrag,
      measureDragLayoutCache,
      updateDragGhostPosition,
      resetDragGhostPosition,
      resolveHoverTarget,
      handleSwapOrMovePane,
      handleExtractPaneToTab,
      handlePromotePaneToFloat,
    ]
  );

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
      const currentSess = sessionsRef.current.find(
        (s) => s.id === activeSession.id
      );
      const closingTab = currentSess?.tabs.find((t) => t.id === tabId);
      if (closingTab) {
        for (const leafId of collectLeafIds(closingTab.root)) {
          void ptyKill(leafId);
        }
      }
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

      const sess = sessionsRef.current.find((s) => s.id === sessionId);
      if (!sess) return;
      const pin = sess.floatingPin ?? "center";
      const startSize = sess.floatingSize ?? getDefaultFloatingSize(pin);
      const startX = e.clientX;
      const startY = e.clientY;
      const scale = pin === "center" ? 2 : 1;
      const dirX = corner === "ne" || corner === "se" ? 1 : -1;
      const dirY = corner === "sw" || corner === "se" ? 1 : -1;

      setIsFloatingResizing(true);

      let resizeRafId: number | null = null;
      let latestClientX = startX;
      let latestClientY = startY;

      const flushResize = () => {
        resizeRafId = null;
        const dxPct =
          ((latestClientX - startX) / stageRect.width) * 100 * scale * dirX;
        const dyPct =
          ((latestClientY - startY) / stageRect.height) * 100 * scale * dirY;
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

      const onMove = (ev: PointerEvent) => {
        latestClientX = ev.clientX;
        latestClientY = ev.clientY;
        if (resizeRafId === null) {
          resizeRafId = window.requestAnimationFrame(flushResize);
        }
      };

      const onUp = () => {
        if (resizeRafId !== null) {
          window.cancelAnimationFrame(resizeRafId);
          resizeRafId = null;
        }
        setIsFloatingResizing(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };

      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    []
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
    const layer = activeSessionLayerRef.current;
    const floatPaneId = activeSession.floatingPaneId;
    if (!layer || !floatPaneId || !activeSession.floatingVisible) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      const inFloatChrome = Boolean(
        floatingPaneRef.current && target && floatingPaneRef.current.contains(target)
      );
      const inFloatPane = Boolean(
        target?.closest(`[data-pane-id="${floatPaneId}"]`)
      );
      if (!inFloatChrome && !inFloatPane) return;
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
    layer.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => {
      layer.removeEventListener("wheel", onWheel, { capture: true });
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

  const dockPreviewBox = useMemo(() => {
    if (!activeDrag || activeDrag.hover?.kind !== "pane") return null;
    const { rect, zone } = activeDrag.hover;
    let left = rect.left;
    let top = rect.top;
    let width = rect.width;
    let height = rect.height;
    if (zone === "left") {
      width = Math.round(rect.width * 0.5);
    } else if (zone === "right") {
      const halfW = Math.round(rect.width * 0.5);
      left = rect.left + halfW;
      width = Math.max(0, rect.width - halfW);
    } else if (zone === "top") {
      height = Math.round(rect.height * 0.5);
    } else if (zone === "bottom") {
      const halfH = Math.round(rect.height * 0.5);
      top = rect.top + halfH;
      height = Math.max(0, rect.height - halfH);
    }
    const actionLabel =
      zone === "center"
        ? `Swap · ${activeDrag.label}`
        : activeDrag.kind === "tab"
          ? `Split ${zone[0].toUpperCase()}${zone.slice(1)} · ${activeDrag.label}`
          : `Move ${zone[0].toUpperCase()}${zone.slice(1)} · ${activeDrag.label}`;
    return { left, top, width, height, zone, actionLabel };
  }, [activeDrag]);

  const panePerimeterBox = useMemo(() => {
    if (
      activeDrag?.kind !== "pane" ||
      activeDrag.sessionId !== activeSession.id ||
      activeDrag.sourceTabId !== displayedTab.id
    ) {
      return null;
    }
    const leaves = collectLeafIds(displayedTab.root);
    const isSubPane = leaves.length > 1;
    const slot = isSubPane ? slotRects[activeDrag.paneId] : undefined;
    if (isSubPane && slot && slot.width > 0 && slot.height > 0) {
      const touchesTop = slot.top <= 4;
      const overlapsStreak =
        touchesTop &&
        activeDrag.originStreakX >= slot.left &&
        activeDrag.originStreakX <= slot.left + slot.width;
      const originPct = overlapsStreak
        ? Math.max(
            8,
            Math.min(
              92,
              ((activeDrag.originStreakX - slot.left) / slot.width) * 100
            )
          )
        : 50;
      return {
        isSubPane: true,
        style: {
          left: `${slot.left}px`,
          top: `${slot.top}px`,
          width: `${slot.width}px`,
          height: `${slot.height}px`,
          "--streak-origin-pct": `${originPct.toFixed(2)}%`,
        } as React.CSSProperties,
      };
    }
    return {
      isSubPane: false,
      style: {
        left: "0px",
        top: "0px",
        width: "100%",
        height: "100%",
        "--streak-origin-pct": `${activeDrag.originStreakPct.toFixed(2)}%`,
      } as React.CSSProperties,
    };
  }, [
    activeDrag,
    activeSession.id,
    displayedTab.id,
    displayedTab.root,
    slotRects,
  ]);

  const popoverTab = tabPopover
    ? activeSession.tabs.find((t) => t.id === tabPopover.tabId) ?? null
    : null;
  const popoverTabIndex = popoverTab
    ? activeSession.tabs.findIndex((t) => t.id === popoverTab.id)
    : -1;
  const popoverTabIdentity = popoverTab
    ? displayedTabIdentities.get(popoverTab.id) ?? null
    : null;

  return (
    <div
      className={`app-shell${activeDrag ? " is-dragging-layout" : ""}${
        activeDrag?.kind === "pane" ? " is-pane-drag-armed" : ""
      }`}
    >
      {config.ambient_gradient && (
        <div className="ambient-backdrop" aria-hidden="true" />
      )}
      <header
        ref={topbarRef}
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
            className={`topbar-tabs${
              activeDrag?.kind === "pane" &&
              activeDrag.hover?.kind === "tab-bar"
                ? " is-drop-target"
                : ""
            }`}
            role="tablist"
            aria-label="Terminal tabs"
          >
            {activeSession.tabs.map((tab) => {
              const isTabActive = tab.id === activeTab.id;
              const showCloseAlways = activeSession.tabs.length > 1;
              const isEditing = editingTabId === tab.id;
              const splitCount = collectLeafIds(tab.root).length;
              const identity = displayedTabIdentities.get(tab.id);
              const tabLabel = identity?.label ?? tab.title;
              const tabIcon = identity?.icon ?? "terminal";
              const cwdPrefix = identity?.cwdPrefix ?? "";
              const fullCwd = identity?.fullCwd ?? "";
              const isBeingDragged =
                activeDrag?.kind === "tab" && activeDrag.tabId === tab.id;

              const openTabPopoverAt = (
                x: number,
                y: number,
                triggerEl?: HTMLElement | null
              ) => {
                setTabPopover({
                  tabId: tab.id,
                  x,
                  y,
                  triggerEl: triggerEl ?? null,
                });
              };

              return (
                <div
                  key={tab.id}
                  className={`tab-pill${isTabActive ? " is-active" : ""}${
                    showCloseAlways ? " has-multi" : ""
                  }${isBeingDragged ? " is-dragging" : ""}`}
                >
                  <div className="tab-pill-body">
                    {isEditing ? (
                      <div className="tab-pill-trigger is-editing">
                        <button
                          type="button"
                          className="tab-pill-glyph tab-pill-glyph-btn"
                          title="Choose tab icon"
                          aria-label={`Choose icon for ${tabLabel}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            const r = e.currentTarget.getBoundingClientRect();
                            openTabPopoverAt(r.left, r.bottom + 6);
                          }}
                        >
                          {renderTabIconGlyph(tabIcon)}
                        </button>
                        <input
                          ref={renameInputRef}
                          type="text"
                          className="tab-pill-rename-input"
                          value={editingTabDraft}
                          maxLength={48}
                          placeholder="Auto (clear to reset)"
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
                        title={
                          fullCwd
                            ? `${tabLabel} (${fullCwd}) · Drag to reorder or split · Double-click to rename · Right-click for icon`
                            : `${tabLabel} · Drag to reorder or split · Double-click to rename · Right-click for icon`
                        }
                        onPointerDown={(e) => handleTabPointerDown(e, tab)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          openTabPopoverAt(e.clientX, e.clientY, e.currentTarget);
                        }}
                        onClick={(e) => {
                          if (suppressNextTabClickRef.current) return;
                          if (e.detail >= 2) return;
                          // Clicking directly on the active tab's icon chip opens the icon picker
                          const targetEl = e.target as HTMLElement | null;
                          if (
                            isTabActive &&
                            targetEl?.closest(".tab-pill-glyph")
                          ) {
                            const r = targetEl
                              .closest(".tab-pill-glyph")!
                              .getBoundingClientRect();
                            openTabPopoverAt(r.left, r.bottom + 6, e.currentTarget);
                            return;
                          }
                          setTabPopover(null);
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
                          } else if (e.altKey && e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            const r = e.currentTarget.getBoundingClientRect();
                            openTabPopoverAt(r.left, r.bottom + 6, e.currentTarget);
                          }
                        }}
                      >
                        <span
                          className={`tab-pill-glyph${
                            isTabActive ? " is-clickable" : ""
                          }`}
                          title={isTabActive ? "Click to change icon" : undefined}
                          aria-hidden="true"
                        >
                          {renderTabIconGlyph(tabIcon)}
                        </span>
                        <span className="tab-pill-label">{tabLabel}</span>
                        {cwdPrefix && (
                          <span className="tab-pill-cwd" aria-hidden="true">
                            {cwdPrefix}
                          </span>
                        )}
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
                      aria-label={`Close ${tabLabel}`}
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
            {activeDrag?.kind === "pane" &&
              activeDrag.hover?.kind === "tab-bar" && (
                <span
                  className="topbar-tab-insert-marker"
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${activeDrag.hover.indicatorLeft}px, 0, 0)`,
                  }}
                />
              )}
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
              ref={floatBtnRef}
              type="button"
              className={`topbar-util-btn${
                activeSession.floatingVisible ? " is-active" : ""
              }${
                activeDrag?.kind === "pane" &&
                activeDrag.hover?.kind === "float-btn"
                  ? " is-drop-hot"
                  : ""
              }`}
              title="Floating pane (Alt+F · Drop held pane here to float)"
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
          const visibleTabForSess = isSessionActive
            ? displayedTab
            : sess.tabs.find((t) => t.id === sess.activeTabId) ?? sess.tabs[0];
          const visibleLeaves = collectLeafIds(visibleTabForSess.root);
          const visibleLeafSet = new Set(visibleLeaves);
          const isSplit = visibleLeaves.length > 1;

          // Unified flat deterministically sorted pool of every pane in this session (including
          // floatingPaneId) so moving panes across tabs, nesting splits, or promoting/swapping with
          // Float NEVER unmounts TerminalPane or restarts its PTY/xterm buffer.
          const allSessionPaneIds = Array.from(
            new Set([
              ...sess.tabs.flatMap((t) => collectLeafIds(t.root)),
              ...(sess.floatingPaneId ? [sess.floatingPaneId] : []),
            ])
          ).sort();

          const renderSplitSkeleton = (node: SplitNode): React.ReactNode => {
            if (node.type === "leaf") {
              return (
                <div
                  key={node.paneId}
                  className="pane-layout-slot"
                  data-slot-pane-id={node.paneId}
                />
              );
            }
            const firstFlex =
              typeof node.ratio === "number" ? node.ratio : 0.5;
            const secondFlex = Math.max(0.1, 1 - firstFlex);
            return (
              <div
                key={node.id}
                className={`split-branch ${
                  node.direction === "horizontal"
                    ? "is-horizontal"
                    : "is-vertical"
                }`}
              >
                <div className="split-slot-wrap" style={{ flex: firstFlex }}>
                  {renderSplitSkeleton(node.first)}
                </div>
                <div className="split-divider" aria-hidden="true" />
                <div className="split-slot-wrap" style={{ flex: secondFlex }}>
                  {renderSplitSkeleton(node.second)}
                </div>
              </div>
            );
          };

          return (
            <div
              key={sess.id}
              ref={isSessionActive ? activeSessionLayerRef : undefined}
              className="session-layer"
              style={{ display: isSessionActive ? "flex" : "none" }}
            >
              <div
                ref={isSessionActive ? activeGridRef : undefined}
                className={`tab-pane-grid${isSplit ? " is-split-grid" : ""}`}
              >
                {renderSplitSkeleton(visibleTabForSess.root)}
              </div>

              {allSessionPaneIds.map((paneId) => {
                const isFloatingPane = sess.floatingPaneId === paneId;
                const isPaneVisible =
                  isSessionActive &&
                  (isFloatingPane
                    ? Boolean(sess.floatingVisible)
                    : visibleLeafSet.has(paneId));
                const isPaneActive =
                  isPaneVisible &&
                  (isFloatingPane
                    ? Boolean(sess.floatingVisible && floatingFocused)
                    : paneId === visibleTabForSess.activePaneId &&
                      !(sess.floatingVisible && floatingFocused));
                const slot = isPaneVisible ? slotRects[paneId] : undefined;
                const layoutStyle: React.CSSProperties = !isPaneVisible
                  ? { display: "none" }
                  : slot && slot.width > 0 && slot.height > 0
                    ? {
                        position: "absolute",
                        left: `${slot.left}px`,
                        top: `${slot.top}px`,
                        width: `${slot.width}px`,
                        height: `${slot.height}px`,
                        ...(isFloatingPane
                          ? {
                              zIndex: "calc(var(--z-floating, 20) + 1)",
                              borderBottomLeftRadius: "var(--radius-lg)",
                              borderBottomRightRadius: "var(--radius-lg)",
                              overflow: "hidden",
                            }
                          : {}),
                      }
                    : !isFloatingPane && !isSplit
                      ? {
                          position: "absolute",
                          left: "0px",
                          top: "0px",
                          width: "100%",
                          height: "100%",
                        }
                      : {
                          position: "absolute",
                          left: "0px",
                          top: "0px",
                          width: "100%",
                          height: "100%",
                          visibility: "hidden",
                        };
                const isDraggingSource =
                  activeDrag?.kind === "pane" && activeDrag.paneId === paneId;

                return (
                  <TerminalPane
                    key={paneId}
                    paneId={paneId}
                    config={config}
                    isActive={isPaneActive}
                    isVisible={isPaneVisible}
                    isSplit={!isFloatingPane && isSplit}
                    isDraggingSource={isDraggingSource}
                    layoutStyle={layoutStyle}
                    onFocus={
                      isFloatingPane
                        ? handleFocusFloatingPane
                        : handleFocusSplitPane
                    }
                    onCommandEntered={handleCommandEntered}
                    onOpenContextMenu={handleOpenContextMenu}
                    onTitleChange={handlePaneTitleChange}
                    onPaneLongPressStart={
                      isFloatingPane ? undefined : handlePaneLongPressStart
                    }
                    initialCwd={
                      isFloatingPane
                        ? sess.paneCwds?.[paneId] ??
                          sess.paneCwds?.[activeTab.activePaneId] ??
                          null
                        : sess.paneCwds?.[paneId] ?? null
                    }
                  />
                );
              })}

              {isSessionActive && panePerimeterBox && (
                <div
                  className={`pane-perimeter-horizon is-armed${
                    panePerimeterBox.isSubPane ? " is-subpane" : " is-stage"
                  }`}
                  style={panePerimeterBox.style}
                  aria-hidden="true"
                >
                  <span className="perimeter-glow-edge is-top" />
                  <span className="perimeter-glow-edge is-left" />
                  <span className="perimeter-glow-edge is-right" />
                  <span className="perimeter-glow-edge is-bottom" />
                  <span className="perimeter-beam perimeter-top" />
                  <span className="perimeter-beam perimeter-left" />
                  <span className="perimeter-beam perimeter-right" />
                  <span className="perimeter-beam perimeter-bottom-left" />
                  <span className="perimeter-beam perimeter-bottom-right" />
                </div>
              )}

              {isSessionActive && dockPreviewBox && (
                <div
                  className={`dock-drop-preview is-zone-${dockPreviewBox.zone}`}
                  style={{
                    transform: `translate3d(${dockPreviewBox.left}px, ${dockPreviewBox.top}px, 0)`,
                    width: `${dockPreviewBox.width}px`,
                    height: `${dockPreviewBox.height}px`,
                  }}
                  aria-hidden="true"
                >
                  <span className="dock-drop-preview-label">
                    {dockPreviewBox.actionLabel}
                  </span>
                </div>
              )}

              {sess.floatingPaneId &&
                (() => {
                  const fPin = sess.floatingPin ?? "center";
                  const fSize =
                    sess.floatingSize ?? getDefaultFloatingSize(fPin);
                  const floatSlot = isSessionActive
                    ? slotRects[sess.floatingPaneId]
                    : undefined;
                  return (
                    <>
                      <section
                        ref={isSessionActive ? floatingPaneRef : undefined}
                        data-pin={fPin}
                        style={{ width: `${fSize.w}%`, height: `${fSize.h}%` }}
                        className={`floating-pane-window${
                          isSessionActive && sess.floatingVisible
                            ? " is-open"
                            : ""
                        }${isFloatingResizing ? " is-resizing" : ""}`}
                        aria-label="Floating scratchpad terminal"
                        aria-hidden={!(isSessionActive && sess.floatingVisible)}
                        onTransitionEnd={
                          isSessionActive ? measureSlotRects : undefined
                        }
                        onAnimationEnd={
                          isSessionActive ? measureSlotRects : undefined
                        }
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
                        <div
                          ref={
                            isSessionActive ? activeFloatingBodyRef : undefined
                          }
                          className="floating-pane-body"
                          data-floating-slot-id={sess.floatingPaneId}
                        />
                        {(["nw", "ne"] as const).map((corner) => (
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
                      {isSessionActive &&
                        sess.floatingVisible &&
                        floatSlot &&
                        floatSlot.width > 0 &&
                        floatSlot.height > 0 && (
                          <>
                            <div
                              className="floating-resize-handle is-sw"
                              style={{
                                left: `${floatSlot.left}px`,
                                top: `${floatSlot.top + floatSlot.height - 14}px`,
                                bottom: "auto",
                                zIndex: "calc(var(--z-floating, 20) + 2)",
                              }}
                              onPointerDown={(e) =>
                                handleFloatingResizeStart(e, sess.id, "sw")
                              }
                              aria-hidden="true"
                            />
                            <div
                              className="floating-resize-handle is-se"
                              style={{
                                left: `${floatSlot.left + floatSlot.width - 14}px`,
                                top: `${floatSlot.top + floatSlot.height - 14}px`,
                                right: "auto",
                                bottom: "auto",
                                zIndex: "calc(var(--z-floating, 20) + 2)",
                              }}
                              onPointerDown={(e) =>
                                handleFloatingResizeStart(e, sess.id, "se")
                              }
                              aria-hidden="true"
                            />
                          </>
                        )}
                    </>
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
        <div className="sr-only" role="status" aria-live="polite">
          {dragAnnouncement}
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

      <div
        ref={dragGhostRef}
        className={`drag-ghost-pill${activeDrag ? " is-visible" : ""}${
          activeDrag?.kind === "pane" ? " is-pane-ghost" : ""
        }`}
        aria-hidden="true"
      >
        {activeDrag && (
          <>
            <span className="drag-ghost-icon">
              {renderTabIconGlyph(activeDrag.icon, 12, "drag-ghost-svg")}
            </span>
            <span className="drag-ghost-label">{activeDrag.label}</span>
            {activeDrag.hover?.kind === "pane" && (
              <span className="drag-ghost-hint">
                {activeDrag.hover.zone === "center"
                  ? "Swap"
                  : `Split ${activeDrag.hover.zone}`}
              </span>
            )}
            {activeDrag.hover?.kind === "tab-bar" && (
              <span className="drag-ghost-hint">New Tab</span>
            )}
            {activeDrag.hover?.kind === "float-btn" && (
              <span className="drag-ghost-hint">Float</span>
            )}
          </>
        )}
      </div>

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
            const targetSess = sessionsRef.current.find((s) => s.id === id);
            if (targetSess) {
              const paneIds = new Set(
                targetSess.tabs.flatMap((t) => collectLeafIds(t.root))
              );
              if (targetSess.floatingPaneId) {
                paneIds.add(targetSess.floatingPaneId);
              }
              for (const pid of paneIds) {
                void ptyKill(pid);
              }
            }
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
          isSplit={collectLeafIds(activeTab.root).length > 1}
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
          onSwapWithNextPane={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            handleSwapWithNextPane(paneId);
          }}
          onMovePaneToNewTab={() => {
            const { paneId } = contextMenu;
            setContextMenu(null);
            handleExtractPaneToTab(activeTab.id, paneId);
          }}
          onMovePaneToFloat={
            contextMenu.paneId !== activeSession.floatingPaneId
              ? () => {
                  const { paneId } = contextMenu;
                  setContextMenu(null);
                  const srcTab = activeSession.tabs.find((t) =>
                    collectLeafIds(t.root).includes(paneId)
                  );
                  if (srcTab) {
                    handlePromotePaneToFloat(srcTab.id, paneId);
                  }
                }
              : undefined
          }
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
      {tabPopover && popoverTab && (
        <TabIdentityPopover
          anchorX={tabPopover.x}
          anchorY={tabPopover.y}
          tabLabel={popoverTabIdentity?.label ?? popoverTab.title}
          detectedLabel={popoverTabIdentity?.detectedLabel ?? null}
          selectedIcon={popoverTab.icon ?? "auto"}
          hasCustomOverrides={Boolean(
            popoverTab.customTitle ||
              (popoverTab.icon && popoverTab.icon !== "auto")
          )}
          canMergeIntoActive={
            activeSession.tabs.length > 1 && popoverTab.id !== activeTab.id
          }
          canMoveLeft={popoverTabIndex > 0}
          canMoveRight={
            popoverTabIndex >= 0 &&
            popoverTabIndex < activeSession.tabs.length - 1
          }
          onSelectIcon={(icon, keepOpen) =>
            handleSetTabIcon(popoverTab.id, icon, keepOpen)
          }
          onRename={() => startTabRename(popoverTab)}
          onResetAuto={() => handleResetTabIdentity(popoverTab.id)}
          onMergeSplitRight={() => {
            setTabPopover(null);
            handleMergeTabIntoTab(
              popoverTab.id,
              activeTab.id,
              activeTab.activePaneId,
              "right"
            );
          }}
          onMergeSplitDown={() => {
            setTabPopover(null);
            handleMergeTabIntoTab(
              popoverTab.id,
              activeTab.id,
              activeTab.activePaneId,
              "bottom"
            );
          }}
          onMoveLeft={() => {
            handleMoveTabByDelta(popoverTab.id, -1);
            setTabPopover(null);
          }}
          onMoveRight={() => {
            handleMoveTabByDelta(popoverTab.id, 1);
            setTabPopover(null);
          }}
          onClose={(restoreTriggerFocus) => {
            const trigger = tabPopover.triggerEl;
            setTabPopover(null);
            if (restoreTriggerFocus && trigger && trigger.isConnected) {
              trigger.focus();
            } else {
              focusActiveTerminal();
            }
          }}
        />
      )}
    </div>
  );
};
