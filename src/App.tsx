import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppWindow,
  Columns2,
  Layers,
  Lock,
  Minus,
  Plus,
  Settings,
  Sparkles,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { AiCommandBar } from "./components/AiCommandBar";
import { OnboardingModal } from "./components/OnboardingModal";
import { QuickOverlay } from "./components/QuickOverlay";
import { SettingsModal } from "./components/SettingsModal";
import {
  TerminalPane,
  focusRegisteredTerminal,
  writeToRegisteredTerminal,
} from "./components/TerminalPane";
import {
  isTauriRuntime,
  listenPtyExit,
  listenPtyOutput,
  listDirs,
  listFiles,
  loadConfig,
  loadHistory,
  loadSessionsJson,
  loadZoxideDirs,
  ptyKill,
  ptyWrite,
  saveConfig,
  saveSessionsJson,
} from "./tauriBridge";
import { DEFAULT_CONFIG } from "./themes";
import type {
  ActiveModal,
  AppConfig,
  SettingsSection,
  SplitDirection,
  SplitNode,
  TerminalSession,
  TerminalTab,
} from "./types";

let idSeq = 1;
function nextId(prefix: string): string {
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

function isValidSplitNode(node: unknown): node is SplitNode {
  if (!node || typeof node !== "object") return false;
  const candidate = node as Record<string, unknown>;
  if (candidate.type === "leaf") {
    return typeof candidate.paneId === "string" && candidate.paneId.length > 0;
  }
  if (candidate.type === "split") {
    return (
      typeof candidate.id === "string" &&
      candidate.id.length > 0 &&
      (candidate.direction === "horizontal" ||
        candidate.direction === "vertical") &&
      isValidSplitNode(candidate.first) &&
      isValidSplitNode(candidate.second)
    );
  }
  return false;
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

function parseSavedSessions(
  raw: string
): { sessions: TerminalSession[]; activeSessionId: string } | null {
  try {
    const parsed = JSON.parse(raw) as {
      sessions?: unknown;
      activeSessionId?: unknown;
    };
    if (!parsed || !Array.isArray(parsed.sessions) || parsed.sessions.length === 0) {
      return null;
    }

    const validSessions: TerminalSession[] = [];
    for (const item of parsed.sessions) {
      if (!item || typeof item !== "object") return null;
      const s = item as Partial<TerminalSession>;
      if (
        typeof s.id !== "string" ||
        !s.id ||
        typeof s.name !== "string" ||
        !s.name.trim() ||
        !Array.isArray(s.tabs) ||
        s.tabs.length === 0
      ) {
        return null;
      }

      const validTabs: TerminalTab[] = [];
      for (const tabItem of s.tabs) {
        if (!tabItem || typeof tabItem !== "object") continue;
        const t = tabItem as Partial<TerminalTab>;
        if (
          typeof t.id !== "string" ||
          !t.id ||
          typeof t.title !== "string" ||
          !isValidSplitNode(t.root)
        ) {
          continue;
        }
        const leafIds = collectLeafIds(t.root);
        if (leafIds.length === 0) continue;
        const activePaneId =
          typeof t.activePaneId === "string" && leafIds.includes(t.activePaneId)
            ? t.activePaneId
            : leafIds[0];
        bumpIdSeqFromId(t.id);
        bumpIdSeqFromNode(t.root);
        validTabs.push({
          id: t.id,
          title: t.title,
          root: t.root,
          activePaneId,
        });
      }

      if (validTabs.length === 0) return null;

      bumpIdSeqFromId(s.id);
      const activeTabId =
        typeof s.activeTabId === "string" &&
        validTabs.some((t) => t.id === s.activeTabId)
          ? s.activeTabId
          : validTabs[0].id;

      validSessions.push({
        id: s.id,
        name: s.name.trim(),
        tabs: validTabs,
        activeTabId,
        floatingPaneId: null,
        floatingVisible: false,
        createdAt: typeof s.createdAt === "number" ? s.createdAt : Date.now(),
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

function collectLeafIds(node: SplitNode): string[] {
  if (node.type === "leaf") return [node.paneId];
  return [...collectLeafIds(node.first), ...collectLeafIds(node.second)];
}

function splitLeaf(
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

function removeLeaf(node: SplitNode, targetPaneId: string): SplitNode | null {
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

function createTab(indexLabel: number): TerminalTab {
  const paneId = nextId("pane");
  return {
    id: nextId("tab"),
    title: `Shell ${indexLabel}`,
    root: { type: "leaf", paneId },
    activePaneId: paneId,
  };
}

function createSession(name: string): TerminalSession {
  const firstTab = createTab(1);
  return {
    id: nextId("session"),
    name,
    tabs: [firstTab],
    activeTabId: firstTab.id,
    floatingPaneId: null,
    floatingVisible: false,
    createdAt: Date.now(),
  };
}

export const App: React.FC = () => {
  const initialSession = useMemo(() => createSession("main"), []);
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">(
    "idle"
  );
  const [sessions, setSessions] = useState<TerminalSession[]>([initialSession]);
  const [activeSessionId, setActiveSessionId] = useState<string>(
    initialSession.id
  );
  const [floatingFocused, setFloatingFocused] = useState(false);
  const [locked, setLocked] = useState(false);
  const [keyMode, setKeyMode] = useState<"normal" | "pane" | "tab">("normal");
  const [activeModal, setActiveModal] = useState<ActiveModal>("none");
  const [settingsInitialSection, setSettingsInitialSection] =
    useState<SettingsSection>("appearance");
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [aiBarOpen, setAiBarOpen] = useState(false);
  const [diskHistory, setDiskHistory] = useState<string[]>([]);
  const [zoxideDirs, setZoxideDirs] = useState<string[]>([]);
  const [allDirs, setAllDirs] = useState<string[]>([]);
  const [filesList, setFilesList] = useState<string[]>([]);
  const [sessionCommands, setSessionCommands] = useState<string[]>([]);

  const saveTimerRef = useRef<number | null>(null);
  const sessionsHydratedRef = useRef(false);
  const sessionsSaveTimerRef = useRef<number | null>(null);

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
        focusRegisteredTerminal(id);
      });
    },
    [targetPaneId]
  );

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
    });
    void loadHistory().then((items) => {
      setDiskHistory(items);
    });
    void loadSessionsJson()
      .then((raw) => {
        if (!raw) return;
        const restored = parseSavedSessions(raw);
        if (restored) {
          setSessions(restored.sessions);
          setActiveSessionId(restored.activeSessionId);
        }
      })
      .finally(() => {
        sessionsHydratedRef.current = true;
      });
  }, []);

  // Debounce-save sessions whenever sessions or activeSessionId change
  useEffect(() => {
    if (!sessionsHydratedRef.current) return;
    if (sessionsSaveTimerRef.current !== null) {
      window.clearTimeout(sessionsSaveTimerRef.current);
    }
    sessionsSaveTimerRef.current = window.setTimeout(() => {
      sessionsSaveTimerRef.current = null;
      void saveSessionsJson(JSON.stringify({ sessions, activeSessionId }));
    }, 250);
    return () => {
      if (sessionsSaveTimerRef.current !== null) {
        window.clearTimeout(sessionsSaveTimerRef.current);
        sessionsSaveTimerRef.current = null;
      }
    };
  }, [sessions, activeSessionId]);

  const handleRenameSession = useCallback(
    (sessionId: string, newName: string) => {
      const trimmed = newName.trim();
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
        "--color-accent-soft",
        `${config.accent_override}29`
      );
    } else {
      root.style.removeProperty("--color-accent");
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
          };
        }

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
          if (prev.length === 1 && isTauriRuntime()) {
            void getCurrentWindow().close();
            return sess;
          }
          const freshTab = createTab(1);
          return {
            ...sess,
            tabs: [freshTab],
            activeTabId: freshTab.id,
          };
        }

        const activeStillExists = nextTabs.some(
          (t) => t.id === sess.activeTabId
        );
        return {
          ...sess,
          tabs: nextTabs,
          activeTabId: activeStillExists ? sess.activeTabId : nextTabs[0].id,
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
    setSessionCommands((prev) => [
      clean,
      ...prev.filter((item) => item !== clean),
    ]);
  }, []);

  const handleUpdateConfig = useCallback((patch: Partial<AppConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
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
      return next;
    });
  }, []);

  // Actions
  const handleNewTab = useCallback(() => {
    let createdPaneId = "";
    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== activeSession.id) return sess;
        const newTab = createTab(sess.tabs.length + 1);
        createdPaneId = newTab.activePaneId;
        return {
          ...sess,
          tabs: [...sess.tabs, newTab],
          activeTabId: newTab.id,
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
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== activeSession.id) return sess;
          if (sess.tabs.length <= 1) {
            const fresh = createTab(1);
            return {
              ...sess,
              tabs: [fresh],
              activeTabId: fresh.id,
            };
          }
          const idx = sess.tabs.findIndex((t) => t.id === tabId);
          const remaining = sess.tabs.filter((t) => t.id !== tabId);
          const nextActiveId =
            sess.activeTabId === tabId
              ? remaining[Math.max(0, idx - 1)].id
              : sess.activeTabId;
          return {
            ...sess,
            tabs: remaining,
            activeTabId: nextActiveId,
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
          return {
            ...sess,
            tabs: sess.tabs.map((tab) => {
              if (tab.id !== sess.activeTabId) return tab;
              const newPaneId = nextId("pane");
              createdPaneId = newPaneId;
              return {
                ...tab,
                root: splitLeaf(tab.root, tab.activePaneId, newPaneId, direction),
                activePaneId: newPaneId,
              };
            }),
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
    void loadHistory().then((items) => setDiskHistory(items));
    setAiBarOpen(false);
    setActiveModal((prev) => (prev === "history" ? "none" : "history"));
  }, []);

  const handleOpenZoxide = useCallback(() => {
    void loadZoxideDirs().then((dirs) => setZoxideDirs(dirs));
    setAiBarOpen(false);
    setActiveModal((prev) => (prev === "zoxide" ? "none" : "zoxide"));
  }, []);

  const handleOpenDirs = useCallback(() => {
    void listDirs().then((dirs) => setAllDirs(dirs));
    setAiBarOpen(false);
    setActiveModal((prev) => (prev === "dirs" ? "none" : "dirs"));
  }, []);

  const handleOpenFiles = useCallback(() => {
    void listFiles().then((files) => setFilesList(files));
    setAiBarOpen(false);
    setActiveModal((prev) => (prev === "files" ? "none" : "files"));
  }, []);

  const handleSendToActivePane = useCallback(
    (text: string, execute: boolean) => {
      const clean = text.replace(/\r\n/g, "\n").replace(/[\r\n]+$/, "");
      const body = clean.includes("\n") ? `\x1b[200~${clean}\x1b[201~` : clean;
      const payload = execute ? `${body}\r` : body;
      void ptyWrite(targetPaneId, payload);
      if (execute) {
        recordSessionCommand(clean);
      }
      setActiveModal("none");
      setAiBarOpen(false);
      focusActiveTerminal(targetPaneId);
    },
    [targetPaneId, recordSessionCommand, focusActiveTerminal]
  );

  // Capture-phase keyboard shortcut router
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ctrl+G always toggles Lock Mode
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.code === "KeyG" || e.key.toLowerCase() === "g")
      ) {
        e.preventDefault();
        e.stopPropagation();
        setLocked((prev) => {
          const next = !prev;
          if (next) {
            setActiveModal("none");
            setAiBarOpen(false);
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

      // Ctrl+P: enter Pane chord mode; Ctrl+Shift+T: enter Tab chord mode (Ctrl+T passes natively to fzf)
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
        if (!e.shiftKey && (e.code === "KeyT" || e.key.toLowerCase() === "t")) {
          e.preventDefault();
          e.stopPropagation();
          handleOpenFiles();
          return;
        }
        if (e.shiftKey && (e.code === "KeyT" || e.key.toLowerCase() === "t")) {
          e.preventDefault();
          e.stopPropagation();
          setKeyMode("tab");
          return;
        }
      }

      // Ctrl+R: History overlay
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.code === "KeyR" || e.key.toLowerCase() === "r")
      ) {
        e.preventDefault();
        e.stopPropagation();
        handleOpenHistory();
        return;
      }

      // Ctrl+O: Sessions overlay
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.code === "KeyO" || e.key.toLowerCase() === "o")
      ) {
        e.preventDefault();
        e.stopPropagation();
        setAiBarOpen(false);
        setActiveModal((prev) => (prev === "sessions" ? "none" : "sessions"));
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
        const code = e.code;
        const key = e.key;

        if (code === "Comma" || key === ",") {
          e.preventDefault();
          e.stopPropagation();
          setAiBarOpen(false);
          setSettingsInitialSection("appearance");
          setActiveModal((prev) => (prev === "settings" ? "none" : "settings"));
          return;
        }

        if (key === "?" || (code === "Slash" && e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          setAiBarOpen(false);
          setSettingsInitialSection("shortcuts");
          setActiveModal("settings");
          return;
        }

        if (code === "KeyT" || key.toLowerCase() === "t") {
          e.preventDefault();
          e.stopPropagation();
          setActiveModal("none");
          handleNewTab();
          return;
        }

        if (code === "KeyN" || key.toLowerCase() === "n") {
          e.preventDefault();
          e.stopPropagation();
          setActiveModal("none");
          handleSplit(e.shiftKey);
          return;
        }

        if (code === "KeyW" || key.toLowerCase() === "w") {
          e.preventDefault();
          e.stopPropagation();
          handleCloseActivePane();
          return;
        }

        if (code === "KeyH" || key.toLowerCase() === "h") {
          e.preventDefault();
          e.stopPropagation();
          handleCyclePaneFocus(-1);
          return;
        }

        if (code === "KeyL" || key.toLowerCase() === "l") {
          e.preventDefault();
          e.stopPropagation();
          handleCyclePaneFocus(1);
          return;
        }

        if (activeModal === "none" && !aiBarOpen && key === "ArrowLeft") {
          e.preventDefault();
          e.stopPropagation();
          handleCycleTab(-1);
          return;
        }

        if (activeModal === "none" && !aiBarOpen && key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          handleCycleTab(1);
          return;
        }

        if (code === "KeyF" || key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          setActiveModal("none");
          handleToggleFloating();
          return;
        }

        if (code === "KeyZ" || key.toLowerCase() === "z") {
          e.preventDefault();
          e.stopPropagation();
          handleOpenZoxide();
          return;
        }

        if (code === "KeyC" || key.toLowerCase() === "c") {
          e.preventDefault();
          e.stopPropagation();
          handleOpenDirs();
          return;
        }

        if (code === "KeyA" || key.toLowerCase() === "a") {
          e.preventDefault();
          e.stopPropagation();
          setActiveModal("none");
          setAiBarOpen((prev) => {
            const next = !prev;
            if (!next) {
              focusActiveTerminal();
            }
            return next;
          });
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [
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

  const handleWindowClose = useCallback(() => {
    if (isTauriRuntime()) {
      void getCurrentWindow().close();
    }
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
            title="Sessions (Ctrl+O)"
            aria-label={`Session ${activeSession.name}, open sessions (Ctrl+O)`}
            onClick={() => {
              setAiBarOpen(false);
              setActiveModal((prev) =>
                prev === "sessions" ? "none" : "sessions"
              );
            }}
          >
            <Layers size={13} aria-hidden="true" />
            <span className="topbar-session-name">{activeSession.name}</span>
          </button>

          <span className="topbar-divider" aria-hidden="true" />

          <div
            className="topbar-tabs"
            role="tablist"
            aria-label="Terminal tabs"
          >
            {activeSession.tabs.map((tab) => {
              const isTabActive = tab.id === activeTab.id;
              const showCloseAlways = activeSession.tabs.length > 1;
              return (
                <div
                  key={tab.id}
                  className={`tab-pill${isTabActive ? " is-active" : ""}${
                    showCloseAlways ? " has-multi" : ""
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isTabActive}
                    className="tab-pill-trigger"
                    title={tab.title}
                    onClick={() => {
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
                  >
                    <Terminal
                      size={12}
                      className="tab-pill-icon"
                      aria-hidden="true"
                    />
                    <span className="tab-pill-label">{tab.title}</span>
                    {collectLeafIds(tab.root).length > 1 && (
                      <span
                        className="tab-split-count"
                        aria-label={`${collectLeafIds(tab.root).length} split panes`}
                      >
                        {collectLeafIds(tab.root).length}
                      </span>
                    )}
                  </button>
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
              );
            })}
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

          <button
            type="button"
            className="topbar-util-btn"
            title="Split pane (Alt+N · Shift+Click to flip axis)"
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
            className={`topbar-util-btn${aiBarOpen ? " is-active" : ""}`}
            title="AI Command Bar (Alt+A)"
            onClick={() => {
              setActiveModal("none");
              setAiBarOpen((prev) => !prev);
            }}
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
              title="Close"
              aria-label="Close window"
              onClick={handleWindowClose}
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
                        onFocus={() => {
                          setFloatingFocused(false);
                          if (tab.activePaneId !== node.paneId) {
                            setSessions((prev) =>
                              prev.map((s) =>
                                s.id !== sess.id
                                  ? s
                                  : {
                                      ...s,
                                      tabs: s.tabs.map((t) =>
                                        t.id !== tab.id
                                          ? t
                                          : { ...t, activePaneId: node.paneId }
                                      ),
                                    }
                              )
                            );
                          }
                        }}
                        onCommandEntered={recordSessionCommand}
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

              {sess.floatingPaneId && (
                <section
                  className={`floating-pane-window${
                    isSessionActive && sess.floatingVisible ? " is-open" : ""
                  }`}
                  aria-label="Floating scratchpad terminal"
                  aria-hidden={!(isSessionActive && sess.floatingVisible)}
                  onMouseDown={() => {
                    if (!floatingFocused) setFloatingFocused(true);
                  }}
                >
                  <header className="floating-pane-header">
                    <div className="floating-pane-title">
                      <AppWindow size={13} aria-hidden="true" />
                      <span>Floating Scratchpad</span>
                      <span className="floating-pane-hint">Alt+F</span>
                    </div>
                    <div className="floating-pane-actions">
                      <button
                        type="button"
                        className="floating-win-btn"
                        aria-label="Minimize floating pane"
                        title="Minimize (Alt+F)"
                        onClick={handleToggleFloating}
                      >
                        <Minus size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="floating-win-btn is-close"
                        aria-label="Close floating pane"
                        title="Close pane (Alt+W)"
                        onClick={handleCloseFloating}
                      >
                        <X size={14} aria-hidden="true" />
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
                      onFocus={() => setFloatingFocused(true)}
                      onCommandEntered={recordSessionCommand}
                    />
                  </div>
                </section>
              )}
            </div>
          );
        })}

        {aiBarOpen && (
          <AiCommandBar
            backend={config.ai_backend}
            ollamaModel={config.ollama_model}
            onChangeBackend={(nextBackend) =>
              handleUpdateConfig({ ai_backend: nextBackend })
            }
            onInsertText={(text) => handleSendToActivePane(text, false)}
            onRunText={(text) => handleSendToActivePane(text, true)}
            onClose={() => {
              setAiBarOpen(false);
              focusActiveTerminal();
            }}
          />
        )}
        {keyMode !== "normal" && (
          <div className="keymode-pill" role="status" aria-live="polite">
            <span className="keymode-badge">{keyMode.toUpperCase()}</span>
            <span className="keymode-hints">
              {keyMode === "pane"
                ? "n/r right · d down · x close · w float · h/l focus · Esc"
                : "n new · x close · h/l switch · 1-9 jump · Esc"}
            </span>
          </div>
        )}
      </main>

      {activeModal === "settings" && (
        <SettingsModal
          config={config}
          saveStatus={saveStatus}
          initialSection={settingsInitialSection}
          onUpdateConfig={handleUpdateConfig}
          onOpenOnboarding={() => {
            setActiveModal("none");
            setShowOnboarding(true);
          }}
          onClose={() => {
            setActiveModal("none");
            focusActiveTerminal();
          }}
        />
      )}

      {showOnboarding && (
        <OnboardingModal
          onInstallCommands={(cmd) => handleSendToActivePane(cmd, true)}
          onComplete={() => {
            setShowOnboarding(false);
            if (!config.onboarding_completed) {
              handleUpdateConfig({ onboarding_completed: true });
            }
            focusActiveTerminal();
          }}
        />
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
            const escaped = dir.replace(/(["\\$`])/g, "\\$1");
            handleSendToActivePane(`cd "${escaped}"`, true);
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
            const escaped = dir.replace(/(["\\$`])/g, "\\$1");
            handleSendToActivePane(`cd "${escaped}"`, true);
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
    </div>
  );
};
