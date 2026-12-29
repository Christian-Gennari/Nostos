/**
 * End-to-end acceptance tests for audiobook lookup mode, edition-switch mode
 * preservation and audio lookup-bar layout (PR 3: Cases 13–16).
 *
 * Uses the production Angular build and the real SelfHosted backend (isolated
 * temp DB). Verifies zero `PUT /api/books/{id}/progress` calls while an
 * audiobook is in lookup mode and captures the audio lookup bar on desktop and
 * phone in light and dark themes.
 */
import { expect, test, type Page, type Request } from '@playwright/test';
import JSZip from 'jszip';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { apiGet, apiPost, apiPut, loadFixture, newRunId } from './support/fixture';
import { waitForAnimations, waitForLayoutSettled } from './support/waits';

test.use({ serviceWorkers: 'block' });

const SHOTS_DIR = path.join(__dirname, 'visual-evidence', 'reader-lookup-audio');

// MPEG-2 Layer III, 64 kbps, 22.05 kHz — 1000 frames ≈ 26.1 s of valid MP3.
const MP3_FRAME_BYTES = 208;
function buildMp3Bytes(frames = 1000): Buffer {
  const frame = Buffer.alloc(MP3_FRAME_BYTES);
  Buffer.from([0xff, 0xf3, 0x80, 0xc4]).copy(frame);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}
const MP3_BYTES = buildMp3Bytes(1000);

interface ProgressPut {
  url: string;
  body: { location?: string; percentage?: number; reopen?: boolean; playbackRate?: number };
}

function trackProgressPuts(page: Page, bookId: string): ProgressPut[] {
  const puts: ProgressPut[] = [];
  page.on('request', (req: Request) => {
    if (req.method() === 'PUT' && req.url().includes(`/api/books/${bookId}/progress`)) {
      let body: ProgressPut['body'] = {};
      try {
        body = req.postDataJSON() as ProgressPut['body'];
      } catch {
        // ignore non-JSON
      }
      puts.push({ url: req.url(), body });
    }
  });
  return puts;
}

const xhtml = (title: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?>\n` +
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head>` +
  `<body>${body}</body></html>`;

async function buildMultiChapterEpub(): Promise<{ bytes: Buffer; ch1Cfi: string; ch5Cfi: string }> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
      `<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  const chapterCount = 6;
  const navPoints: string[] = [];
  const manifestItems: string[] = [
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
  ];
  const spineItems: string[] = [];
  for (let i = 1; i <= chapterCount; i++) {
    const id = `ch${i}`;
    const href = `${id}.xhtml`;
    const paras = Array.from(
      { length: 6 },
      (_, p) =>
        `<p id="p${i}_${p + 1}">Chapter ${i} paragraph ${p + 1}. ` +
        `The long winter road curved along the harbour wall toward the lighthouse.</p>`,
    ).join('');
    zip.file(`OEBPS/${href}`, xhtml(`Chapter ${i}`, `<h1>Chapter ${i}</h1>${paras}`));
    navPoints.push(
      `<navPoint id="n${i}" playOrder="${i}"><navLabel><text>Chapter ${i}</text></navLabel><content src="${href}"/></navPoint>`,
    );
    manifestItems.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${id}"/>`);
  }
  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">` +
      `<head><meta name="dtb:uid" content="nostos-audio-lookup-epub"/></head><docTitle><text>Audio Lookup Study</text></docTitle>` +
      `<navMap>${navPoints.join('')}</navMap></ncx>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">` +
      `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Audio Lookup Study</dc:title>` +
      `<dc:identifier id="uid">nostos-audio-lookup-epub</dc:identifier><dc:language>en</dc:language></metadata>` +
      `<manifest>${manifestItems.join('')}</manifest>` +
      `<spine toc="ncx">${spineItems.join('')}</spine></package>`,
  );
  const bytes = await zip.generateAsync({ type: 'nodebuffer', mimeType: 'application/epub+zip' });
  return {
    bytes,
    ch1Cfi: 'epubcfi(/6/2[ch1]!/4/2/1:0)',
    ch5Cfi: 'epubcfi(/6/10[ch5]!/4/2/1:0)',
  };
}

