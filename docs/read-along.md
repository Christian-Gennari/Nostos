# Read along (audiobook + ebook)

When you own both an ebook and an audiobook of the same work, Nostos lets you
listen to the audiobook while reading the ebook in one screen.

At its simplest, a compact audiobook player docks at the bottom of the EPUB or
PDF reader with zero AI or extra setup. For EPUBs and PDFs, live text sync is
automatic when speech-to-text is configured: Nostos highlights each sentence as
it is spoken and turns pages automatically in the background, with no manual
"Sync text" step.

## Two ways to read along

| Mode | Formats | Needs | What you get |
| --- | --- | --- | --- |
| Companion player | EPUB and PDF | Both editions linked in the same work | Play/pause, ±15 s skip, scrubber, chapter display, speed control, lock-screen controls, and independent saved progress for both editions |
| Live text sync | EPUB and PDF | A speech-to-text provider (local Whisper or hosted) | Everything above, plus automatic background preparation, live sentence highlighting, automatic page turns across chapters, and detached free browsing |

## Start reading along

Both editions need to belong to the same work in your library. Nostos groups
editions automatically when title and author match; if yours are separate, open
one book's page and link the other edition to it.

Open the ebook (EPUB or PDF) and tap **Listen** (the headphones button) right
in the reader header:

- If a paired audiobook exists, **Listen** opens a chooser with every way to
  listen to the book in one place:
  - **Read along with audiobook** docks the companion player at the bottom of
    the reader and starts playback from the ebook page you are currently
    viewing — not from an older audiobook timestamp. Nostos uses the loaded
    text-sync cue, then passage matching when available, and otherwise a
    proportional estimate from your ebook reading progress. If your saved
    audiobook position is more than 60 seconds ahead of the current page, a
    subtle **Resume at HH:MM** pill appears; tapping it moves the audiobook
    there without ever pulling you away from the page automatically.
  - **Open full audiobook player** leaves the text and opens the audiobook in
    the full player at the matched spot.
  - **Read aloud** (when offered on this device) speaks the page with a
    text-to-speech voice.
- If there is no paired audiobook, the same **Listen** button starts **Read
  aloud** immediately in one tap, with no dialog.
- Tapping **Listen** again stops whichever listening mode is active.

From an audiobook, a paired ebook shows one **Read** (book-open) button in the
header. Tapping it opens **Read the book**, letting you choose between:

- **Read along with audio** — opens the ebook and keeps the live audiobook
  playing with zero pause through a shared player handoff, starting the
  companion player automatically at the matched passage.
- **Switch to ebook** — pauses the audiobook and opens the ebook at the matched
  spot without starting read-along.

If the work has more than one audiobook edition, open the companion bar's
options menu (`⋯`) to switch editions inline under **Audio source**, switch to
**Read aloud (AI voice)**, or open the **Full audio player** (handing the live
player over without pausing or restarting it). From the Read aloud bar, the
playing-voice menu lists your paired audiobook at the top so you can switch
back in one tap. Only one mode plays at a time.

Reading progress is saved independently for both editions while you listen and
read, so closing either view leaves both books right where you stopped.

## Live text sync (automatic)

Live text sync is prepared automatically in the background when a paired
audiobook starts in an EPUB or PDF reader. It is offered on hosts that advertise
`supportsBookSync: true` in `GET /api/runtime/capabilities` (SelfHosted); hosts
without it keep the companion audiobook player.

- When no sync map exists yet, or the book files changed, Nostos silently
  queues preparation around your current page and audio position. No manual
  **Sync text** click is needed, and the UI never shows a chunk counter over
  the page.
- As chunks finish, highlighting and page turns begin with partial coverage
  while the rest of the book finishes in the background.
- Use **Follow & highlight text** in the companion bar's options menu (`⋯`) to
  turn automatic page turns and sentence highlighting on or off. This choice is
  remembered on this device; when off, audio keeps playing and the reader stays
  on your page.
