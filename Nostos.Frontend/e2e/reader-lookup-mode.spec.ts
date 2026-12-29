/**
 * End-to-end acceptance tests for Reader Lookup Mode (PR 2: EPUB + PDF).
 *
 * Uses the production Angular build, real SelfHosted backend (isolated temp DB),
 * real epub.js and PDF.js, and verifies zero `PUT /api/books/{id}/progress`
 * network calls during lookup.
 */
import { expect, test, type Page, type Request } from '@playwright/test';
import JSZip from 'jszip';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { apiGet, apiPost, apiPut, loadFixture, newRunId } from './support/fixture';

test.use({ serviceWorkers: 'block' });

const CAPTURE_SHOTS = process.env['CAPTURE_LOOKUP_SHOTS'] === '1';
const SHOTS_DIR = path.join(__dirname, 'visual-evidence', 'reader-lookup-mode');

interface ProgressPut {
  url: string;
  body: { location?: string; percentage?: number; reopen?: boolean };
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

async function buildMultiChapterEpub(): Promise<{
  bytes: Buffer;
  ch1Cfi: string;
  ch5Cfi: string;
  ch9Cfi: string;
}> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
      `<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );

  const chapterCount = 10;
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
        `Unique token lookupMarker${i} appears here so search and quotes land cleanly in chapter ${i}. ` +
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
      `<head><meta name="dtb:uid" content="nostos-lookup-epub"/></head><docTitle><text>Lookup Study</text></docTitle>` +
      `<navMap>${navPoints.join('')}</navMap></ncx>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">` +
      `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Lookup Study</dc:title>` +
      `<dc:identifier id="uid">nostos-lookup-epub</dc:identifier><dc:language>en</dc:language></metadata>` +
      `<manifest>${manifestItems.join('')}</manifest>` +
      `<spine toc="ncx">${spineItems.join('')}</spine></package>`,
  );

  const bytes = await zip.generateAsync({ type: 'nodebuffer', mimeType: 'application/epub+zip' });
  return {
    bytes,
    ch1Cfi: 'epubcfi(/6/2[ch1]!/4/2/1:0)',
    ch5Cfi: 'epubcfi(/6/10[ch5]!/4/2/1:0)',
    ch9Cfi: 'epubcfi(/6/18[ch9]!/4/2/1:0)',
  };
}