async function seedBook(
  baseUrl: string,
  title: string,
  bytes: Buffer,
  fileName: string,
  mediaType: string,
  type: 'audiobook' | 'ebook',
): Promise<string> {
  const created = await apiPost<any>(baseUrl, '/api/books/', {
    type,
    title,
    author: 'E2E Author',
  });
  const bookId = created?.book?.id ?? created?.bookId ?? created?.id;
  if (!bookId) throw new Error(`No book id: ${JSON.stringify(created)}`);

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)], { type: mediaType }), fileName);
  const res = await fetch(`${baseUrl}/api/books/${bookId}/file`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`upload -> ${res.status}: ${await res.text()}`);
  return bookId as string;
}

async function waitForEpubReady(page: Page): Promise<void> {
  await page.locator('#epub-viewer iframe').first().waitFor({ timeout: 45_000 });
  await expect
    .poll(async () => {
      const text = await page
        .frameLocator('#epub-viewer iframe')
        .first()
        .locator('body')
        .textContent()
        .catch(() => '');
      return (text ?? '').trim().length;
    }, { timeout: 30_000 })
    .toBeGreaterThan(10);
}

async function waitForAudioReady(page: Page): Promise<void> {
  await page.getByTestId('audio-scrubber').waitFor({ timeout: 30_000 });
  await expect
    .poll(async () => page.getByTestId('audio-time-button').isDisabled().catch(() => true), {
      timeout: 20_000,
    })
    .toBe(false);
}

async function revealChrome(page: Page): Promise<void> {
  const layout = page.getByTestId('reader-layout');
  const cls = (await layout.getAttribute('class')) ?? '';
  if (cls.includes('chrome-visible')) return;
  const reveal = page.getByTestId('reader-chrome-reveal');
  if (await reveal.isVisible().catch(() => false)) {
    await reveal.focus();
    await page.keyboard.press('Enter');
    await expect(layout).toHaveClass(/chrome-visible/);
    return;
  }
  const vp = page.viewportSize()!;
  await page.mouse.click(vp.width / 2, vp.height / 2);
  await expect(layout).toHaveClass(/chrome-visible/).catch(() => undefined);
}