- **Browse freely without pausing:** Turn a page or jump in the table of
  contents at any time. The audiobook keeps playing uninterrupted and a single
  floating pill offers **Return to audio** (snap back and resume following) or
  **Play from here** (seek the audiobook directly to the page you are viewing —
  from the sync cue, a passage match, or a progress estimate labelled "Jumped
  to estimated chapter position"). Your saved ebook place stays protected under
  the hood while you browse, without stacking a second **Looking up** bar on
  top of the read-along pill. You can always browse freely, even before a sync
  map is ready.
- **Background reprioritization:** Moving the audiobook to your page silently
  asks the server to prioritize that part of the book while an existing sync job
  is queued or in progress.
- Spoken sections that do not exist in the ebook (such as narrator intros,
  music, or abridged differences) leave the highlight quiet instead of jumping
  to the wrong passage.

Sync maps are stored as compressed derived cache files per `(textBookId,
audioBookId)` pair. They are excluded from `.nostos` portable archives and can
be deleted or regenerated at any time.

## Run a local speech-to-text server (SelfHosted)

Live text sync works with any speech-to-text server that implements the OpenAI
transcriptions route (`POST /v1/audio/transcriptions`) with
`response_format=verbose_json`. Nostos requests `timestamp_granularities[]=word`
and `segment`, and gracefully falls back to segment-level timing when a server
returns segments without word timestamps.

This guide uses [Speaches](https://github.com/speaches-ai/speaches) (an
OpenAI-compatible `faster-whisper` server). It runs on your own machine, needs
no account or API key, and no audio leaves your network.

### 1. Run a Whisper server

With Docker Compose, add it next to Nostos:

```yaml
services:
  nostos:
    image: ghcr.io/christian-gennari/nostos:latest
    # ...your existing nostos service, unchanged

  whisper:
    # Pin a release tag from the Speaches project instead of `latest`.
    # For NVIDIA GPUs, use `ghcr.io/speaches-ai/speaches:latest-cuda`.
    image: ghcr.io/speaches-ai/speaches:latest-cpu
    restart: unless-stopped
    volumes:
      - whisper-cache:/home/ubuntu/.cache/huggingface

volumes:
  whisper-cache:
```

Then run `docker compose up -d`. The Whisper container does not need a published
port: only Nostos calls it. If you run a Whisper server outside Docker, note its
base URL including `/v1`, for example `http://localhost:8000/v1`.

### 2. Connect it in Settings

Open **Settings → AI connections**. You can either share your voice
transcription server or dedicate a server just to book alignment and Read along:

- **Dedicated setup (recommended for a local Whisper server):**
  1. Scroll to **Alignment transcription**.
  2. Switch on **Enable alignment transcription**.
  3. Switch off **Use my voice transcription setup**.
  4. Set **Endpoint** to `http://whisper:8000/v1` (from the Compose example
     above).
  5. Set **Model** to a Whisper model supported by your server, for example
     `Systran/faster-whisper-small` (good balance of speed and accuracy on CPU)
     or `Systran/faster-whisper-base` (faster on modest hardware).
  6. Leave **API key** empty for a local server and keep **API style** on
     **OpenAI-compatible (multipart upload)**.
  7. Press **Test connection**, then **Save**.
- **Shared setup:** configure **Voice transcription** with the same endpoint and
  model, and leave **Alignment transcription → Use my voice transcription
  setup** switched on.

### Or connect it in configuration

For a scripted SelfHosted deployment, the speech-to-text endpoint can also be
configured through `appsettings.json` (`Speech` section) or environment
variables. Anything saved in **Settings → AI connections** takes precedence.

```bash
export Speech__Enabled=true
export Speech__BaseUrl=http://localhost:8000/v1
export Speech__Model=Systran/faster-whisper-small
```

If your transcription server requires a bearer token, set `NOSTOS_STT_TOKEN` (or
save the key in Settings).

## What to expect from your hardware

Nostos splits the audiobook into overlapping chunks (prioritising the section
you are currently reading/listening to) and transcribes them in the background.
Because the server persists partial progress as chunks finish, you can start
following along after the first chunk completes rather than waiting for the
entire audiobook.

On a modern multi-core CPU, `faster-whisper-base` or `faster-whisper-small`
typically processes a chunk in a fraction of its playback duration; with a GPU,
an entire novel aligns in a few minutes.

## Limits and roadmap

- **PDFs:** PDF ebooks support the full companion audiobook player, dense live
  text sync, automatic background preparation, and free browsing.
- **EPUB 3 Media Overlays (SMIL):** Pre-aligned EPUB 3 Media Overlays are
  supported.
- **Abridged editions:** If the audiobook omits chapters or differs substantially
  from the ebook text, Nostos aligns the matching sections and reports low
  coverage quietly rather than snapping to unrelated text.
- **API routes:** For programmatic access to sync status, preparation, map
  downloads (with `ETag` / `If-None-Match`), and deletion, see the
  [API reference](api-reference.md#book-sync--apibookstextbookidsyncaudiobookid).
