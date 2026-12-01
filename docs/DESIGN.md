# Design notes

How the interface is built, and which outside references shaped which decision.

The constraint behind every choice: **the project has zero dependencies and no build step**, so `npm start` works straight after cloning. Component libraries were therefore used as *references*. Their behaviour and anatomy were re-implemented in a few hundred lines. Nothing was installed.

## Design system

| Layer | File | Notes |
|---|---|---|
| Tokens | [public/css/tokens.css](../public/css/tokens.css) | Primitives (raw values), then semantic tokens (what each value is for), in light and dark. Components only use semantic tokens. |
| Components | [public/css/app.css](../public/css/app.css) | Buttons, filter bar, multi-select, badges, panels, health strip, tables, popovers, drawer, command menu, toasts, charts. |
| Icons | [public/js/icons.js](../public/js/icons.js) | 44 Lucide icons (ISC), copied in with their licence header. |
| Type | [public/fonts/](../public/fonts) | Geist and Geist Mono variable fonts (SIL OFL, licence included), self-hosted and preloaded. |

**Typography.**
- Geist for the interface. Geist Mono only for data and measurements: dates in lists, region codes, axis ticks, thresholds.
- Display tracking −0.035em.
- Sentence case everywhere, no tracked capitals.
- 12px is the floor, used only for axis ticks and key hints.

**Colour.**
- The interface is warm neutrals with one near-black ink.
- One accent, blue, used only for focus rings and links. Primary buttons use the ink colour.
- Status colours (good, warning, critical) are reserved for status and always come with an icon and a label.
- Chart series use a palette validated for colour-blind separation in both themes. Colours are assigned to services alphabetically, so a service keeps its colour under every filter.
- Dark mode has its own steps rather than an inversion.

**Spacing and shape.**
- 4px grid.
- Radii follow Geist's "materials" ladder:
  - 6px for controls (buttons, inputs, menu items)
  - 12px for panels, menus and the command menu
  - 16px for the full-height drawer
- Panels have a 1px hairline and at most a 1px resting shadow. Larger, translucent shadows are used only on things that float (popovers, drawer, toasts, command menu).

**Composition.**
- Everything an ops lead acts on sits above the fold.
- **Left column (what to do):** the headline sentence and the incident card with its 30-day charts.
- **Right column (the evidence):** the daily health strip and data quality at a glance.
- The two columns are roughly equal in height.
- Detail follows below: key numbers, the trend chart, the services table, the full data-quality log beside the rules, and the records.

**The incident card reads like an incident report.** It answers, in order:
1. **What changed:** before → after.
2. **How bad:** extra failed requests, rounded because it is an estimate, with its arithmetic shown underneath.
3. **When:** a three-step timeline read off the daily strip.
4. **Why not load:** traffic context.
5. **What it looks like:** charts with a dashed normal line.

The card uses CSS container queries, so it lays itself out by its own width (side by side when wide, stacked when narrow). It holds up in the overview column, on tablets and in print, where window-width breakpoints would have let blocks overlap.

**Reference lines are dashed on purpose.** Gridlines are solid hairlines. A dashed line means "threshold or reference", which is exactly what a service's normal level is.

**Print.** Printing switches to the light theme, drops every control, keeps the three key numbers side by side and stops panels breaking across pages. "Print or save as PDF" is in the command menu.

**Motion.**

| Interaction | Curve and duration |
|---|---|
| Responses | `cubic-bezier(0.23, 1, 0.32, 1)` |
| Drawer | `cubic-bezier(0.32, 0.72, 0, 1)`, 420ms |
| Press feedback | scale 0.97, 120ms |
| Popovers and tooltips | 150ms, scaled from the trigger's corner |
| Toasts | 400ms in, 200ms out |

- Only `transform` and `opacity` animate.
- Hover effects apply only on devices with a fine pointer.
- Reduced motion keeps fades and drops movement.
- The command menu opens with no animation, because it is used many times a day.

## Where each reference was used

Where two references do the same job, only one was used.

