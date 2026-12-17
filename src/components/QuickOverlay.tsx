import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CornerDownLeft,
  History,
  Layers,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import type { TerminalSession } from "../types";

export interface HistoryOverlayProps {
  mode: "history";
  sessionCommands: string[];
  diskHistory: string[];
  onRunCommand: (cmd: string) => void;
  onInsertCommand: (cmd: string) => void;
  onClose: () => void;
}

export interface SessionsOverlayProps {
  mode: "sessions";
  sessions: TerminalSession[];
  activeSessionId: string;
  homeDir?: string | null;
  onSelectSession: (id: string) => void;
  onCreateSession: (name: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, name: string) => void;
  onClose: () => void;
}

export interface ZoxideOverlayProps {
  mode: "zoxide" | "dirs";
  dirs: string[];
  onJumpDir: (dir: string) => void;
  onInsertDir: (dir: string) => void;
  onClose: () => void;
}

export interface FilesOverlayProps {
  mode: "files";
  files: string[];
  onInsertFile: (file: string) => void;
  onClose: () => void;
}

type QuickOverlayProps =
  | HistoryOverlayProps
  | SessionsOverlayProps
  | ZoxideOverlayProps
  | FilesOverlayProps;

interface OverlayRow {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  isCurrent?: boolean;
  isCreate?: boolean;
  sessionId?: string;
}

