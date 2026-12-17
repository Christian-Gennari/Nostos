// Screenshots for issue #1924 (Edit book + review in place).
// Usage: node shoot1924.mjs <baseUrl> <outDir> <idsJson> <before|after> [subset]
import { readFileSync } from 'node:fs';
import { chromium } from '/home/dev/coding/projects/nostos-rebirth/Nostos.Frontend/node_modules/playwright/index.mjs';

const [base, out, idsFile, mode] = process.argv.slice(2);
const ids = JSON.parse(readFileSync(idsFile, 'utf8'));

const screens = [
  { key: 'desktop', width: 1280, height: 1000, mobile: false },
  { key: 'phone', width: 390, height: 844, mobile: true },
];
const themes = ['light', 'dark'];
const browser = await chromium.launch();

async function openContext(screen, theme) {
  const context = await browser.newContext({
    viewport: { width: screen.width, height: screen.height },
    deviceScaleFactor: 1,
    colorScheme: theme,
    isMobile: screen.mobile,
    hasTouch: screen.mobile,
    serviceWorkers: 'block',
  });
  await context.addInitScript((value) => {
    localStorage.setItem('nostos.theme', value);
  }, theme);
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error('pageerror:', error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') console.error('console.error:', message.text());
  });
  return { context, page };
}

async function openBook(page, bookId) {
  await page.goto(`${base}/library/${bookId}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.book-title', { timeout: 30000 });
  await page.waitForTimeout(900);
}

async function openEditDialog(page) {
  await page.locator('.edit-metadata-btn').click();
  await page
    .getByRole('menuitem')
    .filter({ hasText: /Book details/ })
    .first()
    .click();
  await page.waitForSelector('#book-title', { timeout: 15000 });
  await page.waitForTimeout(500);
}

async function shot(page, name, fullPage = false) {
  await page.screenshot({ path: `${out}/${name}.png`, fullPage });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  console.log(`${overflow ? '✘ sideways scroll' : '✔'} ${name}.png${fullPage ? ' (full page)' : ''}`);
  if (overflow) process.exitCode = 1;
}

for (const screen of screens) {
  for (const theme of themes) {
    const { context, page } = await openContext(screen, theme);
    const suffix = `${screen.key}-${theme}`;
    if (mode === 'before') {
      await openBook(page, ids.paper);
      await openEditDialog(page);
      await shot(page, `before-edit-paper-${suffix}`);
    } else {
      // The book tab (default).
      await openBook(page, ids.paper);
      await openEditDialog(page);
      await page.waitForSelector('#edit-panel-book');
      await shot(page, `after-edit-book-${suffix}`);

      // This edition tab.
      await page.locator('#edit-tab-edition').click();
      await page.waitForSelector('#edit-panel-edition');
      await page.waitForTimeout(300);
      await shot(page, `after-edit-edition-${suffix}`);

      // A chip expanded into its input (The book tab, Subtitle).
      await page.locator('#edit-tab-book').click();
      await page.waitForSelector('#edit-panel-book');
      await page.locator('.add-detail-chip').filter({ hasText: 'Subtitle' }).first().click();
      await page.waitForSelector('#book-subtitle');
      await page.waitForTimeout(300);
      await shot(page, `after-edit-chip-${suffix}`);

      // The single-edition dialog (Meditations): one list, no tabs.
      await openBook(page, ids.single);
      await openEditDialog(page);
      await page.waitForSelector('#book-title');
      const tabs = await page.locator('[role="tablist"]').count();
      if (tabs !== 0) {
        console.error('✘ single-edition dialog rendered tabs');
        process.exitCode = 1;
      }
      await shot(page, `after-edit-single-${suffix}`);

      // Book page with "Write a review" under the stars.
      await openBook(page, ids.paper);
      await page.waitForSelector('.write-review-link', { timeout: 15000 });
      await page.waitForTimeout(400);
      await shot(page, `after-book-write-review-${suffix}`, true);

      // The inline review editor opened from it, with a draft typed in.
      await page.locator('.write-review-link').click();
      await page.waitForSelector('#personal-review-input');
      await page.locator('#personal-review-input').fill(
        'A clear translation, and the notes make the argument easy to follow.',
      );
      await page.waitForTimeout(300);
      await shot(page, `after-book-review-editor-${suffix}`, true);
    }
    await context.close();
  }
}

await browser.close();
