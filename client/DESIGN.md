# Café QR — Design System

Five principles, enforced across every page. Tokens live in
`tailwind.config.js` + `src/index.css`; shared components in `src/components/ui.jsx`.

## 1 · Visual hierarchy

Four type levels, always in this order of importance:

| Level | Class | Size | Use for |
|---|---|---|---|
| Display | `text-display` / `h-display` | 32px serif bold | Page titles (`PageHeader`), login hero |
| Title | `text-title` / `h-title` | 20px semibold | Card / section / modal titles, stat values |
| Body | `text-body` / `h-body` | 14px | Content, inputs, buttons |
| Caption | `text-caption` / `h-caption` | 12px | Labels, meta, badges, hints |

Color hierarchy (3 steps): primary 100% → `text-secondary` (70%) → `text-tertiary` (50%).
Labels use `h-label` (caption, bold, uppercase, tracked).

## 2 · 8-point grid

All layout spacing is a multiple of 8px: **8 · 16 · 24 · 32 · 40 · 48 · 64**
(Tailwind: `p-2 p-4 p-6 p-8 p-10 p-12 p-16`, `gap-2 gap-4 gap-6`, `mt-2 mt-4 mt-6`…).

- ✅ `p-4`, `gap-4`, `mb-6`, `space-y-4`
- ❌ `p-3`, `gap-2.5`, `mt-5`, `px-3.5`
- Micro-exception: 4px (`p-1`/`py-1`/`gap-1`) **only inside badges & count pills**,
  and 2px (`mt-0.5`) only for icon optical alignment. Never for layout rhythm.
- Component sizes (`w-60`, `h-36`, `w-11` toggle) are not spacing — they stay as-is.

## 3 · 4 font sizes, not 10

Only these exist in the built CSS: `text-caption` (12) · `text-body` (14) ·
`text-title` (20) · `text-display` (32). Never use `text-xs/sm/base/lg/xl/2xl`
or arbitrary `text-[11px]` — they are removed from the scale.

## 4 · Layered glass

| Layer | Class | Use for |
|---|---|---|
| Subtle | `glass-1` | Cards, chips, totals boxes, skeleton cards |
| Standard | `glass-2` | Sticky headers, floating action bar, tab bars |
| Floating | `glass-3` | Modals, sheets, drawers, menus, confirm dialogs |
| Dark | `glass-dark` | Sidebar, customer header, login brand panel |

Always pair glass with its shadow (`shadow-glass-1/2/3`) and a border — both are
baked into the classes. Inputs use `bg-white/80 + backdrop-blur` (see `inputBase`).

## 5 · Ambient light

- `AmbientBackground` (`src/components/Ambient.jsx`) renders 3 warm orbs
  (gold / brown / rose) + vignette behind everything, drifting over 24s.
- Cards glow on hover: add `card-ambient` (or `hover` prop on `Card`).
- Headers/bars get a gold gradient underline; the customer bottom bar uses
  `shadow-ambient-top`.
- `prefers-reduced-motion`: orbs go static (still warm, no drift).

## Quick checklist for new UI

1. Title → `h-title` or `text-title`; meta → `text-caption text-secondary`.
2. Spacing → only 8/16/24/32/48/64. When in doubt, `p-4` / `gap-4`.
3. Font size → one of the 4. No arbitrary pixel sizes.
4. Surface → `glass-1/2/3` (or `Card`/`Modal` which already include it).
5. Interactive card → `card-ambient` for the warm hover glow.
