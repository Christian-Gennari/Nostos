# To read — add a book from your library (#2044)

Production build served by `scripts/preview.mjs` (SelfHosted, read-only) with
`NOSTOS_PREVIEW_API=http://127.0.0.1:5310` pointed at the worktree backend and
its seeded database. Viewports 1280×900 and 390×844, light and dark themes.

- `before-*.png` — untouched `origin/main` (9f9c30b6) production build.
- `after-*.png` — PR head production build: the "From your library" button
  beside the quick-add row.
- `after-picker-*.png` — the same build with the "Add from your library" picker
  open; library books already on the list show "On your list" and are disabled.

## Seed

The worktree database (`Nostos.Backend/nostos.db`, copy of the seeded library
with 78 books) had six To read entries created through the backend API on port
5310: two Next up ("The Magic Mountain" linked to its library book, and
"Essays" with a close-match suggestion) and four Someday ("Candide", "Fictions"
linked to their library books, "The Rings of Saturn", "Pedro Páramo").

## Commands

```bash
# Backend (worktree)
cd Nostos.Backend
dotnet run --urls http://127.0.0.1:5310 --no-launch-profile

# Before (clean origin/main), from Nostos.Frontend/
npm run build
NOSTOS_PREVIEW_API=http://127.0.0.1:5310 npm run preview -- shots \
  --out <before-dir> --paths /library/to-read --widths 1280,390 --themes light,dark

# After (PR head), from Nostos.Frontend/
npm run build
NOSTOS_PREVIEW_API=http://127.0.0.1:5310 npm run preview -- shots \
  --out <after-dir> --paths /library/to-read --widths 1280,390 --themes light,dark

# Picker open: preview serve + Playwright clicking "From your library"
npm run preview -- serve --port 4311
# (script opens /library/to-read at 1280×900 and 390×844, light and dark,
#  clicks "From your library", waits for .picker-row, screenshots the viewport)
```
