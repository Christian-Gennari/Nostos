<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/logo-light.svg" />
    <img alt="Nostos" src="docs/brand/logo-light.svg" width="276" />
  </picture>

  <p><strong>An open-source, self-hosted library for reading, notes and writing.</strong></p>
  <p>Keep your books together, attach thoughts to their exact source and cite them when you write.</p>

  <p>
    <a href="https://nostos.page">Website</a> •
    <a href="https://docs.nostos.page">Docs</a> •
    <a href="#films">Films</a> •
    <a href="#features">Features</a> •
    <a href="#getting-started">Getting started</a> •
    <a href="#license--trademark">License</a>
  </p>
</div>

<hr>

<div align="center">
  <img width="960" height="600" alt="Nostos Writing Studio: typing @ finds a kept passage and inserts it with its source" src="docs/screenshots/citation.gif" />
  <p><em>Type <code>@</code> to pull any saved passage into your draft with its source attached. Watch the <a href="https://www.youtube.com/watch?v=LzOVLAk3-VA">Nostos film (0:57)</a> or <a href="#films">all films</a>.</em></p>
</div>

## Quick start

```bash
docker run -d --name nostos -p 5099:8080 -v nostos-data:/data --restart unless-stopped ghcr.io/christian-gennari/nostos:latest
```

Open **http://localhost:5099**. One container, SQLite inside, no account required, roughly 110–125 MB of RAM when idle (`amd64` and `arm64`). See [Getting started](#getting-started) for Compose, updates and mounting existing libraries.

- **Use your existing folders:** read a folder that Audiobookshelf or Kavita already serves, read-only ([External media](docs/external-media.md)).
- **Import from Calibre:** bring over your library and metadata ([Calibre import](docs/calibre-import.md)).
- **Listen inside the ebook:** play an audiobook edition alongside the text ([Read along](docs/read-along.md)).
- **Connect an AI app:** built-in MCP server for searching highlights and quoting with citations.

---

## What is Nostos?

Nostos is an open-source, self-hosted app for people who read to write. Physical books, EPUBs, PDFs and audiobooks live in a single library where every highlight, passage and note stays tied to its book, chapter, page or timestamp. When you sit down to draft, those passages come straight to the page with their sources attached.

