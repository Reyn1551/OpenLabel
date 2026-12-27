# Design system

This document defines OpenLabel's Swiss Cobalt palette (light mode default, calibrated dark mode) and hybrid studio layout: edge-docked panels paired with visual dataset previews. Token values live in `src/styles/index.css`; component rules live in `src/ui/primitives.tsx` and `src/ui/heavy.tsx`.

## Principles

1. Keep the canvas dominant. Inside project routes, stacked chrome collapses into one 44px top bar, a visual left filmstrip, a centered bottom floating dock, and a flush edge-docked right inspector with one-click Focus mode (`\`).
2. Design for local-first operation. Every action completes on device without network round trips, while Local-first status and storage usage stay visible.
3. Enforce WCAG 2.2 AA contrast and keyboard access across every flow. Destructive actions use an accessible in-app `ConfirmDialog` rather than native `window.confirm()` alerts.
4. Density shifts control sizing and padding (`comfortable` vs `compact`), never font size.

## Tokens: Swiss Cobalt

All text, accent, and boundary pairs were verified against WCAG 2.2 relative luminance `(L1 + 0.05) / (L2 + 0.05)`. Light mode is the default.

### Light (default): cool engineered bone

| Token | Value | Contrast / Purpose |
| --- | --- | --- |
| `--bg` | `#f4f6f9` | page background |
| `--surface` | `#fbfcfe` | cards, panels, rails |
| `--surface-2` | `#e9edf3` | recessed rows, table heads, hover |
| `--surface-3` | `#dde3ec` | pressed wells |
| `--canvas-bg` | `#e4e9f1` | neutral image stage |
| `--border` | `#d8dfe9` | hairline structural rule |
| `--border-strong` | `#7f8a9e` | control boundary (3.39:1 on surface) |
| `--fg` | `#151922` | primary ink (17.13:1 on surface) |
| `--muted` | `#525b6c` | secondary text (6.66:1 on surface, 5.82:1 on surface-2) |
| `--accent` | `#1652e8` | Swiss Cobalt primary action (6.01:1 on surface) |
| `--accent-fg` | `#ffffff` | text on primary accent (6.17:1) |
| `--accent-hover` | `#1244c2` | explicit hover state (no brightness filter) |
| `--accent-subtle` | `#e4ecff` | selected rows, active chips |
| `--accent-subtle-fg` | `#1244c2` | text on subtle accent (6.74:1) |
| `--success` / `--warning` / `--error` | `#0b6841` / `#8a5000` / `#b42318` | semantic status text |
| `--draft` | `#ff2e88` | in-progress canvas strokes |

### Dark: calibrated optical carbon

| Token | Value | Contrast / Purpose |
| --- | --- | --- |
| `--bg` | `#12151b` | page background |
| `--surface` | `#191d26` | cards, panels, rails |
| `--surface-2` | `#232936` | recessed, table heads, hover |
| `--surface-3` | `#2d3444` | pressed wells |
| `--canvas-bg` | `#0e1015` | neutral darkroom stage |
| `--border` | `#2d3444` | hairline rule |
| `--border-strong` | `#67738b` | control boundary (3.54:1 on surface) |
| `--fg` | `#eef2f8` | primary bone ink (15.01:1 on surface) |
| `--muted` | `#96a0b3` | secondary text (6.41:1 on surface, 5.53:1 on surface-2) |
| `--accent` | `#5c8fff` | calibrated dark cobalt (5.48:1 on surface) |
| `--accent-fg` | `#071126` | text on accent (6.11:1) |
| `--accent-hover` | `#7aa6ff` | explicit hover state |
| `--accent-subtle` | `#182747` | selected rows, active chips |
| `--accent-subtle-fg` | `#8eb2ff` | text on subtle accent (7.02:1) |

### In-progress shapes and class palette

- In-progress canvas strokes (`CanvasStage.tsx`) draw a black + white + hot-magenta (`#ff2e88`) sandwich so drafts stay readable over any photo.
- Class annotations use the 8-color Okabe-Ito color-blind-safe palette paired with explicit text labels on canvas chips and solid surface class pills in the floating toolbar.

### Type & heading purity

- System-first local sans stack (`Geist`, `Inter`, `Segoe UI Variable Text`, `Segoe UI`, `system-ui`) paired with monospace tabular figures (`font-variant-numeric: tabular-nums`) for counts, F1 metrics, and coordinates.
- Headings always render upright (`font-style: normal`).

## Hybrid Studio & Dashboard Layout

- Unified Project Top Bar (44px): Replaces stacked `AppShell` and `ProjectShell` headers inside project routes with a single bar carrying project breadcrumb, section links, theme toggle, settings shortcut, and project menu.
- Visual Left Filmstrip (`ImageRail`): Edge-docked 2-column visual gallery thumbnails with clean image previews on top and solid-surface metadata below so text contrast remains consistent.
- Floating Bottom Dock (`Toolbar`): Centered above the canvas bottom margin; `CanvasStage` reserves dock height during initial fit so the full image remains visible above the toolbar.
- Edge-Docked Right Inspector & Auto Label Shortcut: Flush right inspector paired with a quick-jump Auto Label status chip and Focus mode toggle (`\`) in the studio navigation strip.
- Asymmetric Visual Gallery (`DashboardPage`): Featured project cover displaying real dataset thumbnails (single cover or 2x2 contact sheet) beside a clean hairline list of remaining projects.

## Motion & Components

- Only explicit properties transition (`background-color`, `border-color`, `color`, `transform`, `opacity`). Hover states use explicit color tokens rather than CSS `brightness()` filters.
- Destructive actions open an accessible `ConfirmDialog` component instead of blocking browser alerts.
