# Modal shell native dialog

Production-build Chromium captures for #1862 item 1 (`app-modal-shell` on a
native `<dialog>` + `showModal()`), at device scale 1. **Before** is a build of
`origin/main` at `256a5212`; **after** is the PR head. Both use the same fresh
seeded backend and the preview server.

- `sheet-*` — Library → Add book → Add manually, the sheet variant with its full
  form.
- `dialog-*` — `/ui-catalogue` → Open modal example, the compact dialog variant.

Each state is captured at 1280×900 and 390×844, in light and dark themes.

| State | Before | After |
| --- | --- | --- |
| Sheet, desktop, light | [Before](sheet-desktop-light-before.png) | [After](sheet-desktop-light-after.png) |
| Sheet, desktop, dark | [Before](sheet-desktop-dark-before.png) | [After](sheet-desktop-dark-after.png) |
| Sheet, phone, light | [Before](sheet-phone-light-before.png) | [After](sheet-phone-light-after.png) |
| Sheet, phone, dark | [Before](sheet-phone-dark-before.png) | [After](sheet-phone-dark-after.png) |
| Dialog, desktop, light | [Before](dialog-desktop-light-before.png) | [After](dialog-desktop-light-after.png) |
| Dialog, desktop, dark | [Before](dialog-desktop-dark-before.png) | [After](dialog-desktop-dark-after.png) |
| Dialog, phone, light | [Before](dialog-phone-light-before.png) | [After](dialog-phone-light-after.png) |
| Dialog, phone, dark | [Before](dialog-phone-dark-before.png) | [After](dialog-phone-dark-after.png) |

The refactor is visually neutral: the phone sheet screenshots are pixel-identical,
and the desktop/dialog captures differ only by the sub-pixel rendering of the
scrim and backdrop blur (maximum channel delta ≤ 6/255).
