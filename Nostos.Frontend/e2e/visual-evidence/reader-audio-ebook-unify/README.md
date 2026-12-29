# Reader — unified Listen & Read choosers and single detached bar

Production build served by the real SelfHosted ASP.NET Core backend against an
isolated SQLite fixture with a linked EPUB + MP3 audiobook pair (*Dracula* by
Bram Stoker) and a ready sync map. Viewports 1280×800 and 390×844, light and
dark themes, 0 page errors and 0 horizontal overflow across all states.

- `before-ebook-more-*.png` / `after-ebook-more-*.png` — baseline (`origin/main`,
  `896dda4d`) vs PR head: removes duplicate `Listen while reading` and
  `Switch to audiobook` items from the ebook More menu (`⋮`).
- `before-listen-dialog-*.png` / `after-listen-dialog-*.png` — baseline
  ("Listen while reading", opened from More) vs PR head (**Listen**, opened
  directly from header `🎧`) with **Read along with audiobook**, **Open full
  audiobook player**, and **Read aloud**.
- `before-detached-*.png` / `after-detached-*.png` — baseline double-bar
  collision (`Not started | Read from here` stacked over `Return to audio |
  Play from here` + crowded bar with `↗`) vs PR head single detached pill and
  uncluttered companion bar (with `Full audio player` moved into `⋮`).
- `before-audio-more-*.png` / `after-audio-more-*.png` — baseline audiobook
  More menu (duplicating `Switch to ebook`) vs PR head clean More menu.
- `after-read-dialog-*.png` — new **Read the book** chooser dialog opened from
  the audiobook reader's header `📖` button (**Read along with audio** and
  **Switch to ebook**).
- `after-companion-menu-1280-light.png` — companion bar `⋮` options menu with
  `Full audio player` alongside `Follow & highlight text` and `Audio source`.
