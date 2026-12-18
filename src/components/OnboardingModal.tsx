import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Download,
  Minimize2,
  RotateCcw,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { checkTools } from "../tauriBridge";
import type { ToolInstallProgressPayload, ToolStatus } from "../types";

interface OnboardingModalProps {
  installState: ToolInstallProgressPayload | null;
  onStartBackgroundInstall: (toolIds: string[]) => void;
  onCancelInstall?: () => void;
  onMarkSeen?: () => void;
  onComplete: () => void;
}

const BRAILLE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const TUI_BAR_CELLS = 22;

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

function formatClock(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const mins = Math.floor(safe / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function renderTuiBlockBar(ratio: number, cells = TUI_BAR_CELLS): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * cells);
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, cells - filled))}`;
}

const TOOL_LABELS: Record<string, string> = {
  ollama: "Ollama + Qwen3 1.7B",
  starship: "Starship Prompt",
  zoxide: "Zoxide (zi)",
  fzf: "fzf",
  claude: "Claude Code CLI",
};

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  installState,
  onStartBackgroundInstall,
  onCancelInstall,
  onMarkSeen,
  onComplete,
}) => {
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"select" | "tui">(() =>
    installState?.active ? "tui" : "select"
  );
  const [frameIdx, setFrameIdx] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [localElapsedMs, setLocalElapsedMs] = useState<number>(
    () => installState?.elapsed_ms ?? 0
  );

  const selectionInitializedRef = useRef(false);
  const logViewportRef = useRef<HTMLDivElement | null>(null);
  const clockAnchorRef = useRef<{ baseMs: number; at: number } | null>(null);

  const isInstalling = Boolean(installState?.active);
  const isCancelling =
    isInstalling &&
    (installState?.step ?? "").toLowerCase().startsWith("cancelling");
  const isCancelledState =
    !isInstalling && installState?.step === "Setup cancelled";

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (ev: MediaQueryListEvent) => setReducedMotion(ev.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (installState?.active) {
      setViewMode("tui");
    }
  }, [installState?.active]);

  useEffect(() => {
    if (!isInstalling || reducedMotion || viewMode !== "tui") return;
    const timer = window.setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % BRAILLE_FRAMES.length);
    }, 90);
    return () => window.clearInterval(timer);
  }, [isInstalling, reducedMotion, viewMode]);

  useEffect(() => {
    const serverMs = installState?.elapsed_ms ?? 0;
    if (!isInstalling) {
      clockAnchorRef.current = null;
      setLocalElapsedMs(serverMs);
      return;
    }
    const now = performance.now();
    if (serverMs === 0) {
      clockAnchorRef.current = { baseMs: 0, at: now };
      setLocalElapsedMs(0);
      return;
    }
    const currentLocal = clockAnchorRef.current
      ? clockAnchorRef.current.baseMs + (now - clockAnchorRef.current.at)
      : 0;
    const nextBase = Math.max(serverMs, currentLocal);
    clockAnchorRef.current = { baseMs: nextBase, at: now };
    setLocalElapsedMs(nextBase);
  }, [isInstalling, installState?.elapsed_ms]);

  useEffect(() => {
    if (!isInstalling || viewMode !== "tui") return;
    if (!clockAnchorRef.current) {
      clockAnchorRef.current = {
        baseMs: installState?.elapsed_ms ?? 0,
        at: performance.now(),
      };
    }
    const timer = window.setInterval(() => {
      const anchor = clockAnchorRef.current;
      if (!anchor) return;
      setLocalElapsedMs(anchor.baseMs + (performance.now() - anchor.at));
    }, 100);
    return () => window.clearInterval(timer);
  }, [isInstalling, viewMode]);

  useEffect(() => {
    let cancelled = false;
    void checkTools()
      .then((list) => {
        if (cancelled) return;
        setTools(list);
        if (!selectionInitializedRef.current) {
          selectionInitializedRef.current = true;
          const initial: Record<string, boolean> = {};
          for (const t of list) {
            if (!t.installed) {
              initial[t.id] =
                t.default_selected ?? t.category.toLowerCase() === "recommended";
            }
          }
          setSelected(initial);
        } else {
          setSelected((prev) => {
            const next = { ...prev };
            for (const t of list) {
              if (t.installed) next[t.id] = false;
            }
            return next;
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [installState?.completed, installState?.active]);

  useEffect(() => {
    const el = logViewportRef.current;
    if (!el || viewMode !== "tui") return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [installState?.logs, viewMode]);

  const grouped = useMemo(() => {
    const map = new Map<string, ToolStatus[]>();
    for (const tool of tools) {
      const arr = map.get(tool.category) ?? [];
      arr.push(tool);
      map.set(tool.category, arr);
    }
    return Array.from(map.entries());
  }, [tools]);

  const selectedTools = useMemo(
    () => tools.filter((t) => !t.installed && selected[t.id]),
    [tools, selected]
  );

  const failedResults = useMemo(
    () => (installState?.results ?? []).filter((r) => !r.success),
    [installState?.results]
  );

  const isFinished =
    viewMode === "tui" &&
    installState !== null &&
    !installState.active &&
    (installState.total ?? 0) > 0;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onComplete();
      } else if (e.key === "Enter" && isFinished) {
        e.preventDefault();
        e.stopPropagation();
        onComplete();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isFinished, onComplete]);

  const handleStartSetup = () => {
    if (selectedTools.length === 0) {
      onComplete();
      return;
    }
    onMarkSeen?.();
    setViewMode("tui");
    onStartBackgroundInstall(selectedTools.map((t) => t.id));
  };

  const handleRetryFailed = () => {
    const retryIds = failedResults.map((r) => r.id);
    if (retryIds.length === 0) return;
    onStartBackgroundInstall(retryIds);
  };

  const spinnerGlyph = reducedMotion ? "▸" : BRAILLE_FRAMES[frameIdx];

  const tuiMetrics = useMemo(() => {
    const total = installState?.total ?? 0;
    const completed = installState?.completed ?? 0;
    const stepPct =
      typeof installState?.percent === "number" && Number.isFinite(installState.percent)
        ? Math.max(0, Math.min(100, installState.percent))
        : null;

    let ratio = 0;
    if (total > 0) {
      if (!installState?.active) {
        ratio = !isCancelledState && failedResults.length === 0 ? 1 : completed / total;
      } else {
        const partial = stepPct !== null ? stepPct / 100 : 0.08;
        ratio = Math.max(0, Math.min(0.995, (completed + partial) / total));
      }
    }

    const displayPct =
      stepPct !== null && installState?.active
        ? Math.round(stepPct)
        : Math.round(ratio * 100);

    const bytesDone = installState?.bytes_done ?? 0;
    const bytesTotal = installState?.bytes_total ?? 0;
    const speedBps = installState?.speed_bps ?? 0;

    let transferLabel = `${Math.min(completed + (installState?.active ? 1 : 0), total)}/${total} pkg`;
    if (bytesTotal > 0) {
      transferLabel = `${formatBytesCompact(bytesDone)} / ${formatBytesCompact(bytesTotal)}`;
    } else if (bytesDone > 0) {
      transferLabel = formatBytesCompact(bytesDone);
    }
    if (speedBps > 0 && installState?.active) {
      transferLabel += ` · ${formatBytesCompact(speedBps)}/s`;
    }

    const queue =
      installState?.queue && installState.queue.length > 0
        ? installState.queue
        : (installState?.results ?? []).map((r) => r.id);

    return {
      ratio,
      displayPct,
      stepPct,
      transferLabel,
      queue,
    };
  }, [installState, failedResults.length, isCancelledState]);

  const elapsedClock = formatClock(
    isInstalling ? localElapsedMs : (installState?.elapsed_ms ?? 0)
  );

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onComplete();
      }}
    >
      <div
        className={`onboarding-modal modal-card${viewMode === "tui" ? " is-tui-mode" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
      >
        <header className="onboarding-header">
          <div className="onboarding-title-wrap">
            {viewMode === "tui" ? (
              <Terminal size={16} className="onboarding-icon" aria-hidden="true" />
            ) : (
              <Sparkles size={16} className="onboarding-icon" aria-hidden="true" />
            )}
            <div>
              <h2 id="onboarding-title" className="settings-title">
                {viewMode === "tui" ? "Tool Setup Monitor" : "Welcome to Reonucleus"}
              </h2>
              <p className="setting-row-subtitle">
                {viewMode === "tui"
                  ? isInstalling
                    ? "Automated headless setup — minimize anytime to keep working in your shell."
                    : isCancelledState
                      ? "Setup cancelled — cached downloads will resume next time you retry."
                      : failedResults.length === 0
                        ? "All selected tools & local Qwen3 1.7B AI are configured and ready."
                        : "Setup finished with issues on some packages."
                  : "One-click background setup for local Qwen3 AI and modern shell tools — no manual commands."}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-close-btn"
            aria-label={isInstalling ? "Minimize setup to background" : "Close tool setup"}
            title={isInstalling ? "Minimize to background (Esc)" : "Close (Esc)"}
            onClick={onComplete}
          >
            {isInstalling ? (
              <Minimize2 size={15} aria-hidden="true" />
            ) : (
              <X size={16} aria-hidden="true" />
            )}
          </button>
        </header>

        {viewMode === "tui" ? (
          <div className="onboarding-body tui-onboarding-body">
            <section className="tui-console" aria-label="Tool installation progress">
              <div className="tui-console-topbar">
                <span className="tui-console-cmd">
                  <span className="tui-prompt-glyph">❯</span>
                  <span>reonucleus setup</span>
                  <span style={{ marginLeft: "0.55em", opacity: 0.72 }}>
                    --headless
                  </span>
                </span>
                <div className="tui-console-telemetry">
                  <span
                    className={`tui-state-tag${
                      isInstalling
                        ? " is-running"
                        : !isCancelledState && failedResults.length === 0
                          ? " is-done"
                          : " is-warn"
                    }`}
                  >
                    {isInstalling
                      ? `${spinnerGlyph} RUNNING`
                      : isCancelledState
                        ? "! CANCELLED"
                        : failedResults.length === 0
                          ? "✓ READY"
                          : "! PARTIAL"}
                  </span>
                  <span className="tui-clock">{elapsedClock}</span>
                </div>
              </div>

              <div className="tui-meter-card">
                <div className="tui-meter-row">
                  <span
                    className={`tui-ascii-bar${
                      !isInstalling && !isCancelledState && failedResults.length === 0
                        ? " is-done"
                        : ""
                    }`}
                    aria-hidden="true"
                  >
                    [{renderTuiBlockBar(
                      tuiMetrics.stepPct !== null && isInstalling
                        ? tuiMetrics.stepPct / 100
                        : tuiMetrics.ratio
                    )}]
                  </span>
                  <span className="tui-pct-readout">{tuiMetrics.displayPct}%</span>
                  <span className="tui-transfer-readout">{tuiMetrics.transferLabel}</span>
                </div>

                <div
                  className="tui-rail-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={tuiMetrics.displayPct}
                  aria-label="Overall setup progress"
                >
                  <div
                    className={`tui-rail-fill${
                      !isInstalling && !isCancelledState && failedResults.length === 0
                        ? " is-done"
                        : ""
                    }`}
                    style={{
                      transform: `scaleX(${
                        tuiMetrics.stepPct !== null && isInstalling
                          ? Math.max(0.02, tuiMetrics.stepPct / 100)
                          : Math.max(isInstalling ? 0.03 : 0, tuiMetrics.ratio)
                      })`,
                    }}
                  />
                </div>

                <div className="tui-step-caption">
                  {installState?.step || "Initializing background installer…"}
                </div>
              </div>

              <div className="tui-tree" role="list" aria-label="Package pipeline">
                {tuiMetrics.queue.map((id, idx) => {
                  const isLast = idx === tuiMetrics.queue.length - 1;
                  const branch = isLast ? "╰─" : "├─";
                  const res = installState?.results.find((r) => r.id === id);
                  const activeHere = isInstalling && installState?.current_id === id;
                  const label =
                    tools.find((t) => t.id === id)?.name ?? TOOL_LABELS[id] ?? id;

                  let badge = "[·]";
                  let stateClass = "is-queued";
                  let detail = "queued";

                  if (res) {
                    if (res.success) {
                      badge = "[✓]";
                      stateClass = "is-done";
                      detail = res.message || "ready";
                    } else {
                      badge = "[✗]";
                      stateClass = "is-failed";
                      detail = res.message || "failed";
                    }
                  } else if (activeHere) {
                    badge = `[${spinnerGlyph}]`;
                    stateClass = "is-active";
                    const speedBps = installState?.speed_bps ?? 0;
                    if (tuiMetrics.stepPct !== null) {
                      const pctText = `${Math.round(tuiMetrics.stepPct)}%`;
                      detail =
                        speedBps > 0
                          ? `${pctText} · ${formatBytesCompact(speedBps)}/s`
                          : pctText;
                    } else if (speedBps > 0) {
                      detail = `${formatBytesCompact(speedBps)}/s`;
                    } else {
                      detail = "working…";
                    }
                  }

                  return (
                    <div
                      key={id}
                      role="listitem"
                      className={`tui-tree-row ${stateClass}`}
                    >
                      <span className="tui-tree-branch" aria-hidden="true">
                        {branch}
                      </span>
                      <span className="tui-tree-badge" aria-hidden="true">
                        {badge}
                      </span>
                      <span className="tui-tree-name">{label}</span>
                      <span className="tui-tree-detail" title={detail}>
                        {detail}
                      </span>
                    </div>
                  );
                })}
              </div>

              {installState?.logs && installState.logs.length > 0 && (
                <div
                  ref={logViewportRef}
                  className="tui-log-viewport"
                  aria-live="polite"
                  aria-label="Installer activity log"
                >
                  {installState.logs.map((line, i) => {
                    const tone = line.includes("✓")
                      ? "is-ok"
                      : line.includes("✗") || line.includes("!")
                        ? "is-err"
                        : "";
                    return (
                      <div key={`${i}-${line.slice(0, 12)}`} className={`tui-log-line ${tone}`}>
                        {line}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="onboarding-body">
            {loading ? (
              <div className="setting-card">
                <div className="setting-row">
                  <span className="setting-row-subtitle">Checking installed tools…</span>
                </div>
              </div>
            ) : (
              grouped.map(([category, items]) => (
                <div key={category} className="setting-group">
                  <h3 className="setting-group-label">{category}</h3>
                  <div className="setting-card">
                    {items.map((tool) => {
                      const checked = Boolean(selected[tool.id]);
                      const failedResult = installState?.results.find(
                        (r) => r.id === tool.id && !r.success
                      );

                      return (
                        <div key={tool.id} className="setting-row">
                          <div className="setting-row-copy">
                            <div className="setting-row-title">{tool.name}</div>
                            <p className="setting-row-subtitle">{tool.description}</p>
                            {failedResult && (
                              <p className="tool-error-note" role="alert">
                                <AlertCircle size={12} aria-hidden="true" />
                                <span>{failedResult.message}</span>
                              </p>
                            )}
                          </div>
                          {tool.installed ? (
                            <span className="tool-installed-badge">
                              <Check size={13} aria-hidden="true" />
                              Installed
                            </span>
                          ) : (
                            <label className="tool-checkbox-label">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setSelected((prev) => ({
                                    ...prev,
                                    [tool.id]: e.target.checked,
                                  }))
                                }
                              />
                              <span>Install</span>
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        <footer className="onboarding-footer">
          {viewMode === "tui" ? (
            <>
              {isInstalling && onCancelInstall && (
                <button
                  type="button"
                  className="onboarding-skip-btn"
                  disabled={isCancelling}
                  onClick={onCancelInstall}
                >
                  <X size={14} aria-hidden="true" />
                  <span>{isCancelling ? "Cancelling…" : "Cancel"}</span>
                </button>
              )}
              {!isInstalling && (
                <button
                  type="button"
                  className="onboarding-skip-btn"
                  onClick={() => setViewMode("select")}
                >
                  Back to Tools
                </button>
              )}
              {!isInstalling && failedResults.length > 0 && (
                <button
                  type="button"
                  className="onboarding-skip-btn"
                  onClick={handleRetryFailed}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  <span>Retry Failed ({failedResults.length})</span>
                </button>
              )}
              <button
                type="button"
                className="onboarding-primary-btn"
                onClick={onComplete}
              >
                {isInstalling ? (
                  <>
                    <Minimize2 size={14} aria-hidden="true" />
                    <span>Minimize to Background</span>
                  </>
                ) : (
                  <>
                    <Check size={15} aria-hidden="true" />
                    <span>Start Using Reonucleus</span>
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              {installState && installState.total > 0 && (
                <button
                  type="button"
                  className="onboarding-skip-btn"
                  onClick={() => setViewMode("tui")}
                >
                  View Last Log
                </button>
              )}
              <button
                type="button"
                className="onboarding-skip-btn"
                onClick={onComplete}
              >
                Skip for now
              </button>
              <button
                type="button"
                className="onboarding-primary-btn"
                onClick={handleStartSetup}
              >
                <Download size={15} aria-hidden="true" />
                <span>
                  {selectedTools.length > 0
                    ? `Install Selected (${selectedTools.length})`
                    : "Start Using Reonucleus"}
                </span>
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
};
