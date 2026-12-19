import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  CornerDownLeft,
  History,
  Loader2,
  Play,
  Sparkles,
  TerminalSquare,
  X,
} from "lucide-react";
import {
  aiQuery,
  appendAiHistory,
  copyTextToClipboard,
  deleteAiHistoryEntry,
  loadAiHistory,
} from "../tauriBridge";
import type { AiBackendId, AiHistoryEntry, AiMode, AiResponse } from "../types";
import { Select } from "./Select";

const AI_BACKEND_OPTIONS = [
  { value: "ollama", label: "ollama" },
  { value: "auto", label: "auto" },
  { value: "agy", label: "agy" },
  { value: "claude", label: "claude" },
];

interface AiCommandBarProps {
  backend: AiBackendId;
  ollamaModel: string;
  initialPrompt?: string;
  initialMode?: AiMode;
  onChangeBackend: (backend: AiBackendId) => void;
  onInsertText: (text: string) => void;
  onRunText: (text: string) => void;
  onClose: () => void;
}

const MODE_TABS: Array<{
  id: AiMode;
  label: string;
  placeholder: string;
}> = [
  {
    id: "enhance",
    label: "Enhance Prompt",
    placeholder: "Refactor auth handler to enforce rate limits per IP",
  },
  {
    id: "cmd",
    label: "Suggest Cmd",
    placeholder: "Find files larger than 100MB modified in the last 7 days",
  },
  {
    id: "ask",
    label: "Ask AI",
    placeholder: "What is the difference between SIGTERM and SIGKILL?",
  },
];

const HISTORY_FILTERS: Array<{ id: "all" | AiMode; label: string }> = [
  { id: "all", label: "All" },
  { id: "enhance", label: "Enhance" },
  { id: "cmd", label: "Cmd" },
  { id: "ask", label: "Ask" },
];

const MODE_BADGE_LABEL: Record<AiMode, string> = {
  enhance: "Enhance",
  cmd: "Cmd",
  ask: "Ask",
};

function formatRelativeAge(createdAt: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return `${Math.floor(diffHr / 24)}d`;
}

