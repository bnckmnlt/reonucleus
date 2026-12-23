import {
	Activity,
	ArrowLeft,
	ArrowRight,
	Bot,
	Code2,
	Columns2,
	Container,
	Cpu,
	FileCode,
	FileEdit,
	Flame,
	Folder,
	GitBranch,
	PenLine,
	RotateCcw,
	Rows2,
	Server,
	Sparkles,
	Terminal,
	Wand2,
} from "lucide-react";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TAB_ICON_OPTIONS } from "../treeUtils";
import type { TabIconId } from "../types";

export function renderTabIconGlyph(
	icon: Exclude<TabIconId, "auto"> | TabIconId,
	size = 11.5,
	className = "tab-pill-icon",
): React.ReactNode {
	switch (icon) {
		case "sparkles":
			return <Sparkles size={size} className={className} aria-hidden="true" />;
		case "bot":
			return <Bot size={size} className={className} aria-hidden="true" />;
		case "cpu":
			return <Cpu size={size} className={className} aria-hidden="true" />;
		case "code":
			return <Code2 size={size} className={className} aria-hidden="true" />;
		case "file-edit":
			return <FileEdit size={size} className={className} aria-hidden="true" />;
		case "file-code":
			return <FileCode size={size} className={className} aria-hidden="true" />;
		case "git-branch":
			return <GitBranch size={size} className={className} aria-hidden="true" />;
		case "activity":
			return <Activity size={size} className={className} aria-hidden="true" />;
		case "container":
			return <Container size={size} className={className} aria-hidden="true" />;
		case "server":
			return <Server size={size} className={className} aria-hidden="true" />;
		case "folder":
			return <Folder size={size} className={className} aria-hidden="true" />;
		case "flame":
			return <Flame size={size} className={className} aria-hidden="true" />;
		case "auto":
			return <Wand2 size={size} className={className} aria-hidden="true" />;
		case "terminal":
		default:
			return <Terminal size={size} className={className} aria-hidden="true" />;
	}
}

interface TabIdentityPopoverProps {
	anchorX: number;
	anchorY: number;
	tabLabel: string;
	detectedLabel: string | null;
	selectedIcon: TabIconId;
	hasCustomOverrides: boolean;
	canMergeIntoActive: boolean;
	canMoveLeft: boolean;
	canMoveRight: boolean;
	onSelectIcon: (icon: TabIconId, keepOpen?: boolean) => void;
	onRename: () => void;
	onResetAuto: () => void;
	onMergeSplitRight: () => void;
	onMergeSplitDown: () => void;
	onMoveLeft: () => void;
	onMoveRight: () => void;
	onClose: (restoreTriggerFocus?: boolean) => void;
}

const POPOVER_MARGIN = 8;