function buildMultiPagePdf(pageCount: number): Buffer {
  const objects: Array<string | null> = ['<< /Type /Catalog /Pages 2 0 R >>', null];
  const kids: number[] = [];

  for (let i = 1; i <= pageCount; i++) {
    const pageObject = objects.length + 1;
    const streamObject = pageObject + 1;
    kids.push(pageObject);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents ${streamObject} 0 R /Resources << /Font << /F1 999 0 R >> >> >>`,
    );
    const body = `BT /F1 18 Tf 50 520 Td (Page ${i} lookupMarker${i} harbour wall lighthouse) Tj ET`;
    objects.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  }

  const fontObject = objects.length + 1;
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  objects[1] = `<< /Type /Pages /Kids [${kids.map((n) => `${n} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  for (let i = 2; i < objects.length - 1; i += 2) {
    objects[i] = objects[i]!.replace('999 0 R', `${fontObject} 0 R`);
  }

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function seedBook(
  baseUrl: string,
  title: string,
  bytes: Buffer,
  fileName: string,
  mediaType: string,
): Promise<string> {
  const created = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'ebook',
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

async function waitForPdfReady(page: Page, expectedPage?: number): Promise<void> {
  await page.locator('#viewerContainer canvas').first().waitFor({ timeout: 45_000 });
  if (expectedPage !== undefined) {
    await expect(page.locator('.page-input')).toHaveValue(String(expectedPage), { timeout: 30_000 });
  }
}

async function revealChrome(page: Page): Promise<void> {
  if (await page.getByRole('button', { name: 'Contents' }).isVisible().catch(() => false)) return;
  const vp = page.viewportSize()!;
  await page.mouse.click(vp.width / 2, vp.height / 2);
  await expect(page.getByRole('button', { name: 'Contents' })).toBeVisible({ timeout: 5_000 });
}

async function openTocAndClick(page: Page, label: string): Promise<void> {
  await revealChrome(page);
  await page.getByRole('button', { name: 'Contents' }).click();
  const panel = page.locator('.toc-panel.open');
  await expect(panel).toBeVisible();
  await panel.locator('.toc-item', { hasText: label }).first().click();
}

async function jumpPdfPageInput(page: Page, targetPage: number): Promise<void> {
  await revealChrome(page);
  const input = page.locator('.page-input');
  await expect(input).toBeVisible();
  await input.click();
  await input.fill(String(targetPage));
  await input.press('Enter');
}

async function maybeCapture(page: Page, name: string): Promise<void> {
  if (!CAPTURE_SHOTS) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: false });
}

test.describe('Reader Lookup Mode (EPUB)', () => {
  test('Cases 1, 2, 4, 5: lookup link, multi-jump, Go back, Read from here + Undo send zero spurious progress PUTs', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const epub = await buildMultiChapterEpub();
    const bookId = await seedBook(
      baseUrl,
      `EPUB Lookup ${newRunId()}`,
      epub.bytes,
      'lookup.epub',
      'application/epub+zip',
    );
    await apiPut(baseUrl, `/api/books/${bookId}/progress`, { location: epub.ch5Cfi, percentage: 50 });

    const puts = trackProgressPuts(page, bookId);

    // Case 1: bare source link (missing intent) defaults to lookup.
    await page.goto(
      `${baseUrl}/read/${bookId}?sourceCfi=${encodeURIComponent(epub.ch1Cfi)}`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForEpubReady(page);

    const bar = page.getByTestId('reader-lookup-bar');
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('Your place: 50%');
    await expect(page.getByTestId('lookup-go-back')).toBeVisible();
    await expect(page.getByTestId('lookup-read-from-here')).toBeVisible();

    // Wait >1500ms, turn a page during lookup, wait >1500ms -> ZERO progress PUTs.
    await page.waitForTimeout(1600);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(1600);
    expect(puts.length).toBe(0);

    // Case 4: jump to another chapter via TOC while in lookup -> saved place stays 50%, still ZERO PUTs.
    await openTocAndClick(page, 'Chapter 9');
    await page.waitForTimeout(1600);
    await expect(bar).toContainText('Your place: 50%');
    expect(puts.length).toBe(0);

    // Reloading keeps lookup mode (source params were NOT stripped while active).
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
    await page.waitForTimeout(1400);
    expect(puts.length).toBe(0);

    // Case 2: Go back restores saved place, strips URL params, writes ZERO progress.
    await page.getByTestId('lookup-go-back').click();
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await page.waitForTimeout(1500);
    expect(puts.length).toBe(0);

    // Re-enter lookup via TOC jump from normal reading, then Case 5: Read from here + Undo.
    await openTocAndClick(page, 'Chapter 9');
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
    await page.waitForTimeout(1300);
    expect(puts.length).toBe(0);

    await page.getByTestId('lookup-read-from-here').click();
    await expect.poll(() => puts.length).toBe(1);
    await expect(page.getByTestId('lookup-place-moved-bar')).toBeVisible();
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);

    // Undo restores the 50% saved place.
    await page.getByTestId('lookup-undo').click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[1].body.percentage).toBe(50);
    expect(puts[1].body.location).toBe(epub.ch5Cfi);
    await expect(page.getByTestId('lookup-place-moved-bar')).toHaveCount(0);

    const after = await apiGet<any>(baseUrl, `/api/books/${bookId}`);
    expect(after.progressPercent).toBe(50);
    expect(after.lastLocation).toBe(epub.ch5Cfi);
  });

  test('Cases 3, 6, 7: turn-then-jump flushes new page; 5 turns emphasize & offer resume once; unstarted TOC vs note link', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const epub = await buildMultiChapterEpub();

    // Case 3 + Case 6 on a started EPUB
    const startedId = await seedBook(
      baseUrl,
      `EPUB Sustained ${newRunId()}`,
      epub.bytes,
      'sustained.epub',
      'application/epub+zip',
    );
    await apiPut(baseUrl, `/api/books/${startedId}/progress`, { location: epub.ch9Cfi, percentage: 85 });

    const puts = trackProgressPuts(page, startedId);
    await page.goto(`${baseUrl}/read/${startedId}`, { waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await page.waitForTimeout(600);

    // Turn 1 page forward, then immediately jump via TOC within <1s debounce -> flushes new page first!
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(250);
    await openTocAndClick(page, 'Chapter 1');
    await expect.poll(() => puts.length).toBe(1);
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();

    const flushedPutCount = puts.length;
    // Blur the Contents button restored by closing the TOC drawer so ArrowRight turns pages.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // Case 6: 5 forward page turns during lookup emphasize "Read from here" without writing progress.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(350);
    }
    await expect(page.getByTestId('lookup-read-from-here')).toHaveClass(/is-emphasized/);
    await page.waitForTimeout(1400);
    expect(puts.length).toBe(flushedPutCount);

    // Reopen book normally -> shows resume offer ONCE.
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.goto(`${baseUrl}/read/${startedId}`, { waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await expect(page.getByTestId('lookup-resume-offer')).toBeVisible();

    // Reload -> offer was consumed and does not show again.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await expect(page.getByTestId('lookup-resume-offer')).toHaveCount(0);

    // Case 7: Unstarted EPUB via note link enters lookup ("Not started", no "Go back", 0 PUTs)
    const unstartedId = await seedBook(
      baseUrl,
      `EPUB Unstarted ${newRunId()}`,
      epub.bytes,
      'unstarted.epub',
      'application/epub+zip',
    );
    const unstartedPuts = trackProgressPuts(page, unstartedId);
    await page.goto(
      `${baseUrl}/read/${unstartedId}?sourceCfi=${encodeURIComponent(epub.ch5Cfi)}&intent=lookup`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForEpubReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toContainText('Not started');
    await expect(page.getByTestId('lookup-go-back')).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(unstartedPuts.length).toBe(0);

    // Unstarted EPUB opened directly: TOC jump is ordinary reading and saves!
    await page.goto(`${baseUrl}/read/${unstartedId}`, { waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await openTocAndClick(page, 'Chapter 5');
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    await expect.poll(() => unstartedPuts.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
  });

  test('Cases 8, 9, 10, 11: finished EPUB & cross-edition finished stay finished until explicit Read again', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const epub = await buildMultiChapterEpub();
    const finishedId = await seedBook(
      baseUrl,
      `EPUB Finished ${newRunId()}`,
      epub.bytes,
      'finished.epub',
      'application/epub+zip',
    );
    await apiPut(baseUrl, `/api/books/${finishedId}/progress`, { location: epub.ch9Cfi, percentage: 100 });
    const before = await apiGet<any>(baseUrl, `/api/books/${finishedId}`);
    expect(before.finishedAt).toBeTruthy();

    const puts = trackProgressPuts(page, finishedId);
    await page.goto(
      `${baseUrl}/read/${finishedId}?sourceCfi=${encodeURIComponent(epub.ch1Cfi)}&intent=lookup`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForEpubReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toContainText('Finished');
    await expect(page.getByTestId('lookup-read-again')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(1500);
    expect(puts.length).toBe(0);

    // Cross-edition finished: link a second unfinished EPUB to this work -> opens in finished lookup.
    const secondId = await seedBook(
      baseUrl,
      `EPUB Edition 2 ${newRunId()}`,
      epub.bytes,
      'ed2.epub',
      'application/epub+zip',
    );
    await apiPost(baseUrl, `/api/books/${secondId}/work/link`, { targetBookId: finishedId });
    const secondPuts = trackProgressPuts(page, secondId);
    await page.goto(`${baseUrl}/read/${secondId}`, { waitUntil: 'domcontentloaded' });
    await waitForEpubReady(page);
    await expect(page.getByTestId('reader-lookup-bar')).toContainText('Finished');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(1500);
    expect(secondPuts.length).toBe(0);

    // Back to finishedId -> click Read again -> Cancel keeps finished -> Confirm sends reopen: true.
    await page.goto(
      `${baseUrl}/read/${finishedId}?sourceCfi=${encodeURIComponent(epub.ch1Cfi)}&intent=lookup`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForEpubReady(page);
    await page.getByTestId('lookup-read-again').click();
    const modal = page.getByTestId('lookup-read-again-confirm').locator('dialog[role="alertdialog"]');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Read from here again? This clears this edition's finish date.");
    await modal.locator('.btn-cancel').click();
    await expect(modal).toHaveCount(0);
    expect(puts.length).toBe(0);

    await page.getByTestId('lookup-read-again').click();
    await expect(modal).toBeVisible();
    await modal.locator('.btn-confirm').click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].body.reopen).toBe(true);
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);

    const after = await apiGet<any>(baseUrl, `/api/books/${finishedId}`);
    expect(after.finishedAt).toBeNull();
  });
});

test.describe('Reader Lookup Mode (PDF)', () => {
  test('Cases 1-6: PDF lookup link, page input jump, multi-jump, Go back, Read from here + Undo, sustained turns', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const pdfBytes = buildMultiPagePdf(12);
    const bookId = await seedBook(
      baseUrl,
      `PDF Lookup ${newRunId()}`,
      pdfBytes,
      'lookup.pdf',
      'application/pdf',
    );
    const savedLoc = JSON.stringify({ pageNumber: 9, yPercent: 0, rects: [] });
    await apiPut(baseUrl, `/api/books/${bookId}/progress`, { location: savedLoc, percentage: 75 });

    const puts = trackProgressPuts(page, bookId);

    // Case 1: bare sourcePage defaults to lookup.
    await page.goto(`${baseUrl}/read/${bookId}?sourcePage=1`, { waitUntil: 'domcontentloaded' });
    await waitForPdfReady(page, 1);

    const bar = page.getByTestId('reader-lookup-bar');
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('Your place: 75%');
    await page.waitForTimeout(1600);
    expect(puts.length).toBe(0);

    // Case 6: 5 consecutive forward turns (1 -> 6, before saved page 9) emphasize Read from here with ZERO PUTs.
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(150);
    }
    await expect(page.locator('.page-input')).toHaveValue('6');
    await expect(page.getByTestId('lookup-read-from-here')).toHaveClass(/is-emphasized/);
    await page.waitForTimeout(1500);
    expect(puts.length).toBe(0);

    // Auto-return: paging forward onto the saved page (6 -> 9) ends lookup automatically with ZERO PUTs.
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(150);
    }
    await expect(page.locator('.page-input')).toHaveValue('9');
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await page.waitForTimeout(1400);
    expect(puts.length).toBe(0);

    // Case 2: Re-enter lookup via page-input jump -> Go back restores page 9 with ZERO PUTs.
    await jumpPdfPageInput(page, 2);
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
    await page.getByTestId('lookup-go-back').click();
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    await expect(page.locator('.page-input')).toHaveValue('9');
    await page.waitForTimeout(1400);
    expect(puts.length).toBe(0);

    // Case 3: turn 1 page forward (9 -> 10), then page-input jump within 1s -> flushes page 10 first, enters lookup.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.page-input')).toHaveValue('10');
    await jumpPdfPageInput(page, 3);
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].body.location).toContain('"pageNumber":10');
    await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
    await page.waitForTimeout(1400);
    expect(puts.length).toBe(1);

    // Case 5: Read from here moves place to page 3, Undo restores page 10.
    await page.getByTestId('lookup-read-from-here').click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[1].body.location).toContain('"pageNumber":3');
    await expect(page.getByTestId('lookup-place-moved-bar')).toBeVisible();

    await page.getByTestId('lookup-undo').click();
    await expect.poll(() => puts.length).toBe(3);
    expect(puts[2].body.location).toContain('"pageNumber":10');
    await expect(page.locator('.page-input')).toHaveValue('10');
  });

  test('Cases 7-11: unstarted PDF note vs page-input jump; finished PDF stays finished until Read again', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const pdfBytes = buildMultiPagePdf(10);

    // Case 7: unstarted PDF via note link stays unstarted ("Not started", no Go back, 0 PUTs)
    const unstartedId = await seedBook(
      baseUrl,
      `PDF Unstarted ${newRunId()}`,
      pdfBytes,
      'unstarted.pdf',
      'application/pdf',
    );
    const unstartedPuts = trackProgressPuts(page, unstartedId);
    await page.goto(`${baseUrl}/read/${unstartedId}?sourcePage=5&intent=lookup`, {
      waitUntil: 'domcontentloaded',
    });
    await waitForPdfReady(page, 5);
    await expect(page.getByTestId('reader-lookup-bar')).toContainText('Not started');
    await expect(page.getByTestId('lookup-go-back')).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(unstartedPuts.length).toBe(0);

    // Unstarted PDF direct open + page-input jump -> normal reading (saves!)
    await page.goto(`${baseUrl}/read/${unstartedId}`, { waitUntil: 'domcontentloaded' });
    await waitForPdfReady(page, 1);
    await page.waitForTimeout(700);
    await jumpPdfPageInput(page, 6);
    await expect(page.getByTestId('reader-lookup-bar')).toHaveCount(0);
    await expect.poll(() => unstartedPuts.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);

    // Cases 8-11: Finished PDF + Read again
    const finishedId = await seedBook(
      baseUrl,
      `PDF Finished ${newRunId()}`,
      pdfBytes,
      'finished.pdf',
      'application/pdf',
    );
    await apiPut(baseUrl, `/api/books/${finishedId}/progress`, {
      location: JSON.stringify({ pageNumber: 10, yPercent: 0, rects: [] }),
      percentage: 100,
    });
    const finPuts = trackProgressPuts(page, finishedId);
    await page.goto(`${baseUrl}/read/${finishedId}?sourcePage=2&intent=lookup`, {
      waitUntil: 'domcontentloaded',
    });
    await waitForPdfReady(page, 2);
    await expect(page.getByTestId('reader-lookup-bar')).toContainText('Finished');
    await page.waitForTimeout(1500);
    expect(finPuts.length).toBe(0);

    await page.getByTestId('lookup-read-again').click();
    const modal = page.getByTestId('lookup-read-again-confirm').locator('dialog[role="alertdialog"]');
    await expect(modal).toBeVisible();
    await modal.locator('.btn-confirm').click();
    await expect.poll(() => finPuts.length).toBe(1);
    expect(finPuts[0].body.reopen).toBe(true);
    const after = await apiGet<any>(baseUrl, `/api/books/${finishedId}`);
    expect(after.finishedAt).toBeNull();
  });

  test('Visual evidence capture (desktop & phone, light & dark)', async ({ page }) => {
    test.skip(!CAPTURE_SHOTS, 'Only runs when CAPTURE_LOOKUP_SHOTS=1');
    const { baseUrl } = loadFixture();
    const epub = await buildMultiChapterEpub();
    const readingId = await seedBook(
      baseUrl,
      'The Harbour Wall',
      epub.bytes,
      'harbour.epub',
      'application/epub+zip',
    );
    await apiPut(baseUrl, `/api/books/${readingId}/progress`, { location: epub.ch5Cfi, percentage: 56 });

    const finishedId = await seedBook(
      baseUrl,
      'Winter Notes',
      epub.bytes,
      'winter.epub',
      'application/epub+zip',
    );
    await apiPut(baseUrl, `/api/books/${finishedId}/progress`, { location: epub.ch9Cfi, percentage: 100 });

    const configs = [
      { label: 'desktop-light', width: 1280, height: 800, theme: 'light' },
      { label: 'desktop-dark', width: 1280, height: 800, theme: 'dark' },
      { label: 'phone-light', width: 390, height: 844, theme: 'light' },
      { label: 'phone-dark', width: 390, height: 844, theme: 'dark' },
    ] as const;

    for (const cfg of configs) {
      await page.setViewportSize({ width: cfg.width, height: cfg.height });
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await page.evaluate((theme) => {
        localStorage.setItem('nostos.theme', theme);
      }, cfg.theme);

      // 1. Lookup Bar ("Your place: 56% | Go back | Read from here")
      await page.goto(
        `${baseUrl}/read/${readingId}?sourceCfi=${encodeURIComponent(epub.ch1Cfi)}&intent=lookup`,
        { waitUntil: 'domcontentloaded' },
      );
      await waitForEpubReady(page);
      await expect(page.getByTestId('reader-lookup-bar')).toBeVisible();
      await page.waitForTimeout(400);
      await maybeCapture(page, `lookup-bar-${cfg.label}`);

      // 2. Finished lookup bar + Read again confirmation dialog (desktop-light, desktop-dark, phone-light, phone-dark)
      await page.goto(
        `${baseUrl}/read/${finishedId}?sourceCfi=${encodeURIComponent(epub.ch1Cfi)}&intent=lookup`,
        { waitUntil: 'domcontentloaded' },
      );
      await waitForEpubReady(page);
      await expect(page.getByTestId('reader-lookup-bar')).toContainText('Finished');
      await page.waitForTimeout(300);
      await maybeCapture(page, `finished-bar-${cfg.label}`);

      await page.getByTestId('lookup-read-again').click();
      await expect(
        page.getByTestId('lookup-read-again-confirm').locator('dialog[role="alertdialog"]'),
      ).toBeVisible();
      await page.waitForTimeout(250);
      await maybeCapture(page, `read-again-modal-${cfg.label}`);
      await page.getByTestId('lookup-read-again-confirm').locator('.btn-cancel').click();
    }

    // 3. Place moved + Undo bar (desktop-light & phone-dark)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => localStorage.setItem('nostos.theme', 'light'));
    await page.goto(
      `${baseUrl}/read/${readingId}?sourceCfi=${encodeURIComponent(epub.ch1Cfi)}&intent=lookup`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForEpubReady(page);
    await page.getByTestId('lookup-read-from-here').click();
    await expect(page.getByTestId('lookup-place-moved-bar')).toBeVisible();
    await page.waitForTimeout(250);
    await maybeCapture(page, 'place-moved-undo-desktop-light');
  });
});
