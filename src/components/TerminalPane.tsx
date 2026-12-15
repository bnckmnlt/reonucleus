import React, { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { resolveTerminalFontFamily, THEME_PRESETS } from "../themes";
import {
  ptyResize,
  ptySpawn,
  ptyWrite,
  saveClipboardImage,
} from "../tauriBridge";
import type { AppConfig } from "../types";

const terminalRegistry = new Map<
  string,
  { term: Terminal; fit: FitAddon; search: SearchAddon }
>();

export function searchTerminal(
  id: string,
  query: string,
  direction: "next" | "prev",
  opts: { caseSensitive: boolean; regex: boolean }
): boolean {
  const entry = terminalRegistry.get(id);
  if (!entry) return false;
  if (!query) {
    entry.search.clearDecorations();
    return false;
  }
  try {
    const searchOpts = {
      caseSensitive: opts.caseSensitive,
      regex: opts.regex,
      incremental: false,
      decorations: {
        matchBackground: "rgba(95, 161, 243, 0.28)",
        matchBorder: "rgba(95, 161, 243, 0.55)",
        matchOverviewRuler: "#5fa1f3",
        activeMatchBackground: "rgba(245, 158, 11, 0.55)",
        activeMatchBorder: "#f59e0b",
        activeMatchColorOverviewRuler: "#f59e0b",
      },
    };
    return direction === "prev"
      ? entry.search.findPrevious(query, searchOpts)
      : entry.search.findNext(query, searchOpts);
  } catch {
    return false;
  }
}

export function clearTerminalSearch(id: string): void {
  const entry = terminalRegistry.get(id);
  entry?.search.clearDecorations();
}

export function writeToRegisteredTerminal(id: string, data: string): void {
  const entry = terminalRegistry.get(id);
  if (entry) {
    entry.term.write(data);
  }
}

export function focusRegisteredTerminal(id: string): void {
  const entry = terminalRegistry.get(id);
  if (entry) {
    try {
      entry.fit.fit();
    } catch {
      // Ignore fit errors when hidden
    }
    entry.term.focus();
  }
}

interface TerminalPaneProps {
  paneId: string;
  config: AppConfig;
  isActive: boolean;
  isVisible: boolean;
  isSplit: boolean;
  onFocus: () => void;
  onCommandEntered: (cmd: string) => void;
  restoreCmd?: string | null;
  onRunRestoreCmd?: (cmd: string) => void;
  onDismissRestoreCmd?: () => void;
}

async function pasteImageBlob(paneId: string, blob: Blob): Promise<boolean> {
  try {
    const buf = await blob.arrayBuffer();
    const bytes = Array.from(new Uint8Array(buf));
    const path = await saveClipboardImage(bytes);
    if (!path) return false;
    const formatted = path.includes(" ") ? `"${path}"` : path;
    void ptyWrite(paneId, formatted);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeBracketedPaste(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\x1b\[201~/g, "")
    .replace(/\x9b201~/g, "");
}

async function pasteFromClipboard(paneId: string): Promise<void> {
  if (typeof navigator.clipboard?.read === "function") {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await item.getType(imgType);
          if (await pasteImageBlob(paneId, blob)) {
            return;
          }
        }
      }
    } catch {
      // Fall through to text clipboard read
    }
  }

  try {
    const text = await navigator.clipboard.readText();
    if (!text) return;
    const sanitized = sanitizeBracketedPaste(text)
      .replace(/[\r\n]+$/, "")
      .replace(/\r/g, "");
    if (!sanitized) return;
    void ptyWrite(paneId, `\x1b[200~${sanitized}\x1b[201~`);
  } catch {
    // Ignore clipboard permission errors
  }
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  paneId,
  config,
  isActive,
  isVisible,
  isSplit,
  onFocus,
  onCommandEntered,
  restoreCmd,
  onRunRestoreCmd,
  onDismissRestoreCmd,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const spawnedRef = useRef(false);
  const lastSizeRef = useRef<{ rows: number; cols: number }>({ rows: 0, cols: 0 });
  const lineBufferRef = useRef("");
  const onFocusRef = useRef(onFocus);
  const onCommandEnteredRef = useRef(onCommandEntered);
  const shellRef = useRef(config.shell);

  onFocusRef.current = onFocus;
  onCommandEnteredRef.current = onCommandEntered;
  shellRef.current = config.shell;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const presetTheme =
      THEME_PRESETS[config.preset]?.xterm ?? THEME_PRESETS.obsidian_glass.xterm;

    const term = new Terminal({
      allowTransparency: true,
      minimumContrastRatio: 4.5,
      cursorBlink: true,
      cursorStyle: config.cursor_style,
      cursorInactiveStyle: "none",
      fontSize: config.font_size,
      fontFamily: resolveTerminalFontFamily(config.font_family),
      lineHeight: 1.24,
      letterSpacing: 0,
      scrollback: 5000,
      macOptionIsMeta: true,
      theme: presetTheme,
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.open(host);

    terminalRegistry.set(paneId, { term, fit: fitAddon, search: searchAddon });

    const syncFitAndSpawnOrResize = () => {
      if (!host.isConnected || host.clientWidth < 20 || host.clientHeight < 20) {
        return;
      }
      try {
        fitAddon.fit();
      } catch {
        return;
      }
      const rows = Math.max(2, term.rows);
      const cols = Math.max(10, term.cols);

      if (!spawnedRef.current) {
        spawnedRef.current = true;
        lastSizeRef.current = { rows, cols };
        void ptySpawn(paneId, rows, cols, shellRef.current);
      } else if (
        lastSizeRef.current.rows !== rows ||
        lastSizeRef.current.cols !== cols
      ) {
        lastSizeRef.current = { rows, cols };
        void ptyResize(paneId, rows, cols);
      }
    };

    const rafId = window.requestAnimationFrame(() => {
      syncFitAndSpawnOrResize();
      if (isActive && isVisible) {
        term.focus();
      }
    });

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const key = e.key.toLowerCase();
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && key === "c") {
        if (term.hasSelection()) {
          void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
          return false;
        }
        return true;
      }
      if (e.ctrlKey && !e.altKey && !e.metaKey && key === "v") {
        void pasteFromClipboard(paneId);
        return false;
      }
      return true;
    });

    const handleDomPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void pasteImageBlob(paneId, file);
            return;
          }
        }
      }
    };
    host.addEventListener("paste", handleDomPaste);

    const dataDisposable = term.onData((data) => {
      void ptyWrite(paneId, data);

      if (!data.startsWith("\x1b")) {
        for (const ch of data) {
          if (ch === "\r" || ch === "\n") {
            const submitted = lineBufferRef.current.trim();
            if (submitted.length > 0) {
              onCommandEnteredRef.current(submitted);
            }
            lineBufferRef.current = "";
          } else if (ch === "\x7f" || ch === "\b") {
            lineBufferRef.current = lineBufferRef.current.slice(0, -1);
          } else if (ch === "\x03" || ch === "\x15") {
            lineBufferRef.current = "";
          } else if (ch >= " ") {
            lineBufferRef.current += ch;
          }
        }
      }
    });

    const textarea = host.querySelector("textarea");
    const handleTextareaFocus = () => {
      onFocusRef.current();
    };
    textarea?.addEventListener("focus", handleTextareaFocus);

    let resizeRafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeRafId !== null) {
        window.cancelAnimationFrame(resizeRafId);
      }
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = null;
        syncFitAndSpawnOrResize();
      });
    });
    observer.observe(host);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (resizeRafId !== null) {
        window.cancelAnimationFrame(resizeRafId);
      }
      observer.disconnect();
      host.removeEventListener("paste", handleDomPaste);
      textarea?.removeEventListener("focus", handleTextareaFocus);
      dataDisposable.dispose();
      terminalRegistry.delete(paneId);
      term.dispose();
      spawnedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId]);

  useEffect(() => {
    const entry = terminalRegistry.get(paneId);
    const host = hostRef.current;
    if (!entry) return;

    const presetTheme =
      THEME_PRESETS[config.preset]?.xterm ?? THEME_PRESETS.obsidian_glass.xterm;
    entry.term.options.theme = presetTheme;
    entry.term.options.fontSize = config.font_size;
    entry.term.options.fontFamily = resolveTerminalFontFamily(config.font_family);
    entry.term.options.cursorStyle = config.cursor_style;

    if (isVisible && host && host.clientWidth >= 20 && host.clientHeight >= 20) {
      const id = window.requestAnimationFrame(() => {
        try {
          entry.fit.fit();
          const rows = Math.max(2, entry.term.rows);
          const cols = Math.max(10, entry.term.cols);
          if (!spawnedRef.current) {
            spawnedRef.current = true;
            lastSizeRef.current = { rows, cols };
            void ptySpawn(paneId, rows, cols, config.shell);
          } else if (
            lastSizeRef.current.rows !== rows ||
            lastSizeRef.current.cols !== cols
          ) {
            lastSizeRef.current = { rows, cols };
            void ptyResize(paneId, rows, cols);
          }
        } catch {
          // Ignore transient layout measurements
        }
      });
      return () => window.cancelAnimationFrame(id);
    }
  }, [
    paneId,
    config.preset,
    config.font_size,
    config.font_family,
    config.cursor_style,
    config.padding,
    config.shell,
    isVisible,
  ]);

  useEffect(() => {
    if (isActive && isVisible) {
      const entry = terminalRegistry.get(paneId);
      if (entry) {
        const id = window.requestAnimationFrame(() => {
          entry.term.focus();
        });
        return () => window.cancelAnimationFrame(id);
      }
    }
  }, [paneId, isActive, isVisible]);

  return (
    <div
      className={`terminal-pane${isSplit ? " is-split" : ""}${
        isSplit && isActive ? " is-active-split" : ""
      }`}
      onMouseDown={() => {
        if (!isActive) {
          onFocus();
        }
      }}
      data-pane-id={paneId}
    >
      {restoreCmd && (
        <div className="pane-restore-bar" role="region" aria-label="Previous command">
          <span className="pane-restore-label">Previous:</span>
          <code className="pane-restore-cmd" title={restoreCmd}>
            {restoreCmd}
          </code>
          <div className="pane-restore-actions">
            <button
              type="button"
              className="pane-restore-btn is-primary"
              onClick={() => onRunRestoreCmd?.(restoreCmd)}
            >
              Run
            </button>
            <button
              type="button"
              className="pane-restore-btn"
              onClick={() => {
                const safeInsert = sanitizeBracketedPaste(restoreCmd)
                  .replace(/[\r\n]+$/, "")
                  .replace(/\r/g, "");
                if (safeInsert) {
                  void ptyWrite(paneId, `\x1b[200~${safeInsert}\x1b[201~`);
                }
                onDismissRestoreCmd?.();
                terminalRegistry.get(paneId)?.term.focus();
              }}
            >
              Insert
            </button>
            <button
              type="button"
              className="pane-restore-btn is-dismiss"
              aria-label="Dismiss previous command"
              title="Dismiss"
              onClick={() => onDismissRestoreCmd?.()}
            >
              ×
            </button>
          </div>
        </div>
      )}
      <div
        className="terminal-pane-body"
        style={{ padding: `${config.padding}px` }}
      >
        <div
          ref={hostRef}
          className="terminal-xterm-host"
          onContextMenu={(e) => {
            e.preventDefault();
            const entry = terminalRegistry.get(paneId);
            if (entry?.term.hasSelection()) {
              void navigator.clipboard
                .writeText(entry.term.getSelection())
                .catch(() => {});
              entry.term.clearSelection();
            } else {
              void pasteFromClipboard(paneId);
            }
          }}
        />
      </div>
    </div>
  );
};
