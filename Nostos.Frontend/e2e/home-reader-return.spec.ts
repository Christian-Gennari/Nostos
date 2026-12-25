/**
 * Closing the reader from a Home entry returns to Home, while closing it from
 * a book's page still returns to that page. Real EPUB, production build,
 * fixture backend; the Home highlight comes from the real resurfaced endpoint
 * with an earlier-dated note.
 */
import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { apiPost, apiPut, loadFixture, newRunId } from './support/fixture';
import { buildLongEpub } from './support/reader-restore-position';

test.use({ serviceWorkers: 'block' });

let baseUrl = '';
let bookId = '';
let sourceCfi = '';

async function waitForEpub(page: Page): Promise<void> {
  await page.frameLocator('#epub-viewer iframe').locator('p').first().waitFor({ timeout: 45_000 });
  await expect(page.locator('.loading-overlay')).toHaveClass(/is-hidden/, { timeout: 45_000 });
}

/** Bring the reader chrome in through its keyboard reveal, then click Back. */
async function closeReader(page: Page): Promise<void> {
  const top = page.getByTestId('reader-chrome-top');
  if ((await top.getAttribute('aria-hidden')) === 'true') {
    const reveal = page.getByTestId('reader-chrome-reveal');
    await reveal.focus();
    await page.keyboard.press('Enter');
  }
  await expect(top).not.toHaveAttribute('aria-hidden', 'true', { timeout: 10_000 });
  await page.locator('.reader-back').click();
}

async function revealChrome(page: Page): Promise<void> {
  const top = page.getByTestId('reader-chrome-top');
  if ((await top.getAttribute('aria-hidden')) === 'true') {
    const reveal = page.getByTestId('reader-chrome-reveal');
    await reveal.focus();
    await page.keyboard.press('Enter');
  }
  await expect(top).not.toHaveAttribute('aria-hidden', 'true', { timeout: 10_000 });
}

function readerOrigin(page: Page): Promise<unknown> {
  return page.evaluate(() => {
    const state = window.history.state as { nostosReaderReturnOrigin?: unknown } | null;
    return state?.nostosReaderReturnOrigin ?? null;
  });
}

test.beforeAll(async () => {
  const fixture = loadFixture();
  baseUrl = fixture.baseUrl;
  const { bytes, targetCfi } = await buildLongEpub();
  sourceCfi = targetCfi;

  const created = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'ebook',
    title: `Home return ${newRunId()}`,
    author: 'E2E',
  });
  bookId = created?.book?.id ?? created?.bookId ?? created?.id;
  if (!bookId) throw new Error(`No book id in create response: ${JSON.stringify(created)}`);

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/epub+zip' }), 'home-return.epub');
  const upload = await fetch(`${baseUrl}/api/books/${bookId}/file`, { method: 'POST', body: form });
  expect(upload.ok).toBe(true);
  await apiPut(baseUrl, `/api/books/${bookId}/progress`, {
    location: targetCfi,
    percentage: 93,
  });

  const note = await apiPost<{ id: string }>(baseUrl, `/api/books/${bookId}/notes`, {
    content: '',
    selectedText: 'The sanatorium kept its hours and its temperatures.',
    cfiRange: targetCfi,
    sourceAnchorKind: 'epub_cfi',
    sourceAnchorValue: targetCfi,
    anchorVerified: true,
    highlightColour: 'amber',
  });

  // Make this the earlier highlight the real /api/notes/resurfaced endpoint
  // picks. The create API stamps "now"; the test owns the throwaway DB.
  const db = new DatabaseSync(path.join(fixture.tempDir, 'nostos.db'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('UPDATE Notes SET CreatedAt = ? WHERE lower(Id) = lower(?)').run(
      '2025-10-12 10:00:00',
      note.id,
    );
  } finally {
    db.close();
  }

  const now = new Date();
  const before = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const resurfaced = await fetch(
    `${baseUrl}/api/notes/resurfaced?before=${encodeURIComponent(before)}&day=${day}`,
  );
  expect(resurfaced.status).toBe(200);
  expect((await resurfaced.json()).id).toBe(note.id);
});

test('Home Continue closes the reader back to /home', async ({ page }) => {
  await page.goto(`${baseUrl}/home`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.home-current')).toBeVisible();
  await page.locator('.home-current__continue').click();
  await expect(page).toHaveURL(new RegExp(`/read/${bookId}$`));
  await waitForEpub(page);

  await closeReader(page);
  await expect(page).toHaveURL(/\/home$/);
});

test('Home highlight closes back to /home after a page turn and keeps its origin', async ({ page }) => {
  await page.goto(`${baseUrl}/home`, { waitUntil: 'domcontentloaded' });
  const highlight = page.locator('.home-highlight__link');
  await expect(highlight).toBeVisible();
  await expect(highlight).toHaveAttribute('href', new RegExp(`/read/${bookId}\\?sourceCfi=`));
  await highlight.click();
  await expect(page).toHaveURL(new RegExp(`/read/${bookId}`));
  expect(new URL(page.url()).searchParams.get('sourceCfi')).toBe(sourceCfi);
  await waitForEpub(page);
  await expect.poll(() => readerOrigin(page)).toEqual({ version: 1, kind: 'home' });

  await revealChrome(page);
  const container = page.locator('#epub-page > .epub-container');
  const offset = () => container.evaluate((el) => el.scrollLeft);
  const before = await offset();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect.poll(offset, { timeout: 15_000 }).not.toBe(before);
  // Turning a page must not drop the explicit Home return origin.
  await expect.poll(() => readerOrigin(page)).toEqual({ version: 1, kind: 'home' });

  await closeReader(page);
  await expect(page).toHaveURL(/\/home$/);
});

test('Library book page opens the reader and closes back to the book page', async ({ page }) => {
  await page.goto(`${baseUrl}/library/${bookId}`, { waitUntil: 'domcontentloaded' });
  const read = page.getByRole('button', { name: 'Read book' });
  await expect(read).toBeVisible();
  await read.click();
  await expect(page).toHaveURL(new RegExp(`/read/${bookId}$`));
  await waitForEpub(page);
  await expect.poll(() => readerOrigin(page)).toBeNull();

  await closeReader(page);
  await expect(page).toHaveURL(new RegExp(`/library/${bookId}$`));
});