export const TabIdentityPopover: React.FC<TabIdentityPopoverProps> = ({
	anchorX,
	anchorY,
	tabLabel,
	detectedLabel,
	selectedIcon,
	hasCustomOverrides,
	canMergeIntoActive,
	canMoveLeft,
	canMoveRight,
	onSelectIcon,
	onRename,
	onResetAuto,
	onMergeSplitRight,
	onMergeSplitDown,
	onMoveLeft,
	onMoveRight,
	onClose,
}) => {
	const ref = useRef<HTMLDivElement | null>(null);
	const [pos, setPos] = useState({ left: anchorX, top: anchorY });

	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		const maxLeft = Math.max(
			POPOVER_MARGIN,
			window.innerWidth - rect.width - POPOVER_MARGIN,
		);
		const maxTop = Math.max(
			POPOVER_MARGIN,
			window.innerHeight - rect.height - POPOVER_MARGIN,
		);
		setPos({
			left: Math.min(Math.max(POPOVER_MARGIN, anchorX), maxLeft),
			top: Math.min(Math.max(POPOVER_MARGIN, anchorY), maxTop),
		});
	}, [anchorX, anchorY]);

	useEffect(() => {
		const initialRadio = ref.current?.querySelector<HTMLButtonElement>(
			'.tab-icon-option[aria-checked="true"]',
		);
		(initialRadio ?? ref.current)?.focus();
		const onOutside = (e: MouseEvent) => {
			if (!ref.current?.contains(e.target as Node)) {
				onClose(false);
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				onClose(true);
				return;
			}
			if (e.key === "Tab" && ref.current) {
				const focusables = Array.from(
					ref.current.querySelectorAll<HTMLElement>(
						'button:not([disabled]):not([tabindex="-1"])',
					),
				);
				if (focusables.length > 0) {
					const idx = focusables.indexOf(document.activeElement as HTMLElement);
					const nextIdx = e.shiftKey
						? idx <= 0
							? focusables.length - 1
							: idx - 1
						: idx < 0 || idx >= focusables.length - 1
							? 0
							: idx + 1;
					e.preventDefault();
					focusables[nextIdx].focus();
				}
			}
		};
		const onDismiss = () => onClose(false);
		document.addEventListener("mousedown", onOutside, true);
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("blur", onDismiss);
		window.addEventListener("resize", onDismiss);
		return () => {
			document.removeEventListener("mousedown", onOutside, true);
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("blur", onDismiss);
			window.removeEventListener("resize", onDismiss);
		};
	}, [onClose]);

	const handleRadioKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		const cols = 7;
		const radios = Array.from(
			ref.current?.querySelectorAll<HTMLButtonElement>(".tab-icon-option") ??
				[],
		);
		if (radios.length === 0) return;
		const idx = radios.indexOf(document.activeElement as HTMLButtonElement);
		if (idx < 0) return;
		let nextIdx: number | null = null;
		if (e.key === "ArrowRight") nextIdx = (idx + 1) % radios.length;
		else if (e.key === "ArrowLeft")
			nextIdx = (idx - 1 + radios.length) % radios.length;
		else if (e.key === "ArrowDown") nextIdx = (idx + cols) % radios.length;
		else if (e.key === "ArrowUp")
			nextIdx = (idx - cols + radios.length) % radios.length;
		else if (e.key === "Home") nextIdx = 0;
		else if (e.key === "End") nextIdx = radios.length - 1;
		if (nextIdx === null) return;
		e.preventDefault();
		const target = radios[nextIdx];
		target.focus();
		const opt = TAB_ICON_OPTIONS[nextIdx];
		if (opt) onSelectIcon(opt.id, true);
	};

	const hasMatch = TAB_ICON_OPTIONS.some((o) => o.id === selectedIcon);

	return createPortal(
		<div
			ref={ref}
			className="tab-identity-popover"
			role="dialog"
			aria-label={`Customize tab ${tabLabel}`}
			tabIndex={-1}
			style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
			onContextMenu={(e) => e.preventDefault()}
		>
			<div className="tab-identity-header">
				<span className="tab-identity-title">{tabLabel}</span>
				{detectedLabel && (
					<span className="tab-identity-detected">Auto: {detectedLabel}</span>
				)}
			</div>

			<div
				className="tab-icon-grid"
				role="radiogroup"
				aria-label="Choose tab icon"
				onKeyDown={handleRadioKeyDown}
			>
				{TAB_ICON_OPTIONS.map((opt, idx) => {
					const isSelected = selectedIcon === opt.id;
					return (
						<button
							key={opt.id}
							type="button"
							role="radio"
							aria-checked={isSelected}
							tabIndex={isSelected || (!hasMatch && idx === 0) ? 0 : -1}
							className={`tab-icon-option${isSelected ? " is-selected" : ""}`}
							title={opt.label}
							aria-label={opt.label}
							onClick={() => onSelectIcon(opt.id, false)}
						>
							{renderTabIconGlyph(opt.id, 14, "tab-icon-option-svg")}
						</button>
					);
				})}
			</div>

			<div className="tab-identity-divider" role="separator" />

			<div className="tab-identity-actions">
				<button
					type="button"
					className="tab-identity-action-btn"
					onClick={onRename}
				>
					<PenLine size={13} aria-hidden="true" />
					<span>Rename Tab</span>
					<span className="tab-identity-kbd">F2</span>
				</button>

				{hasCustomOverrides && (
					<button
						type="button"
						className="tab-identity-action-btn"
						onClick={onResetAuto}
					>
						<RotateCcw size={13} aria-hidden="true" />
						<span>Reset Name &amp; Icon to Auto</span>
					</button>
				)}

				{canMergeIntoActive && (
					<>
						<button
							type="button"
							className="tab-identity-action-btn"
							onClick={onMergeSplitRight}
						>
							<Columns2 size={13} aria-hidden="true" />
							<span>Dock into Active (Split Right)</span>
						</button>
						<button
							type="button"
							className="tab-identity-action-btn"
							onClick={onMergeSplitDown}
						>
							<Rows2 size={13} aria-hidden="true" />
							<span>Dock into Active (Split Down)</span>
						</button>
					</>
				)}

				{(canMoveLeft || canMoveRight) && (
					<div className="tab-identity-move-row">
						<button
							type="button"
							className="tab-identity-action-btn"
							disabled={!canMoveLeft}
							onClick={onMoveLeft}
						>
							<ArrowLeft size={13} aria-hidden="true" />
							<span>Move Left</span>
						</button>
						<button
							type="button"
							className="tab-identity-action-btn"
							disabled={!canMoveRight}
							onClick={onMoveRight}
						>
							<ArrowRight size={13} aria-hidden="true" />
							<span>Move Right</span>
						</button>
					</div>
				)}
			</div>
		</div>,
		document.body,
	);
};