export const QuickOverlay: React.FC<QuickOverlayProps> = (props) => {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRenameRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrollViaKeyboardRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number }>({ x: -1, y: -1 });

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (editingSessionId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editingSessionId]);

  const startRename = (sessionId: string, currentName: string) => {
    cancelRenameRef.current = false;
    setEditingSessionId(sessionId);
    setEditingName(currentName);
  };

  const commitRename = () => {
    if (props.mode === "sessions" && editingSessionId) {
      const trimmed = editingName.trim();
      if (trimmed) {
        props.onRenameSession(editingSessionId, trimmed);
      }
    }
    setEditingSessionId(null);
    setEditingName("");
    inputRef.current?.focus();
  };

  const cancelRename = () => {
    cancelRenameRef.current = true;
    setEditingSessionId(null);
    setEditingName("");
    inputRef.current?.focus();
  };

  const rows: OverlayRow[] = useMemo(() => {
    const trimmed = query.trim();
    const needle = trimmed.toLowerCase();

    if (props.mode === "files") {
      const seen = new Set<string>();
      const matched: OverlayRow[] = [];
      for (const file of props.files) {
        const clean = file.trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        if (needle && !clean.toLowerCase().includes(needle)) continue;
        matched.push({
          id: `file-${matched.length}`,
          title: clean,
        });
        if (matched.length >= 100) break;
      }
      return matched;
    }

    if (props.mode === "zoxide" || props.mode === "dirs") {
      const seen = new Set<string>();
      const matched: OverlayRow[] = [];
      for (const dir of props.dirs) {
        const clean = dir.trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        if (needle && !clean.toLowerCase().includes(needle)) continue;
        matched.push({
          id: `zox-${matched.length}`,
          title: clean,
        });
        if (matched.length >= 80) break;
      }
      return matched;
    }

    if (props.mode === "history") {
      const sessionSet = new Set(props.sessionCommands);
      const seen = new Set<string>();
      const merged: OverlayRow[] = [];

      for (const cmd of [...props.sessionCommands, ...props.diskHistory]) {
        const clean = cmd.trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        if (needle && !clean.toLowerCase().includes(needle)) continue;
        merged.push({
          id: `hist-${merged.length}`,
          title: clean,
          badge: sessionSet.has(clean) ? "In session" : undefined,
        });
        if (merged.length >= 250) break;
      }
      return merged;
    }

    if (props.mode !== "sessions") return [];

    const filtered: OverlayRow[] = props.sessions
      .filter((s) => !needle || s.name.toLowerCase().includes(needle))
      .map((s) => {
        const countLeaves = (node: typeof s.tabs[number]["root"]): number =>
          node.type === "leaf"
            ? 1
            : countLeaves(node.first) + countLeaves(node.second);
        const paneCount = s.tabs.reduce((acc, t) => acc + countLeaves(t.root), 0);
        const tabLabel = s.tabs.length === 1 ? "1 tab" : `${s.tabs.length} tabs`;
        const paneLabel = paneCount === 1 ? "1 pane" : `${paneCount} panes`;
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0];
        const rawDir =
          (activeTab ? s.paneCwds?.[activeTab.activePaneId] : undefined) ??
          Object.values(s.paneCwds ?? {}).find((d) => Boolean(d));
        let dirLabel = "";
        if (rawDir) {
          const normHome = props.homeDir?.replace(/[\\/]+$/, "");
          if (normHome && rawDir.startsWith(normHome)) {
            const rest = rawDir.slice(normHome.length);
            dirLabel = rest ? `~${rest.replace(/\\/g, "/")}` : "~";
          } else {
            dirLabel = rawDir;
          }
        }
        return {
          id: `sess-${s.id}`,
          sessionId: s.id,
          title: s.name,
          subtitle: dirLabel
            ? `${tabLabel} · ${paneLabel} · ${dirLabel}`
            : `${tabLabel} · ${paneLabel}`,
          isCurrent: s.id === props.activeSessionId,
        };
      });

    const exactExists = props.sessions.some(
      (s) => s.name.toLowerCase() === needle
    );

    if (trimmed && !exactExists) {
      filtered.push({
        id: "sess-create-named",
        title: `Create session "${trimmed}"`,
        subtitle: "Start a clean shell workspace",
        isCreate: true,
      });
    } else if (!trimmed) {
      const nextNum = props.sessions.length + 1;
      filtered.push({
        id: "sess-create-auto",
        title: `New session (workspace-${nextNum})`,
        subtitle: "Open an isolated tab group",
        isCreate: true,
      });
    }

    return filtered;
  }, [props, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, props.mode]);

  useEffect(() => {
    if (!scrollViaKeyboardRef.current) return;
    scrollViaKeyboardRef.current = false;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-row-index="${activeIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const executeRow = (row: OverlayRow | undefined, viaTabKey: boolean) => {
    if (!row) return;
    if (props.mode === "files") {
      props.onInsertFile(row.title);
      return;
    }

    if (props.mode === "zoxide" || props.mode === "dirs") {
      if (viaTabKey) {
        props.onInsertDir(row.title);
      } else {
        props.onJumpDir(row.title);
      }
      return;
    }

    if (props.mode === "history") {
      if (viaTabKey) {
        props.onInsertCommand(row.title);
      } else {
        props.onRunCommand(row.title);
      }
      return;
    }

    if (viaTabKey) {
      if (!row.isCreate) {
        setQuery(row.title);
      }
      return;
    }

    if (props.mode !== "sessions") return;

    if (row.isCreate) {
      const trimmed = query.trim();
      const name = trimmed || `workspace-${props.sessions.length + 1}`;
      props.onCreateSession(name);
    } else if (row.sessionId) {
      props.onSelectSession(row.sessionId);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingSessionId !== null) return;

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (rows.length > 0) {
        scrollViaKeyboardRef.current = true;
        setActiveIndex((prev) => (prev + 1) % rows.length);
      }
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length > 0) {
        scrollViaKeyboardRef.current = true;
        setActiveIndex((prev) => (prev - 1 + rows.length) % rows.length);
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      executeRow(rows[activeIndex], false);
      return;
    }

    if (e.key === "Tab") {
      e.preventDefault();
      executeRow(rows[activeIndex], true);
    }
  };

  const isHistory = props.mode === "history";
  const isZoxide = props.mode === "zoxide";
  const isDirs = props.mode === "dirs";
  const isFiles = props.mode === "files";
  const dialogLabel = isHistory
    ? "Command history"
    : isZoxide
      ? "Recent directories (zoxide)..."
      : isDirs
        ? "Browse all directories..."
        : isFiles
          ? "Find file..."
          : "Sessions";
  const activeRowId = rows[activeIndex]?.id;

  return (
    <div
      className="modal-backdrop overlay-top-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          props.onClose();
        }
      }}
    >
      <div
        className="quick-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={dialogLabel}
        onKeyDown={handleKeyDown}
      >
        <div className="quick-search-bar">
          <Search
            size={17}
            className="quick-search-icon"
            aria-hidden="true"
          />
          <label htmlFor="quick-overlay-input" className="sr-only">
            {isHistory
              ? "Search command history"
              : isZoxide
                ? "Recent directories (zoxide)..."
                : isDirs
                  ? "Browse all directories..."
                  : isFiles
                    ? "Find file..."
                    : "Search or create a session"}
          </label>
          <input
            ref={inputRef}
            id="quick-overlay-input"
            name="quick_search"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="quick-overlay-listbox"
            aria-activedescendant={activeRowId}
            autoComplete="off"
            spellCheck={false}
            className="quick-search-input"
            placeholder={
              isHistory
                ? "git status -sb"
                : "production-ssh"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd className="keycap" aria-hidden="true">
            Esc
          </kbd>
        </div>

        <div className="quick-section-header">
          <span>
            {isHistory ? "Recent commands" : "Workspaces"}
          </span>
          <span className="quick-count">{rows.length}</span>
        </div>

        <div
          ref={listRef}
          id="quick-overlay-listbox"
          role="listbox"
          aria-label={dialogLabel}
          className="quick-list-card"
        >
          {rows.length === 0 ? (
            <div className="quick-empty">
              <p className="quick-empty-title">
                {query.trim()
                  ? `No matches for "${query.trim()}"`
                  : "No command history yet"}
              </p>
              <p className="quick-empty-sub">
                {query.trim()
                  ? "Try a shorter keyword or clear the search filter."
                  : "Commands you execute in your shell appear here automatically."}
              </p>
              {query.trim() && (
                <button
                  type="button"
                  className="secondary-pill-btn"
                  onClick={() => {
                    setQuery("");
                    inputRef.current?.focus();
                  }}
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            rows.map((row, idx) => {
              const selected = idx === activeIndex;
              return (
                <div
                  key={row.id}
                  id={row.id}
                  role="option"
                  aria-selected={selected}
                  data-row-index={idx}
                  className={`quick-row${selected ? " is-selected" : ""}`}
                  onMouseMove={(e) => {
                    if (
                      e.clientX === lastPointerRef.current.x &&
                      e.clientY === lastPointerRef.current.y
                    ) {
                      return;
                    }
                    lastPointerRef.current = { x: e.clientX, y: e.clientY };
                    if (!selected) {
                      setActiveIndex(idx);
                    }
                  }}
                  onClick={() => executeRow(row, false)}
                >
                  <div className="quick-row-lead">
                    <span className="quick-row-icon" aria-hidden="true">
                      {isHistory ? (
                        <History size={16} />
                      ) : row.isCreate ? (
                        <Plus size={16} />
                      ) : (
                        <Layers size={16} />
                      )}
                    </span>
                    <div className="quick-row-text">
                      {props.mode === "sessions" &&
                      row.sessionId &&
                      editingSessionId === row.sessionId ? (
                        <input
                          ref={renameInputRef}
                          type="text"
                          className="quick-rename-input"
                          aria-label={`Rename session ${row.title}`}
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.stopPropagation();
                              commitRename();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelRename();
                            }
                          }}
                          onBlur={() => {
                            if (cancelRenameRef.current) {
                              cancelRenameRef.current = false;
                              return;
                            }
                            commitRename();
                          }}
                        />
                      ) : (
                        <span
                          className={`quick-row-title${
                            isHistory ? " is-mono" : ""
                          }`}
                          title={row.title}
                          onDoubleClick={
                            props.mode === "sessions" &&
                            !row.isCreate &&
                            row.sessionId
                              ? (e) => {
                                  e.stopPropagation();
                                  startRename(row.sessionId!, row.title);
                                }
                              : undefined
                          }
                        >
                          {row.title}
                        </span>
                      )}
                      {row.subtitle && (
                        <span className="quick-row-subtitle">
                          {row.subtitle}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="quick-row-trail">
                    {row.badge && (
                      <span className="quick-tag">{row.badge}</span>
                    )}
                    {row.isCurrent && (
                      <span className="quick-tag is-accent">
                        <Check size={13} aria-hidden="true" />
                        Active
                      </span>
                    )}
                    {props.mode === "sessions" &&
                      !row.isCreate &&
                      row.sessionId && (
                        <button
                          type="button"
                          className="quick-rename-btn"
                          aria-label={`Rename session ${row.title}`}
                          title="Rename session"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (row.sessionId) {
                              startRename(row.sessionId, row.title);
                            }
                          }}
                        >
                          <Pencil size={15} aria-hidden="true" />
                        </button>
                      )}
                    {props.mode === "sessions" &&
                      !row.isCreate &&
                      !row.isCurrent &&
                      props.sessions.length > 1 &&
                      row.sessionId && (
                        <button
                          type="button"
                          className="quick-delete-btn"
                          aria-label={`Delete session ${row.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (row.sessionId) {
                              props.onDeleteSession(row.sessionId);
                            }
                          }}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      )}
                    {selected && (
                      <CornerDownLeft
                        size={15}
                        className="quick-enter-hint"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <footer className="quick-footer">
          <span className="quick-footer-item">
            <kbd className="keycap">↑</kbd>
            <kbd className="keycap">↓</kbd>
            <span>Navigate</span>
          </span>
          <span className="quick-footer-item">
            <kbd className="keycap">Enter</kbd>
            <span>{isHistory ? "Run" : "Switch"}</span>
          </span>
          <span className="quick-footer-item">
            <kbd className="keycap">Tab</kbd>
            <span>{isHistory ? "Insert" : "Autocomplete"}</span>
          </span>
        </footer>
      </div>
    </div>
  );
};
