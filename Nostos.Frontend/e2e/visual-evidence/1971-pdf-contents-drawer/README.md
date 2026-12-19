# #1971 — PDF contents drawer matches EPUB and audio

Before is `origin/main` at `70c80625`; After is the PR branch. Both production
builds were served against the same fresh backend with the same seeded PDF: a
24-page generated PDF with a 16-entry, two-level embedded outline, open on
page 1 with the Contents drawer open.

- Desktop: 1280×800, light and dark.
- Phone: 390×844, light and dark.
- Light and dark use `localStorage['nostos.theme']`.
- 1× device scale, captured at 1:1.

| | Before | After |
| --- | --- | --- |
| Drawer width, desktop | 232 px (pdf.js sidebar) | 380 px (shared drawer) |
| Drawer width, phone | 197 px | 390 px (full width) |
| Rows | 1 px rule above every row, fixed `1.5rem` indent, uniform weight | shared `ReaderTocPanel`: no row rules, muted indented children, tinted active row, 8 px radius |
| Header | none (pdf.js header hidden) | "Contents" + close button |

Real-browser check on After: the shared drawer shows all 16 outline entries
(including children), clicking "The Culture Industry…" jumps to page 14 and
closes the drawer, and reopening marks that nested row active. No page errors.