| Job | Used | Skipped as duplicates | What was taken |
|---|---|---|---|
| Visual direction | Taste Skill | — | Geist for software UIs, tight display tracking, warm neutrals with one ink, one accent, panels with hairlines and no shadow, no violet or gradient accents in the interface |
| Quality review | Impeccable | — | Avoided its listed anti-patterns: a one-sided colour bar on a rounded card (the old alert had one), unicode glyphs used as icons (the old ▲◆● markers), decorative blur (the old sticky bar), nested cards, eyebrow labels above headings. Also: `text-wrap: balance` on headings and themed selection, caret and scrollbar. |
| Palette and product fit | UI UX Pro Max | — | Status page and analytics guidance: operational green, incident red, amber warnings; a table fallback for every chart; never tell series apart by hue alone (hence solid vs dashed in the comparison charts) |
| Motion | Emil Kowalski's skills, Motion | React Spring | The curves, durations, press scale, interruptible toasts, no animation on the command menu, reduced-motion handling |
| Components | shadcn/ui | Mantine, Chakra UI, daisyUI | Component anatomy and token naming (surface, muted, line, ring) |
| Accessible behaviour | Radix UI | React Aria, Base UI | Popover (Esc, outside click, focus return), tooltip (delay on hover, instant on focus), dialogs (inert background, focus trap), tabs and toggle groups with roving focus |
| Styling scale | Tailwind CSS | UnoCSS | The 4px spacing scale and type steps, as CSS variables |
| Tokens | Style Dictionary | Penpot (token export) | Primitive → semantic → component layering in `tokens.css` |
| Icons | Lucide | Phosphor | 44 icons, consistent 1.75 stroke |
| Positioning | Floating UI | — | `place()`: offset, flip to the other side, shift inside the viewport |
| Toasts | Sonner | — | Stacked, pause on hover, Undo action, interruptible CSS transitions |
| Drawer | Vaul | — | Side sheet on desktop; bottom sheet with swipe-to-close on phones |
| Tables | TanStack Table | — | Column definitions that say how to read their value, table-owned sort state, `aria-sort` headers |
| Multi-select | Radix Popover + shadcn combobox pattern | — | The services filter: searchable checkbox list with status icons, an "Only" shortcut per row, at least one service always kept, ticks updated in place so keyboard focus never jumps |
| Form validation | React Hook Form | — | Validate on submit, then live as the user edits; `aria-invalid` and a linked error message |
| Charts | Recharts | — | Area wash under the focused series, crosshair tooltip listing every series, active dots. Drawn in plain SVG. |
| Browser QA | Playwright | — | Driving every flow in light, dark and phone layouts, checking for console errors and horizontal overflow |
| Audit | Lighthouse | — | Desktop scores 100 in all four categories. Mobile scores 100 for accessibility, best practices and SEO; performance varied 69–98 between runs on the same code (machine noise). Layout shift went from 0.70 to 0, and blocking time dropped once icons were parsed once and the records table was built only when opened. |
| Material system | Vercel Geist (materials, colours) | — | The 6/12/16px radius ladder, translucent shadows, borders drawn once, the 100–1000 colour-step roles (background, border, text) behind the semantic tokens |
| Health strip | Tremor Tracker | — | Equal-width day cells in a single row, about 2px gaps, rounded outer ends, an instant tooltip per cell. Tremor's version has no accessibility handling, so each row's button here carries a text summary ("8 critical, 2 elevated of the last 30 days") and the cells are hidden from screen readers. |
| Page transitions | View Transitions API (browser built-in) | Motion's layout animations | A 180ms cross-fade when the data changes. Skipped while a menu or the drawer is open, so rapid clicks are never swallowed. |
| Incident anatomy | UI UX Pro Max (status page / incident guidance) | — | Severity badge, incident timeline, impact in user terms, a "normal" reference band on charts |
| Keyboard flow | Linear-style list navigation | — | <kbd>J</kbd>/<kbd>K</kbd> steps through services in the drawer, worst first, and keeps the URL in sync so the current service can be shared |

**Not used, and why.**
- *dnd kit, Swiper, Uppy, Tiptap, React Flow, TanStack Virtual, React Hook Form's full API.* Nothing on this page is reordered, swiped, uploaded, rich-text edited, drawn as a node graph, or long enough to need virtualising.
- *Magic UI.* Its glow and shimmer effects are the decoration Taste and Impeccable warn against on a page people work in.
- *GrapesJS, Penpot, Excalidraw.* Design tools, not code. The layout was designed directly in code and checked with screenshots.
- *Storybook and Testing Library.* Both are React tooling. Components are checked in the real page with Playwright, and data logic with `node:test`.
