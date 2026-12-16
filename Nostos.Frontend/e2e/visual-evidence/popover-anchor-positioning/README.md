# Menus and popovers: native popover + CSS Anchor Positioning

Production-build Chromium captures for #1862 item 2, at device scale 1.
**Before** is `origin/main` at `43c92f97`; **After** is the PR head. Both use a
fresh seeded backend and the built frontend.

- `menu-*` — `/ui-catalogue` → Menu → Action menu (`More actions`).
- `settings-*` — `/ui-catalogue` → Settings popover (`View settings`).
- `topic-picker-*` — `/ui-catalogue` → Topic picker popover (`Add a topic`).
- `popover-inside-dialog-*` — Reader → Save passage dialog → `Add a topic`. The
  picker opens in the top layer above the modal `<dialog>`.

Each state is captured at 1280×800 (desktop) and 390×844 (phone), in light and
dark themes.

## Menu

| State | Before | After |
| --- | --- | --- |
| Desktop, light | [Before](menu-desktop-light-before.png) | [After](menu-desktop-light-after.png) |
| Desktop, dark | [Before](menu-desktop-dark-before.png) | [After](menu-desktop-dark-after.png) |
| Phone, light | [Before](menu-phone-light-before.png) | [After](menu-phone-light-after.png) |
| Phone, dark | [Before](menu-phone-dark-before.png) | [After](menu-phone-dark-after.png) |

## Settings popover

| State | Before | After |
| --- | --- | --- |
| Desktop, light | [Before](settings-desktop-light-before.png) | [After](settings-desktop-light-after.png) |
| Desktop, dark | [Before](settings-desktop-dark-before.png) | [After](settings-desktop-dark-after.png) |
| Phone, light | [Before](settings-phone-light-before.png) | [After](settings-phone-light-after.png) |
| Phone, dark | [Before](settings-phone-dark-before.png) | [After](settings-phone-dark-after.png) |

## Topic picker popover

| State | Before | After |
| --- | --- | --- |
| Desktop, light | [Before](topic-picker-desktop-light-before.png) | [After](topic-picker-desktop-light-after.png) |
| Desktop, dark | [Before](topic-picker-desktop-dark-before.png) | [After](topic-picker-desktop-dark-after.png) |
| Phone, light | [Before](topic-picker-phone-light-before.png) | [After](topic-picker-phone-light-after.png) |
| Phone, dark | [Before](topic-picker-phone-dark-before.png) | [After](topic-picker-phone-dark-after.png) |

## Popover inside dialog

| State | Before | After |
| --- | --- | --- |
| Desktop, light | [Before](popover-inside-dialog-desktop-light-before.png) | [After](popover-inside-dialog-desktop-light-after.png) |
| Desktop, dark | [Before](popover-inside-dialog-desktop-dark-before.png) | [After](popover-inside-dialog-desktop-dark-after.png) |
| Phone, light | [Before](popover-inside-dialog-phone-light-before.png) | [After](popover-inside-dialog-phone-light-after.png) |
| Phone, dark | [Before](popover-inside-dialog-phone-dark-before.png) | [After](popover-inside-dialog-phone-dark-after.png) |

The menu, topic picker and dialog captures are visually neutral in both themes:
the same `.nostos-surface` box paints in the top layer, and the desktop menu
and topic picker keep the same placement relative to their triggers. The
settings popover now hangs directly under its trigger (before it landed at the
left edge of the viewport in the catalogue example), and the phone widths keep
the existing bottom-sheet / shared modal sheet appearance. The dark captures
confirm all four surfaces keep their theme tokens (`--bg-surface`,
`--border-color`, `--shadow-glass-lg`).
