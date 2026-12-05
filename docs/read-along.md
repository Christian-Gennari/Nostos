# Read along (audiobook + ebook)

When you own both an ebook and an audiobook of the same work, Nostos lets you
listen to the audiobook while reading the ebook in one screen.

At its simplest, a compact audiobook player docks at the bottom of the EPUB or
PDF reader with zero AI or extra setup. For EPUBs, you can also opt in to live
text sync so Nostos highlights each sentence as it is spoken and turns pages
automatically.

## Two ways to read along

| Mode | Formats | Needs | What you get |
| --- | --- | --- | --- |
| Companion player | EPUB and PDF | Both editions linked in the same work | Play/pause, ±15 s skip, scrubber, chapter display, speed control, lock-screen controls, and independent saved progress for both editions |
| Live text sync | EPUB | A speech-to-text provider (local Whisper or hosted) | Everything above, plus live sentence highlighting, automatic page turns across chapters, detached free browsing, and instant place matching |

## Start reading along

Both editions need to belong to the same work in your library. Nostos groups
editions automatically when title and author match; if yours are separate, open
one book's page and link the other edition to it.

Open the ebook (EPUB or PDF), open the reader menu (`⋯`) and choose **Listen**.
The dialog offers each paired audiobook and **Read aloud** (a text-to-speech
voice). Choose the audiobook: the companion bar docks at the bottom of the
reader and resumes where you last left off in the audiobook.

Read along starts only from the ebook reader. From an audiobook, use **Switch
to ebook** in the reader menu to continue in the text at the same place.

If the work has more than one audiobook edition, open the companion bar's
options menu (`⋯`) to switch between them. Starting Read along stops Read aloud
(and vice versa) so two voices never play over each other.

Reading progress is saved independently for both editions while you listen and
read, so closing either view leaves both books right where you stopped.

## Live EPUB text sync

Live text sync is opt-in per book pair and never runs automatically when you
open a book. It is offered on hosts that advertise `supportsBookSync: true` in
`GET /api/runtime/capabilities` (SelfHosted); hosts without it keep the
companion audiobook player and one-tap matching while hiding **Sync text**.

1. Open an EPUB and choose **Listen** → the paired audiobook.
2. Open the companion bar's options menu (`⋯`) and choose **Sync text**.
3. Nostos prepares a dense timestamp-to-sentence map in the background, starting
   around your current position so highlighting begins quickly while the rest of
   the book finishes.

While sync is active:

- **Sentence highlighting and page turns:** Nostos highlights the active
  sentence without mutating the EPUB DOM and turns pages automatically across
  chapters.
- **Browse freely without pausing:** Turn a page or jump in the table of
  contents at any time. The audiobook keeps playing uninterrupted and a small
  floating bar offers **Return to audio** (snap back and resume following) or
  **Play from here** (seek the audiobook directly to the page you are viewing).
- **One-tap matching:** **Match page to audio** and **Match audio to page** in
  the options menu answer instantaneously from a prepared sync map without
  calling your transcription provider. Without a sync map, they fall back to
  on-demand passage alignment.
- **Re-sync and partial coverage:** If either book file is replaced, the menu
  offers **Re-sync text**. Spoken sections that do not exist in the ebook
  (such as narrator intros, music, or abridged differences) leave the highlight
  quiet instead of jumping to the wrong passage.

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

- **PDFs:** PDF ebooks support the full companion audiobook player and one-tap
  **Match page to audio** / **Match audio to page**. Dense live highlighting is
  currently EPUB-only.
- **EPUB 3 Media Overlays (SMIL):** Pre-aligned EPUB 3 Media Overlays and dense
  PDF text sync are planned as follow-up work (see issue #1845).
- **Abridged editions:** If the audiobook omits chapters or differs substantially
  from the ebook text, Nostos aligns the matching sections and reports low
  coverage quietly rather than snapping to unrelated text.
- **API routes:** For programmatic access to sync status, preparation, map
  downloads (with `ETag` / `If-None-Match`), and deletion, see the
  [API reference](api-reference.md#book-sync--apibookstextbookidsyncaudiobookid).
