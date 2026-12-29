# To read — group add options behind one Add book button

Production build served by `scripts/preview.mjs` (SelfHosted, read-only) with
`NOSTOS_PREVIEW_API=http://127.0.0.1:5327` pointed at the worktree backend and
its seeded database. Viewports 1280×900 and 390×844, light and dark themes.

- `before-*.png` — baseline `origin/main` (`0ed6e40d`) production build:
  separate inline quick-add inputs and "From your library" button stacked above
  Next up.
- `after-*.png` — PR head production build: one primary **Add book** button
  beside **Discover** in the header, opening straight into Next up and Someday.
- `after-chooser-*.png` — PR head production build with the **Add to To read**
  chooser dialog open, offering **Add manually** and **From your library**.

## Seed

The worktree database (`Nostos.Backend/nostos.db`, copy of the seeded library)
had five To read entries created through the backend API on port 5327:

- **Next up**: *The Philosophy Prescription* (owned), *The Rings of Saturn*
  (unowned, with reason and recommender).
- **Someday**: *Invisible Cities* (unowned, with recommender), *Pedro Páramo*
  (unowned, with reason), *The Magic Mountain* (owned).

## Commands

```bash
# Backend (worktree)
cd Nostos.Backend
DOTNET_hostBuilder__reloadConfigOnChange=false dotnet run --no-build --urls http://127.0.0.1:5327 --no-launch-profile

# Before (baseline origin/main), from Nostos.Frontend/
lg run -- npm run build
NOSTOS_PREVIEW_API=http://127.0.0.1:5327 npm run preview -- shots \
  --out /tmp/nostos-before-grouped-add --paths /library/to-read --widths 1280,390 --themes light,dark

# After (PR head), from Nostos.Frontend/
lg run -- npm run build
NOSTOS_PREVIEW_API=http://127.0.0.1:5327 npm run preview -- shots \
  --out /tmp/nostos-after-grouped-add --paths /library/to-read --widths 1280,390 --themes light,dark

# Chooser open: preview serve + Playwright clicking .reading-list__add
NOSTOS_PREVIEW_API=http://127.0.0.1:5327 npm run preview -- serve --port 4327
```
