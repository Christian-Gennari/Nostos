/**
 * PDF reader polish regressions: zoom steps from a named fit must follow the
 * rendered scale (not jump to a hardcoded 110%/90%), wheel zoom must reach the
 * reader's label and saved zoom, and dark inverted pages must use the neutral
 * grayscale filter instead of hue-rotating subpixel colour fringes.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { apiPost, loadFixture, newRunId } from './support/fixture';
import { openReferenceRailOnLoad, waitForStudioEditor } from './support/studio-editor';

const PDF_BYTES = readFileSync(path.join(__dirname, 'assets', 'reader-notes.pdf'));

test.use({ serviceWorkers: 'block' });

async function seedPdf(baseUrl: string): Promise<string> {
  const created = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'ebook',
    title: `PDF polish ${newRunId()}`,
    author: 'E2E',
  });
  const bookId = created?.book?.id ?? created?.bookId ?? created?.id;
  const form = new FormData();
  form.append('file', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'polish.pdf');
  const upload = await fetch(`${baseUrl}/api/books/${bookId}/file`, { method: 'POST', body: form });
  expect(upload.ok).toBe(true);
  return bookId;
}

async function openPdf(page: Page, baseUrl: string, bookId: string): Promise<void> {
  await page.goto(`${baseUrl}/read/${bookId}`, { waitUntil: 'domcontentloaded' });
  await page.locator('#viewerContainer .page[data-page-number="1"] canvas').waitFor({ timeout: 60_000 });
  await page.locator('#viewerContainer .page[data-page-number="1"] .textLayer span').first().waitFor({
    timeout: 30_000,
  });
}

test('zooming in from Fit width enlarges the page and wheel zoom updates the reader', async ({ page }) => {
  const { baseUrl } = loadFixture();
  const bookId = await seedPdf(baseUrl);
  await openPdf(page, baseUrl, bookId);

  const pageWidth = () =>
    page
      .locator('#viewerContainer .page[data-page-number="1"]')
      .evaluate((el) => el.getBoundingClientRect().width);
  const zoomValue = page.locator('[aria-labelledby="pdf-zoom"] .typo-step-value');

  const fitWidth = await pageWidth();
  await page.mouse.click(950, 650);
  await page.getByTestId('typo-toggle').click();
  await expect(zoomValue).toHaveText('Fit width');

  // The old code jumped from fit-width (~157% here) to 110%, shrinking the page.
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(pageWidth).toBeGreaterThan(fitWidth + 20);
  await expect(zoomValue).toHaveText(/^\d+%$/);
  const afterStep = await zoomValue.textContent();

  // Ctrl+wheel is handled inside pdf.js; its value must reach the reader's
  // label and per-book zoom storage, not leave the next +/- on a stale fit.
  await page.keyboard.down('Control');
  await page.mouse.move(400, 350);
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await expect(zoomValue).not.toHaveText(afterStep ?? '');
  await expect
    .poll(() => page.evaluate((id) => localStorage.getItem(`nostos.pdf-zoom.${id}`), bookId))
    .not.toBeNull();
});

test('dark inverted pages use neutral grayscale inversion instead of hue-rotating text fringes', async ({
  page,
}) => {
  const { baseUrl } = loadFixture();
  await page.addInitScript(() => localStorage.setItem('nostos.theme', 'dark'));
  const bookId = await seedPdf(baseUrl);
  await openPdf(page, baseUrl, bookId);

  await expect
    .poll(() =>
      page.locator('.canvasWrapper').first().evaluate((el) => getComputedStyle(el).filter),
    )
    .toBe('grayscale(1) invert(0.93)');
  await expect
    .poll(() =>
      page.locator('.textLayer').first().evaluate((el) => getComputedStyle(el).filter),
    )
    .toBe('invert(0.93) hue-rotate(180deg)');
});

test('a dark PDF passage preview renders its page with the same grayscale inversion', async ({
  page,
}) => {
  const { baseUrl } = loadFixture();
  const run = newRunId();
  await page.addInitScript(() => localStorage.setItem('nostos.theme', 'dark'));
  await openReferenceRailOnLoad(page);

  const created = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'ebook',
    title: `PDF passage polish ${run}`,
    author: 'E2E',
  });
  const bookId = created?.book?.id ?? created?.bookId ?? created?.id;
  const form = new FormData();
  form.append('file', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'passage.pdf');
  expect((await fetch(`${baseUrl}/api/books/${bookId}/file`, { method: 'POST', body: form })).ok).toBe(
    true,
  );
  const passage = await apiPost<{ id: string }>(baseUrl, `/api/books/${bookId}/notes`, {
    content: '',
    kind: 'passage',
    passageTitle: 'Opening lines',
    sourceAnchorKind: 'pdf_page',
    sourceAnchorValue: '1',
    passageEnd: '2',
  });
  const writing = await apiPost<{ id: string }>(baseUrl, '/api/writings', {
    name: `Quote ${run}`,
    type: 'Document',
    parentId: null,
  });
  await apiPost(baseUrl, `/api/writings/${writing.id}/notes`, { noteId: passage.id });

  await page.goto(`${baseUrl}/studio?writingId=${writing.id}`, { waitUntil: 'domcontentloaded' });
  await waitForStudioEditor(page);
  await page.locator('.kept-sources-content .reference-source-row-main').first().click();
  await page.getByTestId('studio-quote-from-passage').click();

  const canvas = page.getByTestId('passage-viewer-pdf-page').first();
  await canvas.waitFor({ timeout: 30_000 });
  await expect(page.locator('.pv-pdf-sheet.is-ready')).toBeVisible({ timeout: 30_000 });
  // The canvas must actually contain drawn pixels, not just exist while loading.
  await expect
    .poll(() =>
      canvas.evaluate((el) => {
        if (el.width <= 0 || el.height <= 0) return false;
        const ctx = el.getContext('2d');
        if (!ctx) return false;
        const data = ctx.getImageData(0, 0, Math.min(el.width, 20), Math.min(el.height, 20)).data;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
        return false;
      }),
    )
    .toBe(true);
  await expect
    .poll(() => canvas.evaluate((el) => getComputedStyle(el).filter))
    .toBe('grayscale(1) invert(0.93)');
});
