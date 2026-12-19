# Finish all editions modal

Production builds served by throwaway backends seeded through the REST API with
one work of three unfinished editions (Ebook, Audiobook, Physical).

**Before** (`before-book-page-*.png`) is `origin/main` at `0fffd774`: choosing
Finished finishes only that edition immediately, with no question. **After**
(`modal-*.png`) is the PR build: choosing Finished opens the three-outcome
modal from the book page, and the same modal opens from the Library card's
finished action.

Each state is captured at device scale 1:

- `before-book-page-desktop-light.png` / `modal-desktop-light.png` — 1280×900, light
- `before-book-page-desktop-dark.png` / `modal-desktop-dark.png` — 1280×900, dark
- `before-book-page-phone-light.png` / `modal-phone-light.png` — 390×844, light, touch/mobile
- `before-book-page-phone-dark.png` / `modal-phone-dark.png` — 390×844, dark, touch/mobile
