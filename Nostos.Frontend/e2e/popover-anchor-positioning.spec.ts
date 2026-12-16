/**
 * Menus and popovers on native `popover` + CSS Anchor Positioning (#1862 item 2).
 *
 * Real engine, production build: each surface opens in the top layer as a
 * native popover anchored to its trigger, flips at viewport edges, light
 * dismisses or returns focus on Escape, works in the viewport-clamped fallback
 * when anchor positioning is unavailable, and stacks above a modal <dialog>
 * without Escape closing the dialog underneath.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { apiDelete } from './support/brain-fixture';
import { apiPost, loadFixture, newRunId } from './support/fixture';
import { openEpubReader, waitForLayoutSettled } from './support/waits';

const EPUB_BYTES = readFileSync(path.join(__dirname, 'assets', 'tiny.epub'));

test.use({ serviceWorkers: 'block' });

async function seedEpub(baseUrl: string): Promise<string> {
  const created = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'ebook',
    title: `Popover layers ${newRunId()}`,
    author: 'E2E',
  });
  const bookId = created?.book?.id ?? created?.bookId ?? created?.id;
  if (!bookId) throw new Error(`No book id in create response: ${JSON.stringify(created)}`);
  const form = new FormData();
  form.append('file', new Blob([EPUB_BYTES], { type: 'application/epub+zip' }), 'popovers.epub');
  const response = await fetch(`${baseUrl}/api/books/${bookId}/file`, { method: 'POST', body: form });
  if (!response.ok) throw new Error(`upload -> ${response.status}: ${await response.text()}`);
  return bookId as string;
}

async function selectEpubRange(page: Page, start: number, end: number): Promise<void> {
  await page.frameLocator('#epub-viewer iframe').locator('p').first().evaluate(
    (el, { start: from, end: to }) => {
      const doc = el.ownerDocument;
      const node = el.firstChild!;
      const range = doc.createRange();
      range.setStart(node, from);
      range.setEnd(node, Math.min(to, node.textContent?.length ?? to));
      doc.getSelection()!.removeAllRanges();
      doc.getSelection()!.addRange(range);
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    },
    { start, end },
  );
}

async function openCatalogue(page: Page): Promise<void> {
  const { baseUrl } = loadFixture();
  await page.goto(`${baseUrl}/ui-catalogue`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('ui-catalogue')).toBeVisible();
}

async function anchorInfo(page: Page, wrapper: string, trigger: string) {
  return page.evaluate(
    ({ wrapper: w, trigger: t }) => {
      const element = document.querySelector<HTMLElement>(w)!;
      const origin = document.querySelector<HTMLElement>(t)!;
      const er = element.getBoundingClientRect();
      const or = origin.getBoundingClientRect();
      return {
        open: element.matches(':popover-open'),
        popover: element.getAttribute('popover'),
        anchorName: origin.style.getPropertyValue('anchor-name'),
        positionAnchor: element.style.getPropertyValue('position-anchor'),
        positionArea: element.style.getPropertyValue('position-area'),
        positionTry: element.style.getPropertyValue('position-try-fallbacks'),
        inlineLeft: element.style.left,
        inlineTop: element.style.top,
        element: { top: er.top, bottom: er.bottom, left: er.left, right: er.right, width: er.width, height: er.height },
        origin: { top: or.top, bottom: or.bottom, left: or.left, right: or.right, width: or.width, height: or.height },
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };
    },
    { wrapper, trigger },
  );
}

test.describe('menus and popovers: native popover + anchor positioning', () => {
  test('a menu opens anchored in the top layer, flips, toggles, light-dismisses and returns focus on Escape', async ({
    page,
  }) => {
    await openCatalogue(page);
    const trigger = page.getByRole('button', { name: 'More actions' });
    await trigger.click();

    const wrapper = '.nostos-menu-popover';
    await expect(page.locator(wrapper)).toBeVisible();
    await waitForLayoutSettled(page, wrapper);

    const info = await anchorInfo(page, wrapper, 'button[aria-label="More actions"]');
    expect(info.open).toBe(true);
    expect(info.popover).toBe('auto');
    expect(info.anchorName).toMatch(/^--nostos-anchor-/);
    expect(info.positionAnchor).toBe(info.anchorName);
    expect(info.positionArea).toBe('block-end span-inline-start');
    expect(info.positionTry).toBe('flip-block, flip-inline, flip-block flip-inline');
    // Below the trigger; the authored trailing alignment would overflow the
    // left edge here, so flip-inline puts it at the trigger's start edge (4px gap).
    expect(info.element.top).toBeCloseTo(info.origin.bottom + 4, 0);
    expect(info.element.left).toBeCloseTo(info.origin.left, 0);
    expect(info.element.left).toBeGreaterThanOrEqual(8);
    expect(info.element.right).toBeLessThanOrEqual(info.viewport.width - 8);
    expect(await page.locator('.cdk-overlay-container').count()).toBe(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // Keyboard: focus entered the menu; arrows skip the disabled item; Tab closes.
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator(wrapper)).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // Escape closes and returns focus.
    await trigger.click();
    await expect(page.locator(wrapper)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(wrapper)).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Pointer light dismiss closes the popover.
    await trigger.click();
    await expect(page.locator(wrapper)).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(page.locator(wrapper)).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // Clicking the trigger a second time toggles it closed.
    await trigger.click();
    await expect(page.locator(wrapper)).toBeVisible();
    await trigger.click();
    await expect(page.locator(wrapper)).toHaveCount(0);

    // A menu with room on both sides keeps its trailing edge on the trigger's.
    const choicesTrigger = page.getByRole('button', { name: 'Recent' });
    await choicesTrigger.scrollIntoViewIfNeeded();
    await choicesTrigger.click();
    await expect(page.locator(wrapper)).toBeVisible();
    await waitForLayoutSettled(page, wrapper);
    const choices = await anchorInfo(
      page,
      wrapper,
      '[data-testid="catalogue-choice-trigger"]',
    );
    expect(choices.element.top).toBeCloseTo(choices.origin.bottom + 4, 0);
    expect(choices.element.right).toBeCloseTo(choices.origin.right, 0);
    await page.keyboard.press('Escape');
    await expect(page.locator(wrapper)).toHaveCount(0);
  });

  test('the settings popover and topic picker anchor below their triggers and dismiss natively', async ({
    page,
  }) => {
    await openCatalogue(page);

    // Settings popover: anchored under the button, right aligned, 6px gap.
    const settingsTrigger = page.getByTestId('catalogue-settings-trigger');
    await settingsTrigger.click();
    const settingsWrapper = '.nostos-settings-popover-pane';
    await expect(page.getByTestId('catalogue-settings-popover')).toBeVisible();
    await waitForLayoutSettled(page, settingsWrapper);
    const settings = await anchorInfo(page, settingsWrapper, '[data-testid="catalogue-settings-trigger"]');
    expect(settings.popover).toBe('auto');
    expect(settings.anchorName).toMatch(/^--nostos-anchor-/);
    expect(settings.positionArea).toBe('block-end span-inline-start');
    expect(settings.element.top).toBeCloseTo(settings.origin.bottom + 6, 0);
    // Trailing alignment would overflow the left edge here: flip-inline puts
    // it at the trigger's start edge instead, still inside the viewport.
    expect(settings.element.left).toBeCloseTo(settings.origin.left, 0);
    expect(settings.element.left).toBeGreaterThanOrEqual(8);
    await expect(page.getByTestId('catalogue-settings-popover')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('catalogue-settings-popover')).toHaveCount(0);
    await expect(settingsTrigger).toBeFocused();

    // Outside press light dismisses it.
    await settingsTrigger.click();
    await expect(page.getByTestId('catalogue-settings-popover')).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(page.getByTestId('catalogue-settings-popover')).toHaveCount(0);

    // Topic picker: anchored below its add button, left aligned, 6px gap.
    const addTopic = page.getByTestId('catalogue-topic-picker-trigger');
    await addTopic.scrollIntoViewIfNeeded();
    await addTopic.click();
    const pickerWrapper = '.nostos-topic-picker-pane';
    await expect(page.locator(pickerWrapper)).toBeVisible();
    await waitForLayoutSettled(page, pickerWrapper);
    const picker = await anchorInfo(
      page,
      pickerWrapper,
      '[data-testid="catalogue-topic-picker-trigger"]',
    );
    expect(picker.popover).toBe('auto');
    expect(picker.anchorName).toMatch(/^--nostos-anchor-/);
    expect(picker.positionArea).toBe('block-end span-inline-end');
    expect(picker.element.top).toBeCloseTo(picker.origin.bottom + 6, 0);
    expect(picker.element.left).toBeCloseTo(picker.origin.left, 0);
    await expect(page.locator(`${pickerWrapper} input[role="combobox"]`)).toBeFocused();
    await page.keyboard.type('Mem');
    await page.keyboard.press('Enter');
    await expect(page.locator(pickerWrapper)).toHaveCount(0);

    // Reopen and light-dismiss with a press outside; focus returns to the trigger.
    const pickerTrigger = page.getByTestId('catalogue-topic-picker-trigger');
    await pickerTrigger.click();
    await expect(page.locator(pickerWrapper)).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(page.locator(pickerWrapper)).toHaveCount(0);
    await expect(pickerTrigger).toBeFocused();
  });

  test('a menu near the bottom edge flips above its trigger and stays inside the viewport', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    // Seed two books and enough collections that the menu is taller than the
    // space below its trigger, forcing the native flip above the selection bar.
    const bookIds: string[] = [];
    const collectionIds: string[] = [];
    try {
      for (const title of ['Anchor Flip One', 'Anchor Flip Two']) {
        const res = await page.request.post(`${baseUrl}/api/books`, {
          data: { type: 'physical', title, author: 'E2E' },
        });
        expect(res.ok()).toBe(true);
        bookIds.push(((await res.json()) as { id: string }).id);
      }
      for (let i = 0; i < 8; i += 1) {
        const res = await page.request.post(`${baseUrl}/api/collections`, {
          data: { name: `Anchor collection ${i}` },
        });
        expect(res.ok()).toBe(true);
        collectionIds.push(((await res.json()) as { id: string }).id);
      }
      await page.goto(`${baseUrl}/library?q=Anchor%20Flip`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Select books' }).click();
      const checks = page.locator('input[type="checkbox"].select-check');
      await expect(checks).toHaveCount(2);
      await checks.nth(0).check();
      await checks.nth(1).check();
      const trigger = page.locator('app-library-selection-bar').getByRole('button', { name: /Add to collection/ });
      await trigger.click();
      const wrapper = page.locator('.nostos-menu-popover');
      await expect(wrapper).toBeVisible();
      await waitForLayoutSettled(page, '.nostos-menu-popover');

      const place = await page.evaluate(() => {
        const menu = document.querySelector<HTMLElement>('.nostos-menu-popover')!;
        const origin = document.querySelector<HTMLElement>('app-library-selection-bar button[aria-haspopup="menu"]')!;
        const m = menu.getBoundingClientRect();
        const o = origin.getBoundingClientRect();
        return {
          menu: { top: m.top, bottom: m.bottom, left: m.left, right: m.right },
          origin: { top: o.top, bottom: o.bottom },
          viewport: { width: window.innerWidth, height: window.innerHeight },
        };
      });
      // The selection bar sits at the bottom of the viewport; the menu must flip above it.
      expect(place.menu.bottom).toBeLessThanOrEqual(place.origin.top + 1);
      expect(place.menu.top).toBeGreaterThanOrEqual(8);
      expect(place.menu.left).toBeGreaterThanOrEqual(8);
      expect(place.menu.right).toBeLessThanOrEqual(place.viewport.width - 8);
    } finally {
      for (const id of collectionIds) await apiDelete(baseUrl, `/api/collections/${id}`);
      for (const id of bookIds) await apiDelete(baseUrl, `/api/books/${id}`);
    }
  });

  test('falls back to clamped viewport coordinates when anchor positioning is unavailable', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const original = CSS.supports.bind(CSS);
      CSS.supports = ((property: string, value: string) => {
        if (property === 'anchor-name' || property === 'position-area' || property === 'position-try-fallbacks') {
          return false;
        }
        return original(property, value);
      }) as typeof CSS.supports;
    });
    await openCatalogue(page);
    const trigger = page.getByRole('button', { name: 'More actions' });
    await trigger.click();
    const wrapper = '.nostos-menu-popover';
    await expect(page.locator(wrapper)).toBeVisible();
    await waitForLayoutSettled(page, wrapper);

    const info = await anchorInfo(page, wrapper, 'button[aria-label="More actions"]');
    expect(info.open).toBe(true);
    expect(info.anchorName).toBe('');
    expect(info.positionAnchor).toBe('');
    expect(info.positionArea).toBe('');
    expect(info.inlineLeft).toMatch(/px$/);
    expect(info.inlineTop).toMatch(/px$/);
    expect(info.element.top).toBeCloseTo(info.origin.bottom + 4, 0);
    // Same inline flip as the native path when the trailing alignment overflows left.
    expect(info.element.left).toBeCloseTo(info.origin.left, 0);
    expect(info.element.left).toBeGreaterThanOrEqual(8);
    expect(info.element.top).toBeGreaterThanOrEqual(8);

    // Trigger click still toggles closed while the fallback positions the panel.
    await trigger.click();
    await expect(page.locator(wrapper)).toHaveCount(0);
  });

  test('at phone width menus and settings open as native bottom sheets, and the topic picker as a sheet dialog', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openCatalogue(page);

    const menuTrigger = page.getByRole('button', { name: 'More actions' });
    await menuTrigger.scrollIntoViewIfNeeded();
    await menuTrigger.click();
    const menuWrap = page.locator('.nostos-menu-popover');
    await expect(menuWrap).toBeVisible();
    await expect(menuWrap).toHaveClass(/nostos-sheet-pane/);
    const menuBox = await menuWrap.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, bottom: r.bottom, open: el.matches(':popover-open'), popover: el.getAttribute('popover') };
    });
    expect(menuBox).toMatchObject({ open: true, popover: 'auto' });
    expect(menuBox.left).toBeCloseTo(0, 0);
    expect(menuBox.right).toBeCloseTo(390, 0);
    expect(menuBox.bottom).toBeCloseTo(844, 0);
    await page.keyboard.press('Escape');
    await expect(menuWrap).toHaveCount(0);

    const settingsTrigger = page.getByTestId('catalogue-settings-trigger');
    await settingsTrigger.scrollIntoViewIfNeeded();
    await settingsTrigger.click();
    const settingsWrap = page.locator('.nostos-settings-popover-pane');
    await expect(settingsWrap).toBeVisible();
    await expect(settingsWrap).toHaveClass(/nostos-sheet-pane/);
    const settingsBox = await settingsWrap.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, bottom: r.bottom };
    });
    expect(settingsBox.left).toBeCloseTo(0, 0);
    expect(settingsBox.right).toBeCloseTo(390, 0);
    expect(settingsBox.bottom).toBeCloseTo(844, 0);
    await page.keyboard.press('Escape');
    await expect(settingsWrap).toHaveCount(0);

    const topicTrigger = page.locator('button', { hasText: 'Add a topic' }).last();
    await topicTrigger.scrollIntoViewIfNeeded();
    await topicTrigger.click();
    const sheet = page.locator('app-topic-picker-popover app-modal-shell dialog.modal-card');
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveClass(/is-sheet/);
    await expect(page.getByRole('listbox', { name: 'Add a topic' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox', { name: 'Add a topic' })).toHaveCount(0);
  });

  test('a topic picker opened inside a Save passage dialog renders above it, and Escape closes only the picker', async ({
    page,
  }) => {
    const { baseUrl } = loadFixture();
    const bookId = await seedEpub(baseUrl);
    try {
      await openEpubReader(page, `${baseUrl}/read/${bookId}`);
      await page.frameLocator('#epub-viewer iframe').locator('p').first().waitFor({ timeout: 45_000 });

      // Select the first end of a passage and mark it.
      await selectEpubRange(page, 0, 12);
      const menu = page.getByTestId('selection-menu');
      await expect(menu).toBeVisible();
      await page.getByTestId('selection-mark-passage').click();
      await expect(menu).toHaveCount(0);

      // Select another place and complete the passage: the Save passage sheet opens.
      await selectEpubRange(page, 14, 30);
      await expect(menu).toBeVisible();
      await page.getByTestId('selection-mark-passage').click();
      const dialog = page.locator('app-reader-passage-sheet dialog.modal-card');
      await expect(dialog).toBeVisible();
      const addTopic = dialog.getByTestId('topic-row-add');
      await expect(addTopic).toBeVisible();

      await addTopic.click();
      const picker = page.locator('.nostos-topic-picker-pane');
      await expect(picker).toBeVisible();
      await waitForLayoutSettled(page, '.nostos-topic-picker-pane');

      const hit = await picker.evaluate((el) => {
        const panel = el.querySelector('.picker') ?? el;
        const rect = panel.getBoundingClientRect();
        const at = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return {
          open: el.matches(':popover-open'),
          inPicker: !!at && el.contains(at),
          dialogStillOpen: !!document.querySelector('app-reader-passage-sheet dialog.modal-card[open]'),
          positionAnchor: el.style.getPropertyValue('position-anchor'),
        };
      });
      expect(hit.open).toBe(true);
      expect(hit.inPicker).toBe(true);
      expect(hit.dialogStillOpen).toBe(true);
      await expect(picker.locator('input[role="combobox"]')).toBeFocused();

      // Escape closes only the picker; the dialog stays open for the next Escape.
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    } finally {
      await apiDelete(baseUrl, `/api/books/${bookId}`);
    }
  });
});