There are no social feeds, streaks or engagement metrics, and the optional AI assistant stays off until you ask for it. You can run the complete open-source **SelfHosted** app from this repository, or use the managed [Nostos Cloud](https://nostos.page) service.

### Who it is for, and who it is not

Nostos is built for **one person** turning what they read into something they write. It is not a multi-user household media server.

- **No user accounts on SelfHosted.** Keep it on your home network or behind a VPN. If several people need separate shelves, progress and Kobo sync, [Kavita](https://github.com/Kareadita/Kavita), [Audiobookshelf](https://github.com/advplyr/audiobookshelf), [Calibre-Web](https://github.com/janeczku/calibre-web) or [Grimmory](https://github.com/grimmory-tools/grimmory) are built for that.
- **Highlights from Kobo, KOReader or Kindle are imported, not live-synced.** Nostos does not push books to a device, though it serves OPDS.
- **Works beside other servers.** Mount another app's folder at `/external/media` (read-only) and Nostos reads it without copying or modifying files. See [the comparison](https://nostos.page/journal/self-hosted-ebook-and-audiobook-libraries-compared/).

---

## Films

Short films showing Nostos and its companion devices in use. All videos are on [YouTube (@nostosapp)](https://www.youtube.com/@nostosapp).

<table>
  <tr>
    <td width="33%" valign="top">
      <a href="https://www.youtube.com/watch?v=LzOVLAk3-VA">
        <img src="https://img.youtube.com/vi/LzOVLAk3-VA/maxresdefault.jpg" alt="You remember the line. Nostos remembers where it was." />
      </a><br />
      <strong><a href="https://www.youtube.com/watch?v=LzOVLAk3-VA">You remember the line. Nostos remembers where it was.</a></strong> (0:57)<br />
      Free books, grouped editions, paper-page capture, Kindle highlights and writing with citations.
    </td>
    <td width="33%" valign="top">
      <a href="https://www.youtube.com/watch?v=6l2t9Cwv0uw">
        <img src="https://img.youtube.com/vi/6l2t9Cwv0uw/maxresdefault.jpg" alt="Ask your own library, in Nostos or in Claude" />
      </a><br />
      <strong><a href="https://www.youtube.com/watch?v=6l2t9Cwv0uw">Ask your own library, in Nostos or in Claude</a></strong> (0:41)<br />
      Answers with links back to the page or note, inside Nostos or from Claude and other AI apps.
    </td>
    <td width="33%" valign="top">
      <a href="https://www.youtube.com/watch?v=dfCgDKaawdk">
        <img src="https://img.youtube.com/vi/dfCgDKaawdk/maxresdefault.jpg" alt="Nostos: everything you read and write, in one place" />
      </a><br />
      <strong><a href="https://www.youtube.com/watch?v=dfCgDKaawdk">Nostos: everything you read and write, in one place</a></strong> (0:53)<br />
      Web, phone and the two optional companions, Ruelle OS and Carrel OS.
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.youtube.com/watch?v=ezVPgTq4E3o">
        <img src="https://img.youtube.com/vi/ezVPgTq4E3o/maxresdefault.jpg" alt="Ruelle OS: your Kobo, just for reading" />
      </a><br />
      <strong><a href="https://www.youtube.com/watch?v=ezVPgTq4E3o">Ruelle OS: your Kobo, just for reading</a></strong> (0:29)<br />
      Open-source Kobo reader shell (<a href="https://github.com/Christian-Gennari/ruelle">repo</a> · <a href="https://ruelle.nostos.page">site</a>).
    </td>
    <td width="50%" valign="top">
      <a href="https://www.youtube.com/watch?v=-vKAnVZPSN4">
        <img src="https://img.youtube.com/vi/-vKAnVZPSN4/maxresdefault.jpg" alt="Carrel OS: an old laptop, made for writing" />
      </a><br />
      <strong><a href="https://www.youtube.com/watch?v=-vKAnVZPSN4">Carrel OS: an old laptop, made for writing</a></strong> (0:29)<br />
      Open-source writing OS for an old laptop (<a href="https://github.com/Christian-Gennari/carrel">repo</a> · <a href="https://carrel.nostos.page">site</a>).
    </td>
  </tr>
</table>

---

## Features

### Library

- **All formats together:** track physical books, read EPUBs and PDFs or play audiobooks (MP3, M4A, M4B; multi-file books play as one). TXT and MOBI files can be stored and downloaded, though not read in-app yet.
- **Public-domain catalogues built in:** search Project Gutenberg, Standard Ebooks, Wikisource and LibriVox from **Add a book**.
- **Collections and editions:** nested collections with drag and drop, plus editions of the same work grouped together.
- **To read list:** track books you want to acquire next, with a short **Next up** shelf.
- **Typo-tolerant search:** press <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd> to search books, topics, notes and drafts.

<div align="center">
  <img width="2880" height="1800" alt="Nostos Library with collections and book covers" src="docs/screenshots/library.png" />
</div>

### Reading & listening

- **Dedicated readers:** an EPUB reader with adjustable typography, a PDF reader and an audiobook player with chapters, speed control and a sleep timer.
- **Highlights and notes:** select text to highlight, then click any highlight to add or open its note.
- **Passages:** save a longer stretch of text, a range of PDF pages or an audiobook clip to revisit on its own.
- **Read along and switch editions:** when a work has both an ebook and an audiobook, listen inside the ebook reader with no setup. Optionally add live sentence highlighting and automatic page turns using a speech-to-text provider (local Whisper or hosted). See [Read along](docs/read-along.md).
- **Read aloud:** listen to EPUBs or PDFs with your device's voice or a natural voice server.
- **Highlight imports:** bring highlights and notes from Kobo, KOReader, Kindle `My Clippings.txt` or Readwise (via export API token or CSV), review matches and assign them to the right books.

<div align="center">
  <img width="2880" height="1800" alt="Nostos EPUB reader open at the first chapter of Moby-Dick" src="docs/screenshots/reader.png" />
</div>

### Brain

The Brain connects ideas across books.

- **Topics:** link concepts with `[[Topic]]` in any note or from its card, and triage new notes one by one.
- **Familiar navigation:** all notes, passages, unsorted notes, the topic map and every topic share one sidebar.
- **Source links intact:** every topic traces back to the notes, passages and books behind it, with space for your own synthesis.

<div align="center">
  <img width="960" height="600" alt="Nostos topic map: find a topic, see what it connects to, and open its notes" src="docs/screenshots/topic-map.gif" />
</div>

### Writing Studio

- **Start on the page:** opens to a blank sheet with the cursor ready. Files and references slide in when needed, and toolbars fade as you type.
- **Type `@` to quote:** search notes, quotes or passages by text, book or author (`@schopenhauer will`) and insert them with attribution. Long passages open so you can select specific sentences.
- **`/` for blocks:** add headings, lists, dividers, images, tables or code from an empty line.
- **Customisable page:** Studio themes, typefaces, size, spacing and width, plus typewriter mode (keeping the active line centred) and optional typewriter sounds.
- **Export with real footnotes:** export drafts to Word, PDF, Markdown or rich text for Substack.
- **Saves as you type** in plain Markdown.

<div align="center">
  <img width="2880" height="1800" alt="Nostos Writing Studio" src="docs/screenshots/writing-studio.png" />
</div>

<details>
  <summary><strong>More screenshots</strong></summary>
  <br />
  <table>
    <tr>
      <td width="50%">
        <strong>Book page</strong><br /><br />
        <img width="2880" height="1800" alt="Book Details" src="docs/screenshots/book-details.png" />
      </td>
      <td width="50%">
        <strong>Add a book</strong><br /><br />
        <img width="2880" height="1800" alt="Add Book Modal" src="docs/screenshots/add-book-modal.png" />
      </td>
    </tr>
    <tr>
      <td colspan="2">
        <strong>Brain topics and notes</strong><br /><br />
        <img width="2880" height="1800" alt="Nostos Brain: a topic and its notes, with the sidebar of places and topics" src="docs/screenshots/brain-list.png" />
      </td>
    </tr>
  </table>
</details>

### Ask Nostos (optional)

Ask Nostos is an optional assistant for your library. It can search what you have read, save thoughts or quotes, add books, link notes to topics, draft Studio documents, update your To read list or reorganise collections and book details. Changes appear as a single reviewable batch you can approve or undo. Nostos works fully without it.

On SelfHosted, connect your own AI provider in **Settings → AI connections**. Nostos Cloud includes a managed allowance.

### Connect your own AI (SelfHosted)

Use an AI app you already pay for with your Nostos library via the built-in MCP server. Create an access token in **Settings → Connected apps**, copy the setup snippet and connect Claude Code, Cursor, VS Code or Claude Desktop:

- **Read-only tokens:** search books and notes and quote them with citations.
- **Read and write tokens:** also add books and book files, add To read entries, save drafts, update book details, manage topic kinds and create, edit or delete notes and passages.
- **Web apps (claude.ai and ChatGPT):** expose only the MCP and sign-in paths behind Tailscale Funnel, Cloudflare Tunnel or a reverse proxy, then approve each app in Settings. See [Connect claude.ai and ChatGPT](docs/mcp-tunnel.md).

Revoke any token or app at any time from Settings. Watch [Ask your own library, in Nostos or in Claude (0:41)](https://www.youtube.com/watch?v=6l2t9Cwv0uw).

### Your library stays yours

- **Portable archives:** export your entire library as a `.nostos` file and import it into any SelfHosted or Nostos Cloud instance.
- **Plain Markdown export:** download notes, highlights, passages and topics as a `.zip` of Markdown files (one per book and one per topic, with `[[Topic]]` links preserved) for Obsidian or any editor.
- **Read files in place (SelfHosted):** point Nostos at an existing folder on your server without moving or editing files.
- **Backups:** local backup and restore on SelfHosted; automated daily backups on Nostos Cloud.
- **OPDS:** browse and download your library from compatible e-reader apps.

---

## Getting started

### Self-host with Docker

```bash
docker volume create nostos-data
docker run -d \
  --name nostos \
  -p 5099:8080 \
  -v nostos-data:/data \
  --restart unless-stopped \
  ghcr.io/christian-gennari/nostos:latest
```

Or run `docker compose up -d` with the included Compose file, then open **http://localhost:5099**. No account or subscription needed.

App-store packages are also available for **Unraid**, **CasaOS**, **Umbrel**, **Runtipi** and **selfh.st**.

Everything Nostos stores lives in `/data`: the database, books, local backups and the key ring in `/data/keys` that encrypts AI keys saved in Settings. Back up the whole volume and keep it when recreating the container.

- **Hardware:** supports 64-bit Intel/AMD (`linux/amd64`) and 64-bit Arm (`linux/arm64`), including Raspberry Pi 4/5 (64-bit OS), Apple Silicon Macs and Arm NAS devices. Docker selects the matching image automatically. 32-bit systems are not supported.
- **Memory:** ~110–125 MB idle, ~220–330 MB with a small library (50 ebooks with covers and 5 audiobooks). Allocate at least 512 MB; 1 GB leaves headroom for large imports and backups.
- **Updating:** run `docker compose pull && docker compose up -d`. `latest` updates only after full CI passes on `main` and the image passes start-up and persistence checks. It never moves backwards. Pin a specific build with `NOSTOS_IMAGE_TAG=selfhosted-sha-<commit>` (docs-only commits reuse their parent's image). Older `sha-*` tags are not SelfHosted builds.
- **Existing book folders:** mount read-only at `/external/media`, then open **Settings → This server → External media**. See [External media](docs/external-media.md).
- **Calibre libraries:** on SelfHosted, mount the library folder read-only at `/external/calibre`; on Nostos Cloud, upload a zip instead. Both open under **Settings → Import → Calibre library**. See [Calibre import](docs/calibre-import.md).
- **Upgrading from an older image?** Earlier images kept the key ring inside the container. Copy it into `/data/keys` before replacing the container, or re-enter your AI keys afterwards.

The [self-hosting docs](https://docs.nostos.page/get-started/quickstart/) cover requirements, reverse proxies, backups and updates.

### Nostos Cloud

If you prefer not to host a server, [start with Nostos Cloud](https://nostos.page/start) or compare [plans and pricing](https://nostos.page/pricing).

### Run from source

Requires the [.NET 10 SDK](https://dotnet.microsoft.com/download) and [Node.js LTS](https://nodejs.org/).

```bash
git clone https://github.com/Christian-Gennari/Nostos.git
cd Nostos
npm install
npm --prefix Nostos.Frontend install
npm start        # development: http://localhost:4200
npm run prod     # production build: http://localhost:5099
```

Outside Docker, the database defaults to `<content root>/nostos.db`. Override paths with `Persistence__DatabasePath`, `Storage__BooksRoot`, `Storage__BackupsRoot` and `DataProtection__KeysPath`. See [Getting started (development)](docs/getting-started.md) for details.

---

## How it's built

Nostos is one product with two deployments. **SelfHosted** (this repository) runs standalone with SQLite, local files, local backups and your own AI provider. **Nostos Cloud** adds hosted services (sign-in, managed storage, billing and managed AI) around the same app. See the [public/private boundary](docs/adr/cloud-public-private-boundary.md).

```text
Nostos/
├── Nostos.Product/         # product domain, application and API behaviour
├── Nostos.Backend/         # SelfHosted host: SQLite, local files, backups, AI keys
├── Nostos.Shared/          # shared DTOs and contracts
├── Nostos.Frontend/        # Angular app shared by SelfHosted and Cloud
├── Nostos.Backend.Tests/   # backend and product test suite
└── docs/                   # product, architecture and operations docs (history in docs/archive/)
```

**Stack:** [.NET 10](https://dotnet.microsoft.com/) Minimal APIs, EF Core 10 and SQLite · [Angular 22](https://angular.dev/) with Signals · epub.js · ngx-extended-pdf-viewer · Howler.js · Sigma.js and Graphology · TipTap with marked and Turndown · Phosphor icons · Newsreader and Hanken Grotesk.

**Design:** warm paper surfaces, forest green accents, literary type and understated controls. The mark is a doorway and a lowercase `n`: a Forest Green (`#293E32`) tile with a White (`#FFFFFF`) arch, unchanged across light and dark themes. Read the [Design Manifesto](docs/design-manifesto.md) or browse the [brand assets](_brand-assets/README.md).

---

## Documentation

- **[docs.nostos.page](https://docs.nostos.page):** guides for Nostos Cloud and self-hosting.
- **[YouTube (@nostosapp)](https://www.youtube.com/@nostosapp):** product films and short how-to videos, including [importing Kindle highlights](https://www.youtube.com/watch?v=CYBaQ05_UpI) and [quoting a book with its source](https://www.youtube.com/watch?v=sd6hOpdDESY).
- **[Releases](https://github.com/Christian-Gennari/Nostos/releases):** release history. How releases work: [docs/releases.md](docs/releases.md).
- **Guides in this repo:** [External media](docs/external-media.md) · [Calibre import](docs/calibre-import.md) · [Read aloud](docs/read-aloud.md) · [Read along](docs/read-along.md) · [Content providers](docs/content-providers.md) · [Library portability](docs/cloud/portability.md) · [SelfHosted activation & recovery](docs/selfhosted-activation-recovery.md)
- **For developers and agents:** [REST API](Nostos.Backend/_docs/endpoints.md) · [Library skill for agents](.agents/skills/nostos-library/SKILL.md) · [Deployment capabilities](docs/cloud/deployment-modes.md) · [PostgreSQL compatibility](docs/cloud/postgresql-compatibility-spike.md)
- **History:** completed designs, assessments and spikes live in [docs/archive](docs/archive/README.md).
- **[Security policy](SECURITY.md):** how to report a vulnerability.

Work in progress is tracked in [GitHub Issues](https://github.com/Christian-Gennari/Nostos/issues). Before your first pull request is merged, a bot asks you to accept the [Contributor License Agreement](CLA.md) with one comment.

---

## License & Trademark

Nostos is licensed under the **[GNU Affero General Public License v3.0 or later](./LICENSE)**. You may run, study, modify and redistribute the software under those terms. If you run a modified version as a network service, you must offer its source code to its users.

The Nostos name, related word marks and official visual identity are not granted by the AGPL. Distributed forks and derivative builds must use independent naming and branding. See [TRADEMARK.md](./TRADEMARK.md) for the full policy.

The EPUB reader bundles the **[Libron](https://github.com/nicoverbruggen/libron)** typeface (© Nico Verbruggen, derived from Readerly and Newsreader), licensed separately under the [SIL Open Font License 1.1](./Nostos.Frontend/public/fonts/libron/OFL.txt).
