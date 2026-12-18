# Design System — Reonucleus (ui-sdk.dev × Warp)

Extracted from **https://ui-sdk.dev** and fused with **Warp's** translucent ambient-gradient terminal layout.

## 1. Visual Theme & Atmosphere

A quiet, high-precision engineering aesthetic rooted in pure neutral monochromes (true carbon `#0A0A0A` through charcoal `#262626` in dark mode; crisp paper `#F8F8F8` and `#FFFFFF` in light mode) with surgical electric blue (`#5FA1F3` / `#006BFF`) reserved strictly for focus rings, active indicators, and interactive highlights. Surfaces rely on razor-thin `10%` white hairline borders and subtle `6%` foreground hover washes rather than heavy drop shadows or noisy gradients—while Warp's soft, non-intrusive radial ambient backdrop sits gently behind the translucent terminal canvas.

## 2. Colour Palette & Roles

| Role | Name | Dark Mode | Light Mode | Usage |
|------|------|-----------|------------|-------|
| Background | True Carbon / Pure White | `#0A0A0A` | `#FFFFFF` | Deepest window base, code/input wells |
| Canvas | Charcoal Canvas / Soft Paper | `#101010` | `#F8F8F8` | Primary terminal & chrome canvas |
| Surface (Card) | Elevated Obsidian / Crisp White | `#171717` | `#FFFFFF` | Grouped settings cards, modals, overlays |
| Accent Surface | Graphite Pill / Mist | `#262626` | `#F5F5F5` | Active tab pills, segmented controls, hover chips |
| Text Primary | Bright Alabaster / Carbon Ink | `#FAFAFA` | `#0A0A0A` | Primary labels, terminal foreground, active tabs |
| Text Secondary | Neutral Ash | `#A1A1A1` | `#525252` | Subtitles, secondary descriptions |
| Text Muted | Slate Grey | `#737373` | `#737373` | Placeholders, keycap hints, section eyebrows |
| Border | Translucent Hairline / Light Rule | `rgba(255,255,255,0.10)` | `#E5E5E5` | Card edges, row dividers, top-bar hairline |
| Interactive Blue | Signal Blue | `#5FA1F3` | `#006BFF` | Focus rings, active pane accent, links, switches |
| Solid Blue | Deep Signal Blue | `#2466C3` (hover `#2158A7`) | `#006BFF` (hover `#0059D6`) | Solid blue action controls |
| Success | Emerald Signal | `#00C758` / `#7BF1A8` | `#00C758` | Saved badges, positive terminal status |
| Destructive | Coral Red | `#FF6568` | `#E40014` | Close hover, error states, destructive actions |

## 3. Typography

- **UI Sans**: `"Geist", "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif`
- **Terminal & Code Mono**: `"Geist Mono", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace`
- **Scale** (tuned for desktop terminal legibility):
  - `12px` (`0.75rem`): Keycap badges, compact metadata
  - `14px` (`0.875rem`): Subtitles, secondary descriptions, compact chrome
  - `15px` (`0.9375rem`): Navigation items, pills, form controls
  - `16px` (`1rem`): Primary option labels and body text
  - `18px` (`1.125rem`): Modal/section headers (`font-weight: 600`)
- **Weights**: `400` (body), `500` (buttons, tabs, labels), `600` (section titles).

## 4. Component Styles

- **Primary Action Buttons**: High-contrast inverted treatment (`#FAFAFA` fill with `#0A0A0A` text in dark mode; `85%` opacity on hover; `2px` solid blue focus outline offset by `2px`).
- **Ghost & Pill Controls**: Softly rounded (`6px`–`16px`), transparent resting state, `rgba(255,255,255,0.06)` hover wash, `3px` translucent blue focus ring.
- **Grouped Settings Cards**: `#171717` elevated container, `10px` radius, `1px` `rgba(255,255,255,0.10)` border, internal rows separated by `1px` hairlines with label + muted subtitle on the left and right-aligned controls on the right.
- **Toggle Switches**: Smooth pill track (`40×22px`) transitioning from neutral muted track to Signal Blue (`#5FA1F3`) with a crisp circular thumb.
- **Motion**: `150ms cubic-bezier(0.4, 0, 0.2, 1)` for all hover, focus, and toggle transitions.

## 5. Layout Principles

- **Unified Edge-to-Edge Terminal**: Single-pane terminals fill the window seamlessly with `14px` inner text padding and zero inset box border. Split panes divide with a `1px` hairline and a `2px` Signal Blue top indicator on the active pane.
- **Frameless Chrome**: Single `44px` draggable top bar with integrated window controls, session pill, tab pills, and quiet utility actions separated by a single `1px` bottom hairline.
- **Warp Ambient Backdrop**: Soft, low-opacity radial mesh glow behind the translucent canvas (`backdrop-filter: blur(22px)` on floating overlays) that adds depth without reducing text contrast.

## 6. Design System Notes for Generation

> Use the **ui-sdk.dev** neutral monochrome palette (`#0A0A0A` background, `#101010` canvas, `#171717` cards, `#262626` active pills, `#FAFAFA` primary text, `#A1A1A1` muted text, `rgba(255,255,255,0.10)` hairline borders, `#5FA1F3` Signal Blue focus/accents) with **Geist / Geist Mono** typography at a `16px` UI base scale. Keep controls quiet (`6%` hover wash, `150ms cubic-bezier(0.4, 0, 0.2, 1)` transitions), use high-contrast inverted primary buttons, and pair with Warp's subtle translucent ambient gradient behind the edge-to-edge terminal canvas.
