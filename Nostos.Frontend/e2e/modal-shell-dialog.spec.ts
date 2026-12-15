/**
 * Native modal dialog contract for `app-modal-shell` (#1862 item 1).
 *
 * Real engine, production build: the shell must open as a modal `<dialog>` in
 * the top layer, carry none of the hand-built scaffolding (backdrop element,
 * dialog role/aria-modal, focus trap, body scroll lock), dismiss from the
 * backdrop without treating a drag from inside as an outside click, keep
 * overlays opened inside it above the top layer, and return focus to its
 * opener on close.
 */
import { expect, test } from '@playwright/test';

import { loadFixture } from './support/fixture';
import { waitForLayoutSettled } from './support/waits';

test.use({ serviceWorkers: 'block' });

async function openAddBook(page: import('@playwright/test').Page): Promise<void> {
  const { baseUrl } = loadFixture();
  await page.goto(`${baseUrl}/library`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add book' }).click();
  const dialog = page.locator('dialog.modal-card');
  await expect(dialog).toBeVisible();
  await waitForLayoutSettled(page, 'dialog.modal-card');
}

test.describe('app-modal-shell native <dialog>', () => {
  test('opens in the top layer with native semantics, no manual scaffolding, and closes from the backdrop', async ({
    page,
  }) => {
    await openAddBook(page);
    const dialog = page.locator('dialog.modal-card');

    const state = await dialog.evaluate((el: HTMLDialogElement) => ({
      tag: el.tagName,
      isModal: el.matches(':modal'),
      open: el.open,
      role: el.getAttribute('role'),
      ariaModal: el.getAttribute('aria-modal'),
      backdropElements: document.querySelectorAll('.modal-backdrop').length,
      scrollLocked: document.documentElement.classList.contains('nostos-scroll-locked'),
      overscroll: getComputedStyle(el).overscrollBehavior,
      backdropOverscroll: getComputedStyle(el, '::backdrop').overscrollBehavior,
      cdkTrapAnchors: document.querySelectorAll('.cdk-focus-trap-anchor').length,
    }));
    expect(state).toMatchObject({
      tag: 'DIALOG',
      isModal: true,
      open: true,
      role: null,
      ariaModal: null,
      backdropElements: 0,
      scrollLocked: false,
      overscroll: 'contain',
      backdropOverscroll: 'contain',
      cdkTrapAnchors: 0,
    });

    // A pointer press and release on the backdrop closes the dialog and the
    // browser returns focus to the control that opened it.
    await page.mouse.click(5, 5);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add book' })).toBeFocused();
  });

  test('does not close when a drag starts inside the dialog and releases on the backdrop', async ({ page }) => {
    await openAddBook(page);
    const dialog = page.locator('dialog.modal-card');
    await dialog.getByRole('button', { name: 'Add manually' }).click();
    const title = dialog.locator('input[name="title"]');
    await expect(title).toBeVisible();
    const box = (await title.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(5, 5, { steps: 5 });
    await page.mouse.up();

    await expect(dialog).toBeVisible();
  });

  test('keeps a dropdown inside the modal above the dialog and spends Escape on it first', async ({ page }) => {
    await openAddBook(page);
    const dialog = page.locator('dialog.modal-card');
    await dialog.getByRole('button', { name: 'Add manually' }).click();

    const format = dialog.getByRole('combobox', { name: 'Format' });
    await format.click();
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await waitForLayoutSettled(page, '.nostos-dropdown__panel');

    const hit = await listbox.evaluate((panel) => {
      const option = panel.querySelector('.nostos-dropdown__option')!;
      const rect = option.getBoundingClientRect();
      const at = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        panelOpen: panel.matches(':popover-open'),
        hitsOption: !!at && option.contains(at),
        hitsPanel: !!at?.closest('.nostos-dropdown__panel'),
      };
    });
    expect(hit).toEqual({ panelOpen: true, hitsOption: true, hitsPanel: true });

    await page.keyboard.press('Escape');
    await expect(listbox).toHaveCount(0);
    await expect(dialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add book' })).toBeFocused();
  });
});