const AiCommandBarInner: React.FC<AiCommandBarProps> = ({
  backend,
  ollamaModel,
  initialPrompt,
  initialMode,
  onChangeBackend,
  onInsertText,
  onRunText,
  onClose,
}) => {
  const [mode, setMode] = useState<AiMode>(initialMode ?? "cmd");
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveMs, setLiveMs] = useState(0);
  const [response, setResponse] = useState<AiResponse | null>(null);
  const [responseMode, setResponseMode] = useState<AiMode | null>(null);
  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<AiHistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<"all" | AiMode>("all");
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const requestIdRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    inputRef.current?.focus();
    void loadAiHistory()
      .then((entries) => {
        if (mountedRef.current) {
          setHistory(entries);
        }
      })
      .catch(() => {});
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (initialMode !== undefined) {
      setMode(initialMode);
    }
  }, [initialMode]);

  useEffect(() => {
    if (initialPrompt !== undefined) {
      setPrompt(initialPrompt);
      setValidationError(null);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [initialPrompt]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 88)}px`;
  }, [prompt]);

  useEffect(() => {
    if (!loading) return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      setLiveMs(Math.round(performance.now() - start));
    }, 80);
    return () => window.clearInterval(timer);
  }, [loading]);

  const activeModeMeta =
    MODE_TABS.find((t) => t.id === mode) ?? MODE_TABS[1];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) {
      const msg = "Enter a description or question before running AI.";
      setValidationError(msg);
      setLiveAnnouncement(msg);
      inputRef.current?.focus();
      return;
    }
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    setValidationError(null);
    setResponseMode(null);
    setLoading(true);
    setLiveMs(0);
    setCopied(false);
    setLiveAnnouncement("Generating AI response…");

    try {
      const res = await aiQuery({
        prompt: trimmed,
        mode,
        backend,
        ollamaModel,
      });
      if (requestIdRef.current !== reqId) return;
      setResponse(res);
      setResponseMode(res.is_error ? null : mode);
      setLiveAnnouncement(
        res.is_error ? `AI error: ${res.text}` : "AI response ready."
      );
      if (!res.is_error) {
        const entry: AiHistoryEntry = {
          id: `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          mode,
          prompt: trimmed,
          response: res.text,
          backend: res.backend,
          elapsed_ms: res.elapsed_ms,
          created_at: Date.now(),
        };
        void appendAiHistory(entry)
          .then((updated) => {
            if (mountedRef.current) {
              setHistory(updated);
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      const errText =
        err instanceof Error
          ? err.message
          : "Unable to complete AI request. Check your CLI backend in Settings.";
      setResponseMode(null);
      setResponse({
        text: errText,
        is_error: true,
        elapsed_ms: 0,
        backend: "none",
      });
      setLiveAnnouncement(`AI error: ${errText}`);
    } finally {
      if (requestIdRef.current === reqId) {
        setLoading(false);
        if (document.activeElement === document.body) {
          inputRef.current?.focus();
        }
      }
    }
  };

  const handleCopy = async () => {
    if (!response || response.is_error) return;
    try {
      await copyTextToClipboard(response.text);
      setCopied(true);
      setLiveAnnouncement("Response copied to clipboard.");
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
        setLiveAnnouncement((prev) =>
          prev === "Response copied to clipboard." ? "" : prev
        );
      }, 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (
      e.ctrlKey &&
      e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      e.key.toLowerCase() === "h"
    ) {
      e.preventDefault();
      e.stopPropagation();
      setHistoryOpen((prev) => {
        const next = !prev;
        setLiveAnnouncement(next ? "AI history opened." : "AI history closed.");
        return next;
      });
    }
  };

  const filteredHistory =
    historyFilter === "all"
      ? history
      : history.filter((item) => item.mode === historyFilter);

  const formatElapsed = (ms: number) =>
    ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;

  return (
    <section
      className="ai-bar-dock"
      aria-label="AI Command Bar"
      onKeyDown={handleKeyDown}
    >
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>
      <div className="ai-bar-card">
        <div className="ai-bar-top">
          <div
            className="ai-mode-tabs"
            role="tablist"
            aria-label="AI assistant mode"
          >
            {MODE_TABS.map((tab) => {
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`ai-mode-tab${active ? " is-active" : ""}`}
                  onClick={() => {
                    setMode(tab.id);
                    inputRef.current?.focus();
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="ai-bar-controls">
            <button
              type="button"
              className={`ai-history-btn${historyOpen ? " is-active" : ""}`}
              aria-expanded={historyOpen}
              aria-controls="ai-history-panel"
              title="AI History (Ctrl+Shift+H)"
              onClick={() =>
                setHistoryOpen((prev) => {
                  const next = !prev;
                  setLiveAnnouncement(
                    next ? "AI history opened." : "AI history closed."
                  );
                  return next;
                })
              }
            >
              <History size={14} aria-hidden="true" />
              <span>History</span>
              {history.length > 0 && (
                <span className="ai-history-count">{history.length}</span>
              )}
            </button>

            <Select
              id="ai-bar-backend"
              value={backend}
              options={AI_BACKEND_OPTIONS}
              onChange={(v) => onChangeBackend(v as AiBackendId)}
              ariaLabel="AI backend"
              compact
              dropUp
            />

            <kbd className="keycap" aria-hidden="true">
              Esc
            </kbd>
            <button
              type="button"
              className="icon-close-btn"
              aria-label="Close AI Command Bar"
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <form className="ai-prompt-form" onSubmit={handleSubmit} noValidate>
          <div className="ai-input-row">
            <Sparkles
              size={16}
              className="ai-prompt-icon"
              aria-hidden="true"
            />
            <label htmlFor="ai-prompt-input" className="sr-only">
              {activeModeMeta.label}
            </label>
            <textarea
              ref={inputRef}
              id="ai-prompt-input"
              name="ai_prompt"
              rows={1}
              autoComplete="off"
              aria-invalid={validationError ? "true" : undefined}
              aria-describedby={
                validationError ? "ai-prompt-error" : undefined
              }
              className="ai-prompt-input"
              placeholder={activeModeMeta.placeholder}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                if (validationError) setValidationError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />

            {loading ? (
              <div className="ai-loading-pill">
                <Loader2 size={15} className="spin-icon" aria-hidden="true" />
                <span>{formatElapsed(liveMs)}</span>
              </div>
            ) : (
              <button
                type="submit"
                className={
                  response && !response.is_error
                    ? "secondary-pill-btn"
                    : "primary-pill-btn"
                }
              >
                <span>Generate</span>
                <CornerDownLeft size={15} aria-hidden="true" />
              </button>
            )}
          </div>

          {validationError && (
            <p id="ai-prompt-error" className="ai-validation-error">
              {validationError}
            </p>
          )}
        </form>

        {historyOpen && (
          <div
            id="ai-history-panel"
            className="ai-history-panel"
            role="region"
            aria-label="AI History"
          >
            <div className="ai-history-header">
              <div
                className="ai-history-filters"
                role="group"
                aria-label="Filter AI history by mode"
              >
                {HISTORY_FILTERS.map((f) => {
                  const active = historyFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      className={`ai-history-filter-pill${
                        active ? " is-active" : ""
                      }`}
                      aria-pressed={active}
                      onClick={() => setHistoryFilter(f.id)}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                className="ai-history-clear-btn"
                disabled={history.length === 0}
                onClick={() => {
                  void deleteAiHistoryEntry(null)
                    .then((updated) => {
                      if (mountedRef.current) {
                        setHistory(updated);
                        setLiveAnnouncement("AI history cleared.");
                      }
                    })
                    .catch(() => {});
                }}
              >
                Clear
              </button>
            </div>

            <div className="ai-history-list">
              {filteredHistory.length === 0 ? (
                <p className="ai-history-empty">
                  No saved AI prompts, commands, or answers yet.
                </p>
              ) : (
                filteredHistory.map((item) => (
                  <div key={item.id} className="ai-history-item">
                    <button
                      type="button"
                      className="ai-history-item-main"
                      onClick={() => {
                        setMode(item.mode);
                        setPrompt(item.prompt);
                        setResponse({
                          text: item.response,
                          is_error: false,
                          elapsed_ms: item.elapsed_ms,
                          backend: item.backend,
                        });
                        setResponseMode(item.mode);
                        setHistoryOpen(false);
                        setValidationError(null);
                        setLiveAnnouncement("Loaded history entry.");
                        inputRef.current?.focus();
                      }}
                    >
                      <span className={`ai-history-badge is-${item.mode}`}>
                        {MODE_BADGE_LABEL[item.mode]}
                      </span>
                      <span className="ai-history-item-copy">
                        <span className="ai-history-item-prompt">
                          {item.prompt}
                        </span>
                        <span className="ai-history-item-preview">
                          {item.response.replace(/\s+/g, " ").trim()}
                        </span>
                      </span>
                      <span className="ai-history-item-age">
                        {formatRelativeAge(item.created_at)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="ai-history-delete"
                      aria-label="Delete history entry"
                      title="Delete entry"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteAiHistoryEntry(item.id)
                          .then((updated) => {
                            if (mountedRef.current) {
                              setHistory(updated);
                              setLiveAnnouncement("Deleted history entry.");
                            }
                          })
                          .catch(() => {});
                      }}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {response && (
          <div
            className={`ai-result-panel${
              response.is_error ? " is-error" : ""
            }`}
            role="region"
            aria-label={response.is_error ? "AI error" : "AI response"}
          >
            <div className="ai-result-body">
              {response.is_error && (
                <AlertCircle
                  size={15}
                  className="ai-error-icon"
                  aria-hidden="true"
                />
              )}
              <pre
                className={`ai-result-text${
                  mode === "cmd" && !response.is_error ? " is-cmd" : ""
                }`}
              >
                {response.text}
              </pre>
            </div>

            <div className="ai-result-footer">
              <span className="ai-result-meta">
                <span>{response.backend}</span>
                <span aria-hidden="true">·</span>
                <span>{formatElapsed(response.elapsed_ms)}</span>
              </span>

              {!response.is_error && (
                <div className="ai-result-actions">
                  <button
                    type="button"
                    className="secondary-pill-btn"
                    onClick={handleCopy}
                  >
                    {copied ? (
                      <Check size={15} aria-hidden="true" />
                    ) : (
                      <Copy size={15} aria-hidden="true" />
                    )}
                    <span>{copied ? "Copied" : "Copy"}</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-pill-btn"
                    onClick={() => onInsertText(response.text)}
                  >
                    <TerminalSquare size={15} aria-hidden="true" />
                    <span>Insert</span>
                  </button>
                  {mode === "cmd" && responseMode === "cmd" && (
                    <button
                      type="button"
                      className="primary-pill-btn"
                      onClick={() => onRunText(response.text)}
                    >
                      <Play size={15} aria-hidden="true" />
                      <span>Run</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

export const AiCommandBar = React.memo(AiCommandBarInner);
