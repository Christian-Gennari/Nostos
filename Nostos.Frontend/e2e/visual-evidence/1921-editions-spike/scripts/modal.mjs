import { chromium } from '/home/dev/coding/projects/nostos-rebirth/Nostos.Frontend/node_modules/playwright/index.mjs';
const [base, out, specJson, mutateFile] = process.argv.slice(2);
const specs = JSON.parse(specJson);
const mutate = mutateFile ? (await import(mutateFile)).default : null;
const browser = await chromium.launch();
for (const s of specs) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h || 1100 }, colorScheme: s.theme, isMobile: s.w < 600, hasTouch: s.w < 600 });
  const page = await ctx.newPage();
  await page.goto(base + s.path, { waitUntil: 'networkidle' });
  await page.waitForSelector('.book-title'); await page.waitForTimeout(800);
  await page.locator('.edit-metadata-btn').click();
  await page.getByRole('menuitem').filter({ hasText: /Edit details|Edit book|Title, author/ }).first().click();
  await page.waitForSelector('#book-title'); await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelectorAll('details.metadata-disclosure').forEach(d => d.open = true));
  if (s.dump) console.log(await page.evaluate(() => [...document.querySelectorAll('app-form-field, app-collection-picker, .metadata-group h3, .review-core h3')].map(e => e.tagName + ' ' + (e.getAttribute('label') || e.textContent.trim().slice(0, 40))).join('\n')));
  if (mutate) { await page.evaluate(mutate, s); await page.waitForTimeout(400); }
  // Scroll body of the dialog to top and enlarge viewport to show the whole form.
  const h = await page.evaluate(() => Math.max(...[...document.querySelectorAll('dialog *')].map(e => e.scrollHeight)));
  if (!s.fixedH) await page.setViewportSize({ width: s.w, height: Math.min(h + 260, 3200) }); await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${s.name}.png` });
  await ctx.close();
}
await browser.close();
