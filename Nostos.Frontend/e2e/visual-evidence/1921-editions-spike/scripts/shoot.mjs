import { chromium } from '/home/dev/coding/projects/nostos-rebirth/Nostos.Frontend/node_modules/playwright/index.mjs';
const [base, out, specJson, mutateFile] = process.argv.slice(2);
const specs = JSON.parse(specJson);
const mutate = mutateFile ? (await import(mutateFile)).default : null;
const browser = await chromium.launch();
for (const s of specs) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.w < 600 ? 844 : 900 }, colorScheme: s.theme, deviceScaleFactor: 1, isMobile: s.w < 600, hasTouch: s.w < 600 });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.error('pageerror', e.message));
  await page.goto(base + s.path, { waitUntil: 'networkidle' });
  await page.waitForSelector('.book-title', { timeout: 20000 });
  await page.waitForTimeout(1200);
  if (mutate) { await page.evaluate(mutate, s); await page.waitForTimeout(500); }
  if (s.full) {
    const h = await page.evaluate(() => Math.max(...[...document.querySelectorAll('*')].map(e => e.scrollHeight)));
    await page.setViewportSize({ width: s.w, height: Math.min(h, 4000) });
    await page.waitForTimeout(600);
  }
  await page.screenshot({ path: `${out}/${s.name}.png` });
  await ctx.close();
}
await browser.close();
