---
name: UI/UX Precision Systems
description: Enforce a strict 4px/8px spatial grid, modular typographic scale, WCAG AA contrast, 60fps GPU-composited spring physics, and zero generic AI slop across web and desktop interfaces.
category: ui-ux
triggers:
  - ui
  - ux
  - design
  - component
  - layout
  - tailwind
  - css
  - motion
  - accessibility
tags:
  - design-system
  - 4px-grid
  - wcag-aa
  - spring-motion
  - tailwind-v4
tools:
  - workspace_read
  - workspace_write
  - browser_inspect
version: 1.0.0
---

# UI/UX Precision Systems

Build high-craft, deterministic interfaces engineered for developer clarity, tactile responsiveness, and accessibility.

## 1. Spatial Grid & Layout Discipline (4px / 8px)

- Align all padding, margin, gap, radius, and control height values strictly to the 4px/8px scale:
  - `4px` (`gap-1`, `p-1`): tight inline icon-to-label pairing.
  - `8px` (`gap-2`, `p-2`): compact chip spacing, dense toolbars, table cells.
  - `12px` (`gap-3`, `p-3`): form control rows, secondary cards.
  - `16px` (`gap-4`, `p-4`): panel interiors, primary card padding.
  - `24px` (`gap-6`, `p-6`): section cadence, modal interiors.
  - `32px` (`gap-8`, `p-8`): top-level view framing.
- Avoid arbitrary pixel offsets (`13px`, `19px`, `27px`) and cramped 1px borders without breathing room.
- Ensure zero horizontal overflow at both desktop (`1440×900`) and mobile (`390×844`) viewports; maintain `>= 40px` touch/click targets on primary mobile actions.

## 2. Modular Typography & Hierarchy

- Pair `Plus Jakarta Sans` / `Space Grotesk` for headings and UI labels with `JetBrains Mono` for file paths, git SHAs, API routes, diff hunks, and token counters.
- Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) on all live counters, latency readouts, cost figures, and progress percentages so numbers never jitter during streaming updates.
- Follow clear hierarchy:
  - View title: `20px–24px` (`text-xl` / `text-2xl`), tight tracking (`-0.02em`), `font-semibold`.
  - Section title: `14px` (`text-sm`), `font-semibold`.
  - Body / descriptions: `13px–14px`, comfortable line-height (`1.5`), muted secondary ink.
  - Micro labels / badges: `11px` (`text-[11px]`) or `12px` (`text-xs`) uppercase mono only for concise metadata tags.

## 3. Color, Contrast & Theme Parity

- Enforce WCAG AA contrast across dark obsidian and light surfaces:
  - Normal body copy: `>= 4.5:1` contrast ratio against its immediate surface.
  - Large headings, icons, and interactive borders: `>= 3.0:1`.
- Never place low-opacity muted text on translucent glass without verifying legibility in both themes.
- Reserve saturated accent colors exclusively for primary actions, active selections, and semantic status (`ok`, `warn`, `danger`).

## 4. 60fps Critically Damped Spring Motion

- Animate **only** GPU-composited properties: `transform` (`translate3d`, `scale`) and `opacity`. Never animate `width`, `height`, `top`, `left`, or `box-shadow` in continuous transitions.
- Use a critically damped spring curve (`cubic-bezier(0.22, 1, 0.36, 1)`) with `150ms–240ms` durations for drawers, tabs, popovers, and inline status banners.
- Always honor `@media (prefers-reduced-motion: reduce)` and `[data-reduced-motion="true"]` by collapsing durations to `0ms` / `1ms` and disabling non-essential motion.

## 5. Accessibility & Zero AI Slop Checklist

- Provide real `<button type="button">`, `<label>` associations, `aria-expanded` / `aria-pressed` / `aria-label` on icon buttons, and visible `:focus-visible` outlines.
- Every data view must handle **loading**, **empty**, **error**, and **populated** states cleanly without hardcoded mock rows, fake progress bars, or placeholder telemetry.
- Verify rendered views visually across desktop and mobile viewports with zero uncaught console errors.
