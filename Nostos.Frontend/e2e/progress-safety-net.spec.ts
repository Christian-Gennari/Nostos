/**
 * Acceptance Case 22 — progress jump safety net.
 *
 * A started book at 56% receives a progress save at 12% (as an older client
 * would send). The Book page shows the inline safety-net banner "You were at
 * 56%." with Restore and Dismiss. Restore puts the saved place back at 56% and
 * the banner stays gone after reload; Dismiss hides it permanently without
 * moving progress. Four 1:1 viewport screenshots (desktop/phone, light/dark)
 * are written to e2e/visual-evidence/progress-safety-net/.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expect, test, type Browser, type Page } from '@playwright/test';

import { apiGet, apiPost, apiPut, loadFixture, newRunId } from './support/fixture';

test.use({ serviceWorkers: 'block' });

const evidence = path.join(__dirname, 'visual-evidence', 'progress-safety-net');
const run = newRunId();

interface SeededBook {
  id: string;
  title: string;
}

async function seedJumpedBook(baseUrl: string, label: string): Promise<SeededBook> {
  const title = `Progress safety ${label} ${run}`;
  const created = await apiPost<any>(baseUrl, '/api/books', {
    type: 'ebook',
    title,
    author: 'Acceptance E2E',
  });
  const id = created?.book?.id ?? created?.bookId ?? created?.id;
  if (!id) throw new Error(`No book id in create response: ${JSON.stringify(created)}`);

  await apiPut(baseUrl, `/api/books/${id}/progress`, { location: 'epubcfi(/6/4)', percentage: 56 });
  // The older client's save: a 44-point jump down from 56%.
  await apiPut(baseUrl, `/api/books/${id}/progress`, { location: 'epubcfi(/6/2)', percentage: 12 });
  return { id, title };
}

async function openBookPage(
  browser: Browser,
  baseUrl: string,
  book: SeededBook,
  viewport: { width: number; height: number },
  dark: boolean,
): Promise<Page> {
  const context = await browser.newContext({
    viewport,
    colorScheme: dark ? 'dark' : 'light',
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.addInitScript((theme) => {
    localStorage.setItem('nostos.theme', theme);
  }, dark ? 'dark' : 'light');
  await page.goto(`${baseUrl}/library/${book.id}`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.book-title')).toHaveText(book.title);
  await expect(page.getByTestId('pre-jump-banner')).toBeVisible();
  return page;
}

test('Acceptance Case 22: banner restores 56%, dismisses permanently, and captures evidence', async ({
  browser,
}) => {
  const { baseUrl } = loadFixture();
  fs.mkdirSync(evidence, { recursive: true });

  const book = await seedJumpedBook(baseUrl, 'restore');
  const shots: Array<[string, { width: number; height: number }, boolean]> = [
    ['desktop-light', { width: 1280, height: 800 }, false],
    ['desktop-dark', { width: 1280, height: 800 }, true],
    ['phone-light', { width: 390, height: 844 }, false],
    ['phone-dark', { width: 390, height: 844 }, true],
  ];

  for (const [name, viewport, dark] of shots) {
    const page = await openBookPage(browser, baseUrl, book, viewport, dark);
    const banner = page.getByTestId('pre-jump-banner');
    await expect(banner).toContainText('You were at 56%.');
    await expect(page.getByTestId('pre-jump-restore')).toHaveText('Restore');
    await expect(page.getByTestId('pre-jump-dismiss')).toHaveText('Dismiss');

    const layout = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="pre-jump-banner"]') as HTMLElement;
      const rect = el.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        left: rect.left,
        right: rect.right,
      };
    });
    expect(layout.scrollWidth).toBe(layout.innerWidth);
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(layout.innerWidth);

    await banner.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(evidence, `${name}.png`) });
    await page.context().close();
  }

  // Restore: progress returns to 56%, the banner disappears, and reload keeps both.
  const restorePage = await openBookPage(
    browser,
    baseUrl,
    book,
    { width: 1280, height: 800 },
    false,
  );
  const restoreResponse = restorePage.waitForResponse(
    (response) =>
      response.url().includes(`/api/books/${book.id}/progress/restore-pre-jump`) &&
      response.request().method() === 'POST',
  );
  await restorePage.getByTestId('pre-jump-restore').click();
  expect((await restoreResponse).status()).toBe(200);
  await expect(restorePage.getByTestId('pre-jump-banner')).toHaveCount(0);
  await expect(
    restorePage.locator('.status-dropdown .nostos-dropdown__detail'),
  ).toHaveText('· 56%');

  const afterRestore = await apiGet<any>(baseUrl, `/api/books/${book.id}`);
  expect(afterRestore.progressPercent).toBe(56);
  expect(afterRestore.lastLocation).toBe('epubcfi(/6/4)');
  expect(afterRestore.preJumpPercent).toBeNull();
  expect(afterRestore.preJumpLocation).toBeNull();
  expect(afterRestore.preJumpRecordedAt).toBeNull();

  await restorePage.reload({ waitUntil: 'domcontentloaded' });
  await expect(restorePage.locator('.book-title')).toHaveText(book.title);
  await expect(restorePage.getByTestId('pre-jump-banner')).toHaveCount(0);
  await expect(
    restorePage.locator('.status-dropdown .nostos-dropdown__detail'),
  ).toHaveText('· 56%');
  await restorePage.context().close();

  // Dismiss: clears the banner permanently while progress stays at 12%.
  const dismissBook = await seedJumpedBook(baseUrl, 'dismiss');
  const dismissPage = await openBookPage(
    browser,
    baseUrl,
    dismissBook,
    { width: 1280, height: 800 },
    false,
  );
  await expect(dismissPage.getByTestId('pre-jump-banner')).toContainText('You were at 56%.');
  const dismissResponse = dismissPage.waitForResponse(
    (response) =>
      response.url().includes(`/api/books/${dismissBook.id}/progress/dismiss-pre-jump`) &&
      response.request().method() === 'POST',
  );
  await dismissPage.getByTestId('pre-jump-dismiss').click();
  expect((await dismissResponse).status()).toBe(200);
  await expect(dismissPage.getByTestId('pre-jump-banner')).toHaveCount(0);

  const afterDismiss = await apiGet<any>(baseUrl, `/api/books/${dismissBook.id}`);
  expect(afterDismiss.progressPercent).toBe(12);
  expect(afterDismiss.preJumpPercent).toBeNull();
  expect(afterDismiss.preJumpLocation).toBeNull();
  expect(afterDismiss.preJumpRecordedAt).toBeNull();

  await dismissPage.reload({ waitUntil: 'domcontentloaded' });
  await expect(dismissPage.locator('.book-title')).toHaveText(dismissBook.title);
  await expect(dismissPage.getByTestId('pre-jump-banner')).toHaveCount(0);
  await expect(
    dismissPage.locator('.status-dropdown .nostos-dropdown__detail'),
  ).toHaveText('· 12%');
  await dismissPage.context().close();
});
