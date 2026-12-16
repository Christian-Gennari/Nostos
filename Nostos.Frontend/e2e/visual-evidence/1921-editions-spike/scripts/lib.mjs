import { chromium } from '/home/dev/coding/projects/nostos-rebirth/Nostos.Frontend/node_modules/playwright/index.mjs';
const [base, out, specJson, mutateFile] = process.argv.slice(2);
const specs = JSON.parse(specJson);
const mutate = mutateFile ? (await import(mutateFile)).default : null;
const browser = await chromium.launch();
for (const s of specs) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h || (s.w < 600 ? 844 : 900) }, colorScheme: s.theme, isMobile: s.w < 600, hasTouch: s.w < 600 });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.error('pageerror', e.message));
  await page.goto(base + s.path, { waitUntil: 'networkidle' }); await page.waitForTimeout(1500);
  if (s.dump) console.log(await page.evaluate((sel) => { const n = [...document.querySelectorAll(sel)].find(e => /Republic/.test(e.textContent)); return n ? n.outerHTML.replace(/ _ng[a-z]+-[a-z0-9-]+=""/g,'').replace(/<svg[\s\S]*?<\/svg>/g,'<svg/>').replace(/<!--[\s\S]*?-->/g,'').slice(0, 3000) : 'none'; }, s.dump));
  if (mutate) { await page.evaluate(mutate, s); await page.waitForTimeout(700); }
  if (s.hover) { await page.locator(s.hover).first().hover(); await page.waitForTimeout(500); }
  await page.screenshot({ path: `${out}/${s.name}.png`, clip: s.clip });
  await ctx.close();
}
await browser.close();
