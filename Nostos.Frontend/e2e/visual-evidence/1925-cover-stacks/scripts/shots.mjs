#!/usr/bin/env node
/**
 * Evidence screenshots for #1925 (cover stacks for books with several editions).
 *
 * Uses the same Playwright Chromium as the preview shots, but adds the states
 * `shots` cannot reach: a halo hover on the Republic's audiobook glyph, the list
 * view, and real phone emulation (`isMobile` + `hasTouch`, so `(hover: none)`
 * matches and the touch-visible glyphs are the ones photographed).
 *
 *   node e2e/visual-evidence/1925-cover-stacks/scripts/shots.mjs \
 *     --base <fixture baseUrl> --out <dir> --prefix before|after
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const BASE = option('base', '');
const OUT = path.resolve(option('out', 'Nostos.Frontend/e2e/visual-evidence/1925-cover-stacks'));
const PREFIX = option('prefix', 'after');
if (!BASE) throw new Error('shots.mjs needs --base <fixture baseUrl>');

mkdirSync(OUT, { recursive: true });

const preferences = (viewMode) =>
  JSON.stringify({
    viewMode,
    sort: 'title',
    pageSize: 20,
    sidebarExpanded: true,
    groupByWork: true,
    assistantEnabled: false,
    assistantVoiceEnabled: false,
    noteTextSize: 'md',
  });

// The app's height is the viewport (the shelf scrolls inside itself), so the
// grid shots use a tall enough viewport to show all seven seeded works with no
// clipped row: 1280 wide desktop, 390 wide phone.
const SCENARIOS = [
  { name: 'grid-desktop-light', view: 'grid', width: 1280, height: 1100, theme: 'light' },
  { name: 'grid-desktop-dark', view: 'grid', width: 1280, height: 1100, theme: 'dark' },
  { name: 'grid-hover-desktop-light', view: 'grid', width: 1280, height: 1100, theme: 'light', hover: true },
  { name: 'grid-hover-desktop-dark', view: 'grid', width: 1280, height: 1100, theme: 'dark', hover: true },
  { name: 'grid-phone-light', view: 'grid', width: 390, height: 1620, theme: 'light', mobile: true },
  { name: 'grid-phone-dark', view: 'grid', width: 390, height: 1620, theme: 'dark', mobile: true },
  { name: 'list-desktop-light', view: 'list', width: 1280, height: 900, theme: 'light' },
  { name: 'list-desktop-dark', view: 'list', width: 1280, height: 900, theme: 'dark' },
  { name: 'list-phone-light', view: 'list', width: 390, height: 844, theme: 'light', mobile: true },
  { name: 'list-phone-dark', view: 'list', width: 390, height: 844, theme: 'dark', mobile: true },
];

const browser = await chromium.launch();
let failed = false;
try {
  for (const spec of SCENARIOS) {
    const mobile = spec.mobile === true;
    const context = await browser.newContext({
      viewport: { width: spec.width, height: spec.height },
      deviceScaleFactor: 1,
      isMobile: mobile,
      hasTouch: mobile,
      serviceWorkers: 'block',
    });
    await context.addInitScript(
      ([prefs, theme]) => {
        localStorage.setItem('nostos.library.preferences', prefs);
        localStorage.setItem('nostos.theme', theme);
      },
      [preferences(spec.view), spec.theme],
    );
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));

    await page.goto(`${BASE}/library`, { waitUntil: 'networkidle' });
    await page.waitForSelector(spec.view === 'list' ? '.table-row' : '.book-card', { timeout: 30000 });
    await page.waitForTimeout(1400);
    await page.evaluate(() => document.fonts?.ready);

    if (spec.hover) {
      const republic = page.locator('.book-card').filter({
        has: page.locator('.meta-title', { hasText: 'The Republic' }),
      });
      const glyph = republic.locator('button.format-glyph[aria-label="Open the audiobook edition"]');
      if ((await glyph.count()) > 0) {
        // The glyph capsule is pointer-events:auto only while the card is
        // hovered (so an invisible badge never eats a click at rest), so enter
        // the card first like a pointer would.
        await republic.first().hover();
        await page.waitForTimeout(150);
        await glyph.first().hover();
      } else {
        // origin/main has no per-edition glyph buttons yet: hover the card to
        // reveal the badge, then park the pointer on the audiobook glyph so the
        // before shot shows the same spot the after shot hovers.
        await republic.first().hover();
        const icon = republic.locator('.format-badge.micro-glyphs nostos-icon').first();
        const box = await icon.boundingBox();
        if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      }
      await page.waitForTimeout(600);
    }

    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    const file = path.join(OUT, `${PREFIX}-${spec.name}.png`);
    // The Library fills the viewport (it scrolls inside itself); the viewports
    // above are tall enough for every seeded row, so a viewport shot avoids the
    // white body overflow that fullPage captures beneath the fixed dock.
    await page.screenshot({ path: file });
    await context.close();

    const problems = [...errors, ...(overflows ? ['page scrolls sideways'] : [])];
    if (problems.length) failed = true;
    console.log(`${problems.length ? '✘' : '✔'} ${path.basename(file)}${problems.map((p) => `\n    ${p}`).join('')}`);
  }
} finally {
  await browser.close();
}
if (failed) process.exitCode = 1;
