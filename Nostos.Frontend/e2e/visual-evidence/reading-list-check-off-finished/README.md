# To read — check off finished books

Production build served by `scripts/preview.mjs` (SelfHosted, read-only) with
`NOSTOS_PREVIEW_API=http://127.0.0.1:5319` pointed at the worktree backend and
its seeded database. Viewports 1280×900 and 390×844, light and dark themes.

- `before-*.png` — baseline `origin/main` (`0ef6873b`) production build: finished
  books on the list only showed "It's in your library" and "Open".
- `after-*.png` — PR head production build: finished books show a quiet
  "Finished" status line and a one-click "Check off" button beside a ghost
  "Open" link, while unfinished and unowned entries remain unchanged.

## Seed

The worktree database (`Nostos.Backend/nostos.db`, copy of the seeded library)
had six To read entries created through the backend API on port 5319:

- **Next up**: *The Brothers Karamazov* (owned, finished — first card),
  *Fictions* (owned, not started), *The Glass Bead Game* (owned, finished).
- **Someday**: *The Picture of Dorian Gray* (owned, finished),
  *Candide* (owned, not started), *The Rings of Saturn* (unowned).

## Commands

```bash
# Backend (worktree)
cd Nostos.Backend
DOTNET_hostBuilder__reloadConfigOnChange=false dotnet run --no-build --urls http://127.0.0.1:5319 --no-launch-profile

# Before (baseline), from Nostos.Frontend/
lg run -- npm run build
NOSTOS_PREVIEW_API=http://127.0.0.1:5319 npm run preview -- shots \
  --out /tmp/nostos-before-shots --paths /library/to-read --widths 1280,390 --themes light,dark

# After (PR head), from Nostos.Frontend/
lg run -- npm run build
NOSTOS_PREVIEW_API=http://127.0.0.1:5319 npm run preview -- shots \
  --out /tmp/nostos-after-shots --paths /library/to-read --widths 1280,390 --themes light,dark
```
