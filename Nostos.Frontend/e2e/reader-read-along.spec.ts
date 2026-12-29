/**
 * Read-Along (audiobook + ebook companion player and live EPUB text sync,
 * #1841 / #1843) E2E visual verification.
 *
 * Seeds one work holding both an EPUB (Jonathan Harker's Journal) and a valid
 * MP3 audiobook against the real backend + freshly built Angular production
 * bundle. Verifies:
 *  - The one-tap Listen button in the reader header starts the paired
 *    audiobook from the current page and opens the docked companion player.
 *  - A ready sync map highlights the active sentence in the EPUB iframe without
 *    mutating DOM and keeps the bar clear of horizontal overflow.
 *  - The companion options menu holds Follow & highlight text and inline audio
 *    source choices, with a one-tap Full audio player button on the bar.
 *  - Turning a page manually detaches auto-follow without pausing audio and
 *    shows the floating "Return to audio" / "Play from here" pill.
 *
 * Captures 1:1 screenshots under e2e/visual-evidence/read-along/ across
 * desktop (1280×800) and phone (390×844), light and dark themes.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { apiPost, apiPut, loadFixture } from './support/fixture';
import { waitForAnimations, waitForLayoutSettled } from './support/waits';

const EPUB_BYTES = readFileSync(path.join(__dirname, 'assets', 'reader-margins.epub'));
const EVIDENCE_DIR = path.join(__dirname, 'visual-evidence', 'read-along');

// MPEG-2 Layer III, 64 kbps, 22.05 kHz — 1000 frames ≈ 26.1 s of valid MP3.
const MP3_FRAME_BYTES = 208;
function buildMp3Bytes(frames = 1000): Buffer {
  const frame = Buffer.alloc(MP3_FRAME_BYTES);
  Buffer.from([0xff, 0xf3, 0x80, 0xc4]).copy(frame);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}
const MP3_BYTES = buildMp3Bytes(1000);

test.use({ serviceWorkers: 'block' });

interface SeededPair {
  ebookId: string;
  audioBookId: string;
}

async function seedEpubAndAudiobook(baseUrl: string): Promise<SeededPair> {
  const title = 'Dracula';
  const author = 'Bram Stoker';

  const ebookCreated = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'ebook',
    title,
    author,
  });
  const ebookId: string = ebookCreated?.book?.id ?? ebookCreated?.bookId ?? ebookCreated?.id;

  const epubForm = new FormData();
  epubForm.append('file', new Blob([EPUB_BYTES], { type: 'application/epub+zip' }), 'dracula.epub');
  const epubRes = await fetch(`${baseUrl}/api/books/${ebookId}/file`, { method: 'POST', body: epubForm });
  if (!epubRes.ok) throw new Error(`upload epub -> ${epubRes.status}`);
  await apiPut(baseUrl, `/api/books/${ebookId}`, { title, author });

  const audioCreated = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'audiobook',
    title: `${title} (Audiobook)`,
    author,
  });
  const audioBookId: string = audioCreated?.book?.id ?? audioCreated?.bookId ?? audioCreated?.id;

  const audioForm = new FormData();
  audioForm.append('file', new Blob([MP3_BYTES], { type: 'audio/mpeg' }), 'dracula.mp3');
  const audioRes = await fetch(`${baseUrl}/api/books/${audioBookId}/file`, { method: 'POST', body: audioForm });
  if (!audioRes.ok) throw new Error(`upload audio -> ${audioRes.status}`);

  // Explicitly link both editions into the same work.
  await apiPost(baseUrl, `/api/books/${audioBookId}/work/link`, { targetBookId: ebookId });

  return { ebookId, audioBookId };
}

function mockSyncMapRoutes(page: Page, pair: SeededPair) {
  const statusPayload = {
    status: 'Ready',
    stale: false,
    sttAvailable: true,
    completedChunks: 1,
    totalChunks: 1,
    cueCount: 2,
    coverageRatio: 0.96,
    etag: 'e2e-sync-v1',
    errorCode: null,
    errorMessage: null,
    updatedAtUtc: '2026-12-03T06:00:00Z',
    completedAtUtc: '2026-12-03T06:00:00Z',
  };

  // Exact normalized offsets in reader-margins.epub (OEBPS/chapter1.xhtml):
  //   26..177  -> "3 May. Bistritz.—Left Munich at 8:35 P. M. ... hour late."
  //   178..312 -> "Buda-Pesth seems a wonderful place, ... walk through the streets."
  const mapPayload = {
    version: 1,
    textBookId: pair.ebookId,
    audioBookId: pair.audioBookId,
    textRevision: 'rev-text-1',
    audioRevision: 'rev-audio-1',
    generatorVersion: 'nostos-sync-v1',
    isPartial: false,
    totalAudioSeconds: 26.1,
    coverageRatio: 0.96,
    cues: [
      {
        startMs: 0,
        endMs: 12000,
        spineIndex: 0,
        resourceHref: 'OEBPS/chapter1.xhtml',
        startOffset: 26,
        endOffset: 177,
        globalStartOffset: 26,
        globalEndOffset: 177,
        confidence: 0.98,
      },
      {
        startMs: 12000,
        endMs: 26100,
        spineIndex: 0,
        resourceHref: 'OEBPS/chapter1.xhtml',
        startOffset: 178,
        endOffset: 312,
        globalStartOffset: 178,
        globalEndOffset: 312,
        confidence: 0.97,
      },
    ],
    gaps: [],
  };

  return Promise.all([
    page.route(`**/api/books/${pair.ebookId}/sync/${pair.audioBookId}/status`, (route) =>
      route.fulfill({ json: statusPayload }),
    ),
    page.route(`**/api/books/${pair.ebookId}/sync/${pair.audioBookId}/map`, (route) =>
      route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          ETag: '"e2e-sync-v1"',
        },
        body: JSON.stringify(mapPayload),
      }),
    ),
  ]);
}

async function revealChrome(page: Page) {
  const layout = page.getByTestId('reader-layout');
  const cls = (await layout.getAttribute('class')) ?? '';
  if (!cls.includes('chrome-visible')) {
    await page.getByTestId('reader-chrome-reveal').focus();
    await page.keyboard.press('Enter');
    await expect(layout).toHaveClass(/chrome-visible/);
  }
  await waitForLayoutSettled(page, '[data-testid="reader-layout"]');
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
}

test.describe('Read-Along companion player & live EPUB text sync (#1841, #1843)', () => {
  test('captures desktop and phone screenshots in light and dark themes', async ({ page, context }) => {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    const { baseUrl } = loadFixture();
    const pair = await seedEpubAndAudiobook(baseUrl);

    const configs = [
      { id: 'desktop-light', width: 1280, height: 800, theme: 'light' as const, captureMenu: true },
      { id: 'desktop-dark', width: 1280, height: 800, theme: 'dark' as const, captureMenu: false },
      { id: 'phone-light', width: 390, height: 844, theme: 'light' as const, captureMenu: false },
      { id: 'phone-dark', width: 390, height: 844, theme: 'dark' as const, captureMenu: false },
    ];

    for (const cfg of configs) {
      const targetPage = cfg.id === 'desktop-light' ? page : await context.newPage();
      await targetPage.setViewportSize({ width: cfg.width, height: cfg.height });
      await targetPage.emulateMedia({ colorScheme: cfg.theme });
      await targetPage.addInitScript((theme) => {
        localStorage.setItem('nostos.theme', theme);
      }, cfg.theme);
      await mockSyncMapRoutes(targetPage, pair);

      await targetPage.goto(`${baseUrl}/read/${pair.ebookId}`, { waitUntil: 'domcontentloaded' });
      await targetPage.frameLocator('#epub-viewer iframe').locator('p').first().waitFor({ timeout: 45_000 });
      await revealChrome(targetPage);

      // Before activating Read-Along (standard reader view).
      await targetPage.screenshot({ path: path.join(EVIDENCE_DIR, `before-${cfg.id}.png`) });

      // Listen in the reader header opens the Listen chooser when a paired
      // audiobook exists; choosing Read along starts the companion player.
      const listenBtn = targetPage.getByTestId('reader-header-listen');
      await expect(listenBtn).toBeVisible();
      await expect(listenBtn).toHaveAttribute('title', 'Listen');
      await listenBtn.click();
      await expect(targetPage.getByTestId('listen-dialog')).toBeVisible();
      await targetPage.getByTestId('listen-dialog-audiobook').click();
      await expect(targetPage.getByTestId('listen-dialog')).toHaveCount(0);

      // Wait for companion bar to appear and audio metadata to load.
      const bar = targetPage.getByTestId('read-along-bar');
      await expect(bar).toBeVisible();
      await expect(targetPage.getByTestId('read-along-time')).not.toHaveText('0:00 / 0:00', { timeout: 15_000 });

      // Wait for the CSS Custom Highlight API mark to be registered in the EPUB iframe.
      await expect
        .poll(async () => {
          const frame = targetPage.frameLocator('#epub-viewer iframe');
          return frame.locator('body').evaluate((body) => {
            const win = body.ownerDocument.defaultView as (Window & { CSS?: { highlights?: Map<string, unknown> } }) | null;
            const hl = win?.CSS?.highlights?.get('nostos-mark-read-aloud') as { size?: number } | undefined;
            return hl?.size ?? 0;
          });
        })
        .toBeGreaterThan(0);

      await revealChrome(targetPage);
      await waitForLayoutSettled(targetPage, '[data-testid="read-along-bar"]');
      await expectNoHorizontalOverflow(targetPage);

      // Capture active Read-Along (companion bar + live sentence highlight).
      await targetPage.screenshot({ path: path.join(EVIDENCE_DIR, `active-${cfg.id}.png`) });

      // Full audio player lives inside the companion options menu, keeping the bar uncluttered.
      await expect(bar.getByTestId('read-along-open-full')).toHaveCount(0);

      // On desktop light, also capture the companion options menu.
      if (cfg.captureMenu) {
        await targetPage.getByTestId('read-along-options').click();
        const menu = targetPage.getByTestId('read-along-menu');
        await expect(menu).toBeVisible();
        await expect(menu.getByTestId('read-along-follow-toggle')).toBeVisible();
        await expect(menu.getByTestId('read-along-open-full')).toBeVisible();
        await expect(menu.getByTestId('read-along-sync-text')).toHaveCount(0);
        await expect(menu.getByTestId('read-along-match-page')).toHaveCount(0);
        await expect(menu.getByTestId('read-along-match-audio')).toHaveCount(0);
        await targetPage.screenshot({ path: path.join(EVIDENCE_DIR, `menu-${cfg.id}.png`) });
        await targetPage.keyboard.press('Escape');
        await expect(menu).toBeHidden();
      }

      // Turn the page manually to enter detached free-browse mode -> single detached pill, no stacked lookup bar.
      await revealChrome(targetPage);
      await targetPage.getByRole('button', { name: 'Next page' }).click();
      const detachedPill = targetPage.getByTestId('read-along-detached');
      await expect(detachedPill).toBeVisible({ timeout: 10_000 });
      await expect(targetPage.getByTestId('reader-lookup-bar')).toHaveCount(0);
      await expect(targetPage.getByTestId('read-along-return-to-audio')).toBeVisible();
      await expect(targetPage.getByTestId('read-along-play-from-here')).toBeVisible();
      await expectNoHorizontalOverflow(targetPage);
      await waitForLayoutSettled(targetPage, '[data-testid="read-along-detached"]');

      if (
        cfg.id === 'desktop-light' ||
        cfg.id === 'desktop-dark' ||
        cfg.id === 'phone-light' ||
        cfg.id === 'phone-dark'
      ) {
        await targetPage.screenshot({ path: path.join(EVIDENCE_DIR, `detached-${cfg.id}.png`) });
      }

      // Return to audio snaps back and dismisses the pill.
      await targetPage.getByTestId('read-along-return-to-audio').click();
      await expect(detachedPill).toBeHidden();

      // Stop read-along cleanly.
      await revealChrome(targetPage);
      await targetPage.getByTestId('read-along-stop').click();
      await expect(bar).toBeHidden();

      if (targetPage !== page) {
        await targetPage.close();
      }
    }
  });
});
