import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  id?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  compact?: boolean;
  dropUp?: boolean;
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  isUp: boolean;
}

export const Select: React.FC<SelectProps> = ({
  id,
  value,
  options,
  onChange,
  ariaLabel,
  compact = false,
  dropUp = false,
}) => {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value)
  );
  const selectedLabel = options[selectedIndex]?.label ?? value;

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const estHeight = Math.min(240, options.length * 34 + 12);
    const spaceBelow = window.innerHeight - rect.bottom;
    const isUp = dropUp || (spaceBelow < estHeight && rect.top > estHeight);

    const estWidth = Math.max(rect.width, 160);
    const maxLeft = Math.max(8, window.innerWidth - estWidth - 8);
    setCoords({
      top: isUp ? undefined : rect.bottom + 5,
      bottom: isUp ? window.innerHeight - rect.top + 5 : undefined,
      left: Math.min(Math.max(8, rect.left), maxLeft),
      minWidth: rect.width,
      isUp,
    });
  }, [open, dropUp, options.length]);

  useLayoutEffect(() => {
    if (!open || !coords || !menuRef.current) return;
    const menuRect = menuRef.current.getBoundingClientRect();
    const clampedLeft = Math.max(
      8,
      Math.min(coords.left, window.innerWidth - menuRect.width - 8)
    );
    if (Math.abs(clampedLeft - coords.left) > 1) {
      setCoords((prev) => (prev ? { ...prev, left: clampedLeft } : prev));
    }
  }, [open, coords]);

  useEffect(() => {
    if (!open) return;
    setHighlighted(selectedIndex);

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) {
        return;
      }
      setOpen(false);
    };
    const onClose = () => setOpen(false);

    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [open, selectedIndex]);

  const selectAt = (index: number) => {
    const opt = options[index];
    if (!opt) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((i) => (i + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((i) => (i - 1 + options.length) % options.length);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selectAt(highlighted);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`custom-select${compact ? " is-compact" : ""}${open ? " is-open" : ""}`}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="custom-select-trigger"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="custom-select-label">{selectedLabel}</span>
        <ChevronDown
          size={compact ? 14 : 15}
          className="custom-select-chevron"
          aria-hidden="true"
        />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            className={`custom-select-menu${coords.isUp ? " is-drop-up" : ""}`}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              right: "auto",
              minWidth: coords.minWidth,
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlighted;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`custom-select-option${isSelected ? " is-selected" : ""}${
                    isHighlighted ? " is-highlighted" : ""
                  }`}
                  onMouseEnter={() => setHighlighted(idx)}
                  onClick={() => selectAt(idx)}
                >
                  <span>{opt.label}</span>
                  {isSelected && <Check size={14} aria-hidden="true" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
};
