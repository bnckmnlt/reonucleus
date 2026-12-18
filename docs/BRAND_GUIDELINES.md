# Reonucleus Brand &amp; Design System Guidelines

## Logo Concept

The **Reonucleus** mark—**Split Nucleus**—represents a nested binary-split terminal layout framing an **Electric Indigo** (`#818CF8` &rarr; `#6366F1`) central core. Three rounded monochrome panes surround a true circular negative-space cutout around the nucleus, symbolizing multi-pane composition unified around local AI intelligence.

All official brand assets are authored cleanly on vector grids, adapt wordmarks automatically across GitHub/OS Light and Dark surfaces, and maintain crisp silhouette separation down to `16×16px` taskbar and favicon scale.

---

## Official Vector &amp; Icon Assets

Brand sources are stored in [`.design/logo/`](../.design/logo/) and packaged desktop icons live in [`src-tauri/icons/`](../src-tauri/icons/):

| Asset | File | Recommended Usage |
| --- | --- | --- |
| **App Icon / Symbol (Split Nucleus)** | `.design/logo/reonucleus-symbol.svg` | Desktop app tile, taskbar icon, favicon, About header |
| **Horizontal Lockup (Light &amp; Dark Adaptive)** | `.design/logo/reonucleus-horizontal.svg` | README masthead, documentation headers, release banners |
| **Native Desktop Icons** | `src-tauri/icons/icon.png`, `icon.ico`, `32x32.png`, `128x128.png` | Linux `.desktop` launcher &amp; Windows PE executable resource icon |

---

## Color System (`ui-sdk.dev × Warp`)

Reonucleus fuses the quiet monochrome precision of **`ui-sdk.dev`** with **Warp&apos;s** soft translucent ambient-gradient terminal backdrop. Neutral hairlines (`rgba(255,255,255,0.10)` dark / `#E5E5E5` light) separate chrome and panes while **Signal Blue** (`#5FA1F3` / `#006BFF`) and **Electric Indigo** (`#6366F1` / `#818CF8`) mark active focus, pane indicators, and primary controls.

### Semantic UI Tokens

| Role | Dark Mode | Light Mode | Usage |
| --- | --- | --- | --- |
| Background | `#0A0A0A` | `#FFFFFF` | Deepest window base, input wells |
| Canvas | `#101010` | `#F8F8F8` | Primary terminal &amp; top-bar canvas |
| Surface (Card / Modal) | `#171717` | `#FFFFFF` | Solid settings modal, grouped cards, dialogs |
| Accent Surface | `#262626` | `#F5F5F5` | Hover washes, segmented pills, active badges |
| Text Primary | `#FAFAFA` | `#0A0A0A` | Primary labels, active tabs, terminal foreground |
| Text Secondary | `#A1A1A1` | `#525252` | Subtitles, secondary descriptions |
| Text Muted | `#737373` | `#737373` | Placeholders, keycaps, section eyebrows |
| Border Hairline | `rgba(255, 255, 255, 0.10)` | `#E5E5E5` | `1px` dividers, card borders, split hairlines |
| Signal Blue | `#5FA1F3` | `#006BFF` | Focus rings, active tab/pane accents, toggles |
| Brand Nucleus Indigo | `#818CF8` | `#4F46E5` | Split Nucleus core, horizontal lockup accent |
| Success | `#00C758` / `#7BF1A8` | `#00C758` | Installed tools, verified SHA-256 status |
| Destructive | `#FF6568` | `#E40014` | Close hover, error alerts, destructive controls |

### Curated Terminal Theme Presets (WCAG AA `4.5:1` TUI Contrast)

Every theme enforces `@xterm/xterm` `minimumContrastRatio: 4.5` and dynamic WCAG button foreground calculation (`src/treeUtils.ts`) so interactive editors (`nano`, `vim`, `htop`) and buttons remain legible:

| Preset | Tone | Surface Character |
| --- | --- | --- |
| **Obsidian Glass** | Dark | Neutral carbon base with subtle electric-indigo/blue radial ambience |
| **Nordic Frost** | Dark | Cool slate-arctic midnight tones with crisp desaturated ice accents |
| **Cyber Dusk** | Dark | Muted twilight violet-indigo atmosphere tuned for long coding sessions |
| **Solid Graphite** | Dark | Zero-translucency matte studio dark surface for maximum focus |
| **Daylight Paper** | Light | Crisp neutral paper white with high-contrast carbon ink and deep signal blue |
| **Cloudy Mist** | Light | Soft overcast stone-blue light canvas with gentle cool-mist ambient gradient |
| **One Dark** | Dark | Classic Atom/VS Code dark slate palette with restrained ambient glow |
| **Retro CRT** | Dark | Desaturated phosphor-amber/emerald terminal nostalgia without eye-straining neon |

---

## Typography &amp; Surface Hierarchy

- **UI Sans**: `"Geist", "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif` — `16px` primary option base scale (`12px` keycaps, `14px` descriptions, `15px` controls, `16px` labels, `18px` modal headers).
- **Terminal Mono (Nerd Font Compatible)**: Selectable in **Settings → Typography** across `JetBrainsMono Nerd Font`, `FiraCode Nerd Font`, `CaskaydiaCove Nerd Font`, `GeistMono Nerd Font`, `MesloLGS NF`, and `Hack Nerd Font` with automatic system monospace fallback.
- **Solid Modals vs. Glass Floating Panels**: Settings and Onboarding dialogs always stay **solid and opaque** for effortless reading, while floating overlays (`Alt+F`, `Ctrl+R`, `Alt+A`, `Ctrl+P`) scope `backdrop-filter` strictly under `:root[data-surface="glass"]`—never on `.app-shell`—preserving 60fps compositor performance on WebKitGTK and WebView2.
- **Motion**: Explicit `transform` and `opacity` transitions (`150ms cubic-bezier(0.4, 0, 0.2, 1)`), subtle `scale(0.96)` active press feedback, and full `@media (prefers-reduced-motion: reduce)` respect.

For internal implementation tokens used during UI development, see [`.design/DESIGN.md`](../.design/DESIGN.md).
