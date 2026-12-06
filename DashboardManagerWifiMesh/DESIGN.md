# DESIGN.md — MSMS Dark Industrial Operations System

## Aesthetic Direction
**Flat Dark Industrial Console** — inspired by Grafana, Linear, and hardware logic analyzers. Zero photographic backgrounds, zero glassmorphism blur, zero bleeding neon border glows, zero decorative icon tiles. Visual hierarchy comes from tonal elevation, crisp `1px` structural hairlines, tabular numbers, and disciplined semantic status color.

## Color Tokens (`palette.mode = "dark"`)
| Token | Value | Usage |
|---|---|---|
| `canvas` | `#0B0F17` | Main viewport background |
| `shell` | `#0F141F` | Sidebar and sticky top navigation bar |
| `surface` | `#131A27` | Primary cards, tables, panels (`1px solid #222D40`) |
| `surfaceElevated` | `#1A2334` | Popovers, menus, dialogs, row hover (`1px solid #2D3B54`) |
| `surfaceRecessed` | `#0D121C` | Form inputs, code blocks, chart well (`1px solid #263348`) |
| `textPrimary` | `#F1F5F9` | Headings, KPI values, primary cell text (>14:1 on `surface`) |
| `textSecondary` | `#94A3B8` | Supporting labels, metadata (>6.5:1 on `surface`) |
| `textMuted` | `#7B8CA6` | Table headers, timestamps, hints (>4.6:1 on `surface`) |
| `accent` | `#38BDF8` | Active nav indicator, primary action buttons, focus ring |
| `success` | `#22C55E` | Online, connected, healthy, OTA complete |
| `warning` | `#F59E0B` | Weak RSSI, degraded link, caution |
| `error` | `#EF4444` | Offline, fault alert, packet loss, destructive actions |

## Typography
- **UI Sans:** `Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`
- **Data Monospace:** `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` with `font-variant-numeric: tabular-nums` (used strictly for MAC addresses, IPs, RSSI, Hz, bytes, timestamps, error codes, and live numeric telemetry).
- **Scale (fixed `rem`):** Page `h1`: `1.25rem` (20px/600) · Section `h2`: `0.95rem` (15px/600) · Body/Cells: `0.875rem` (14px/400) · Table headers/labels: `0.75rem` (12px/600 uppercase `0.05em` tracking) · KPI values: `1.5rem` (24px/700 tabular).

## Surface & Component Rules
- **Borders:** `1px solid #222D40` (structural) / `1px solid #2D3B54` (interactive hover). Never colored neon border blooms or `border-left > 1px` on cards.
- **Shadows:** `none` on cards/panels/sidebar/topbar. Soft offset shadow `0 8px 24px rgba(0, 0, 0, 0.4)` reserved strictly for floating menus and dialogs.
- **Icons:** Bare `16px` monochrome icons for navigation and compact status dots (`6–8px`). No `32–48px` boxed/glowing icon tiles on cards, headers, or table rows.
- **Focus & Motion:** Explicit `2px solid #38BDF8` `:focus-visible` outline (`outline-offset: 2px`), `150ms` transitions on explicit properties only, and `@media (prefers-reduced-motion: reduce)` respected globally.