test.describe('Reader Lookup Mode (audiobook, PR 3)', () => {
  test('Cases 13–14: audiobook lookup link keeps zero PUTs across playback controls, Go back restores, skip is ordinary listening', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const bookId = await seedBook(
      baseUrl,
      `Audio Lookup ${newRunId()}`,
      MP3_BYTES,
      'lookup.mp3',
      'audio/mpeg',
      'audiobook',
    );
    await apiPut(baseUrl, `/api/books/${bookId}/progress`, { location: '12', percentage: 46 });
    const puts = trackProgressPuts(page, bookId);

    // Bare lookup intent enters lookup mode with the persistent bar.
    await page.goto(`${baseUrl}/read/${bookId}?sourceTime=2&intent=lookup`, {
      waitUntil: 'domcontentloaded',
    });
    await waitForAudioReady(page);
    const bar = page.getByTestId('reader-lookup-bar');
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('Your place: 46%');
    await expect(page.getByTestId('lookup-go-back')).toBeVisible();
    await expect(page.getByTestId('lookup-read-from-here')).toBeVisible();

    // Skip forward is ordinary playback, but lookup gates every save path.
    await page.getByTestId('audio-forward').click();
    await page.waitForTimeout(1600);
    expect(puts.length).toBe(0);

    // Go back restores the saved 12s place and strips the source params, no PUT.
    await page.getByTestId('lookup-go-back').click();
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await expect(page.getByTestId('audio-time-button')).toHaveText('0:12');
    await page.waitForTimeout(1500);
    expect(puts.length).toBe(0);

    // Without lookup mode, skip saves normally.
    await page.getByTestId('audio-forward').click();
    await expect.poll(() => puts.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
    expect(parseFloat(puts[0].body.location ?? '0')).toBeGreaterThan(12);
  });

  test('Case 13: finished audiobook opens Finished and Read again reopens it', async ({ page }) => {
    const { baseUrl } = loadFixture();
    const bookId = await seedBook(
      baseUrl,
      `Audio Finished ${newRunId()}`,
      MP3_BYTES,
      'finished.mp3',
      'audio/mpeg',
      'audiobook',
    );
    await apiPut(baseUrl, `/api/books/${bookId}/progress`, { location: '26', percentage: 100 });
    const before = await apiGet<any>(baseUrl, `/api/books/${bookId}`);
    expect(before.finishedAt).toBeTruthy();

    const puts = trackProgressPuts(page, bookId);
    await page.goto(`${baseUrl}/read/${bookId}?sourceTime=2&intent=lookup`, {
      waitUntil: 'domcontentloaded',
    });
    await waitForAudioReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toContainText('Finished');
    await expect(page.getByTestId('lookup-read-again')).toBeVisible();
    await page.waitForTimeout(1400);
    expect(puts.length).toBe(0);

    await page.getByTestId('lookup-read-again').click();
    const modal = page.getByTestId('lookup-read-again-confirm').locator('dialog[role="alertdialog"]');
    await expect(modal).toBeVisible();
    await modal.locator('.btn-confirm').click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].body.reopen).toBe(true);
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    const after = await apiGet<any>(baseUrl, `/api/books/${bookId}`);
    expect(after.finishedAt).toBeNull();
  });

  test('Cases 15–16: edition switch preserves continue vs lookup intent and moves neither place in lookup', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const epub = await buildMultiChapterEpub();
    const epubId = await seedBook(
      baseUrl,
      `Switch Ebook ${newRunId()}`,
      epub.bytes,
      'switch.epub',
      'application/epub+zip',
      'ebook',
    );
    const audioId = await seedBook(
      baseUrl,
      `Switch Audio ${newRunId()}`,
      MP3_BYTES,
      'switch.mp3',
      'audio/mpeg',
      'audiobook',
    );
    await apiPost(baseUrl, `/api/books/${audioId}/work/link`, { targetBookId: epubId });
    await apiPut(baseUrl, `/api/books/${epubId}/progress`, { location: epub.ch5Cfi, percentage: 50 });
    await apiPut(baseUrl, `/api/books/${audioId}/progress`, { location: '12', percentage: 46 });

    await page.route(`**/api/books/${epubId}/alignment/locate-audio`, (route) =>
      route.fulfill({
        json: { located: true, positionSeconds: 4, probes: 1, score: 1, anchorStored: true },
      }),
    );

    async function openSwitchDialog(): Promise<void> {
      await revealChrome(page);
      await page.getByTestId('reader-more').click();
      await page.getByTestId('reader-switch-edition').click();
      await expect(page.getByTestId('switch-edition-dialog')).toBeVisible();
    }

    // Normal switch: continue intent, saves landing on the audio edition.
    await page.goto(`${baseUrl}/read/${epubId}`, { waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await page.waitForTimeout(600);
    const normalAudioPuts = trackProgressPuts(page, audioId);
    await openSwitchDialog();
    await page.getByTestId('switch-edition-audiobook').click();
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 15_000 }).toBe(
      `/read/${audioId}`,
    );
    const normalUrl = new URL(page.url());
    expect(normalUrl.searchParams.get('intent')).toBe('continue');
    expect(normalUrl.searchParams.get('sourceTime')).toBe('4');
    await waitForAudioReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    await expect.poll(() => normalAudioPuts.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    expect(normalAudioPuts[0].body.location).toBe('4');

    // Lookup switch: lookup intent on the target, neither edition moves.
    await apiPut(baseUrl, `/api/books/${audioId}/progress`, { location: '12', percentage: 46 });
    await apiPut(baseUrl, `/api/books/${epubId}/progress`, { location: epub.ch5Cfi, percentage: 50 });
    await page.goto(
      `${baseUrl}/read/${epubId}?sourceCfi=${encodeURIComponent(epub.ch1Cfi)}&intent=lookup`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForEpubReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
    // The previous audio page saved as it unloaded; reset the audio edition's
    // saved place so the lookup bar reports the place this test set.
    await apiPut(baseUrl, `/api/books/${audioId}/progress`, { location: '12', percentage: 46 });
    await page.evaluate(() => localStorage.removeItem('nostos.switch-edition.used'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
    const lookupAudioPuts = trackProgressPuts(page, audioId);
    const lookupEpubPuts = trackProgressPuts(page, epubId);
    await openSwitchDialog();
    await page.getByTestId('switch-edition-audiobook').click();
    await expect.poll(() => new URL(page.url()).pathname, { timeout: 15_000 }).toBe(
      `/read/${audioId}`,
    );
    const lookupUrl = new URL(page.url());
    expect(lookupUrl.searchParams.get('intent')).toBe('lookup');
    expect(lookupUrl.searchParams.get('sourceTime')).toBe('4');
    await waitForAudioReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
    await expect(page.getByTestId('reader-lookup-bar')).toContainText('Your place: 46%');
    await page.waitForTimeout(1500);
    expect(lookupAudioPuts.length).toBe(0);
    expect(lookupEpubPuts.length).toBe(0);
    const switched = await page.evaluate(() => localStorage.getItem('nostos.switch-edition.used'));
    expect(switched ?? '').not.toContain(audioId);
    expect(switched ?? '').not.toContain(epubId);
  });

  test('Visual evidence: audio lookup bar on desktop and phone, light and dark, never covers the player controls', async ({
    page,
    context,
  }) => {
    mkdirSync(SHOTS_DIR, { recursive: true });
    const { baseUrl } = loadFixture();
    const bookId = await seedBook(
      baseUrl,
      'The Harbour Wall (Audiobook)',
      MP3_BYTES,
      'harbour.mp3',
      'audio/mpeg',
      'audiobook',
    );
    await apiPut(baseUrl, `/api/books/${bookId}/progress`, { location: '12', percentage: 46 });

    const configs = [
      { id: 'desktop-light', width: 1280, height: 800, theme: 'light' as const },
      { id: 'desktop-dark', width: 1280, height: 800, theme: 'dark' as const },
      { id: 'phone-light', width: 390, height: 844, theme: 'light' as const },
      { id: 'phone-dark', width: 390, height: 844, theme: 'dark' as const },
    ];

    for (const cfg of configs) {
      const targetPage = cfg.id === 'desktop-light' ? page : await context.newPage();
      await targetPage.setViewportSize({ width: cfg.width, height: cfg.height });
      await targetPage.emulateMedia({ colorScheme: cfg.theme });
      await targetPage.addInitScript((theme) => {
        localStorage.setItem('nostos.theme', theme);
      }, cfg.theme);
      await targetPage.goto(
        `${baseUrl}/read/${bookId}?sourceTime=2&intent=lookup`,
        { waitUntil: 'domcontentloaded' },
      );
      await waitForAudioReady(targetPage);
      const bar = targetPage.getByTestId('reader-lookup-bar');
      await expect(bar).toBeVisible();
      await expect(bar).toContainText('Your place: 46%');
      await waitForLayoutSettled(targetPage, '[data-testid="reader-lookup-bar"]');
      await waitForAnimations(targetPage);

      const layout = await targetPage.evaluate(() => {
        const barEl = document.querySelector('[data-testid="reader-lookup-bar"]') as HTMLElement;
        const audioEl = document.querySelector('app-audio-reader') as HTMLElement;
        const forward = document.querySelector('[data-testid="audio-forward"]') as HTMLElement;
        const play = document.querySelector('.play-btn') as HTMLElement;
        const scrubber = document.querySelector('[data-testid="audio-scrubber"]') as HTMLElement;
        const barRect = barEl.getBoundingClientRect();
        const audioRect = audioEl.getBoundingClientRect();
        const forwardRect = forward.getBoundingClientRect();
        const playRect = play.getBoundingClientRect();
        const scrubberRect = scrubber.getBoundingClientRect();
        const intersects = (a: DOMRect, b: DOMRect) =>
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const inside = (child: DOMRect, host: DOMRect) =>
          child.top >= host.top - 1 && child.bottom <= host.bottom + 1;
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          barAudioOverlap: intersects(barRect, audioRect),
          barPlayOverlap: intersects(barRect, playRect),
          barForwardOverlap: intersects(barRect, forwardRect),
          controlsVisible:
            inside(playRect, audioRect) &&
            inside(forwardRect, audioRect) &&
            inside(scrubberRect, audioRect),
        };
      });
      expect(layout.overflow).toBe(false);
      expect(layout.barAudioOverlap).toBe(false);
      expect(layout.barPlayOverlap).toBe(false);
      expect(layout.barForwardOverlap).toBe(false);
      expect(layout.controlsVisible).toBe(true);

      await targetPage.screenshot({
        path: path.join(SHOTS_DIR, `audio-lookup-${cfg.id}.png`),
        fullPage: false,
      });
      if (targetPage !== page) await targetPage.close();
    }
  });
});
