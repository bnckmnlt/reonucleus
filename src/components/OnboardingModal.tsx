import React, { useEffect, useMemo, useState } from "react";
import { Check, Download, Sparkles, X } from "lucide-react";
import { checkTools } from "../tauriBridge";
import type { ToolStatus } from "../types";

interface OnboardingModalProps {
  onInstallCommands: (command: string) => void;
  onComplete: () => void;
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  onInstallCommands,
  onComplete,
}) => {
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void checkTools()
      .then((list) => {
        if (cancelled) return;
        setTools(list);
        const initial: Record<string, boolean> = {};
        for (const t of list) {
          if (!t.installed) {
            initial[t.id] = t.category.toLowerCase() === "recommended";
          }
        }
        setSelected(initial);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const handleInstallAndStart = () => {
    if (selectedTools.length > 0) {
      const chained = selectedTools.map((t) => t.install_cmd).join(" && ");
      onInstallCommands(chained);
    }
    onComplete();
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onComplete();
      }}
    >
      <div
        className="onboarding-modal modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
      >
        <header className="onboarding-header">
          <div className="onboarding-title-wrap">
            <Sparkles size={16} className="onboarding-icon" aria-hidden="true" />
            <div>
              <h2 id="onboarding-title" className="settings-title">
                Welcome to Reonucleus
              </h2>
              <p className="setting-row-subtitle">
                Optional CLI tools for a modern shell prompt, directory jumping, and AI
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-close-btn"
            aria-label="Skip onboarding"
            onClick={onComplete}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="onboarding-body">
          {loading ? (
            <div className="setting-card">
              <div className="setting-row">
                <span className="setting-row-subtitle">Checking installed tools...</span>
              </div>
            </div>
          ) : (
            grouped.map(([category, items]) => (
              <div key={category} className="setting-group">
                <h3 className="setting-group-label">{category}</h3>
                <div className="setting-card">
                  {items.map((tool) => {
                    const checked = Boolean(selected[tool.id]);
                    return (
                      <div key={tool.id} className="setting-row">
                        <div className="setting-row-copy">
                          <div className="setting-row-title">{tool.name}</div>
                          <p className="setting-row-subtitle">{tool.description}</p>
                          {!tool.installed && tool.install_cmd && (
                            <code
                              className="inline-code"
                              style={{
                                display: "inline-block",
                                marginTop: 4,
                                fontSize: 11,
                                wordBreak: "break-all",
                              }}
                            >
                              {tool.install_cmd}
                            </code>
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

        <footer className="onboarding-footer">
          <button type="button" className="onboarding-skip-btn" onClick={onComplete}>
            Skip for now
          </button>
          <button
            type="button"
            className="onboarding-primary-btn"
            onClick={handleInstallAndStart}
          >
            <Download size={15} aria-hidden="true" />
            <span>
              {selectedTools.length > 0
                ? `Install Selected (${selectedTools.length}) & Start`
                : "Start Using Reonucleus"}
            </span>
          </button>
        </footer>
      </div>
    </div>
  );
};
