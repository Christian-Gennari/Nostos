/**
 * Contents entries in an EPUB whose nav document is not beside the OPF (#2005),
 * through the real epub.js. Nav hrefs are relative to the nav document, epub.js
 * looks sections up by OPF-relative href, and an unmatched href leaves the
 * reader where it was. Unit tests own the resolution rules.
 */
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';

import { apiPost, loadFixture } from './support/fixture';

const xhtml = (title: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">` +
  `<head><title>${title}</title></head><body>${body}</body></html>`;

/** OPF at the archive root, nav and chapters in book/xhtml, and a root intro.xhtml that shares a chapter's name. */
async function nestedNavEpub(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
      `<rootfiles><rootfile full-path="package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  const files: [id: string, href: string, title: string][] = [
    ['front', 'intro.xhtml', 'Front matter'],
    ['intro', 'book/xhtml/intro.xhtml', 'Introduction'],
    ['ch1', 'book/xhtml/ch01.xhtml', 'Chapter One'],
  ];
  for (const [, href, title] of files) {
    zip.file(href, xhtml(title, `<h1>${title}</h1><p>Text of ${title}.</p><h2 id="part">Part</h2><p>More.</p>`));
  }
  zip.file(
    'book/xhtml/nav.xhtml',
    xhtml(
      'Contents',
      `<nav epub:type="toc"><ol><li><a href="../../intro.xhtml">Front matter</a></li>` +
        `<li><a href="intro.xhtml">Introduction</a></li>` +
        `<li><a href="ch01.xhtml#part">Chapter One</a></li></ol></nav>`,
    ),
  );
  zip.file(
    'package.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="3.0">` +
      `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Nested nav</dc:title>` +
      `<dc:identifier id="uid">nested-nav</dc:identifier><dc:language>en</dc:language></metadata><manifest>` +
      `<item id="nav" href="book/xhtml/nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>` +
      files.map(([id, href]) => `<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`).join('') +
      `</manifest><spine>${files.map(([id]) => `<itemref idref="${id}"/>`).join('')}</spine></package>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

test.use({ serviceWorkers: 'block' });

test('Contents entries open their chapter when the nav is in another folder than the OPF', async ({ page }) => {
  const { baseUrl } = loadFixture();
  const created = await apiPost<any>(baseUrl, '/api/books/', {
    type: 'ebook',
    title: `Nested nav ${Date.now()}`,
    author: 'E2E',
  });
  const bookId = created?.book?.id ?? created?.bookId ?? created?.id;
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(await nestedNavEpub())], { type: 'application/epub+zip' }),
    'nested-nav.epub',
  );
  const upload = await fetch(`${baseUrl}/api/books/${bookId}/file`, { method: 'POST', body: form });
  expect(upload.ok).toBe(true);

  await page.goto(`${baseUrl}/read/${bookId}`, { waitUntil: 'domcontentloaded' });
  const heading = page.frameLocator('#epub-viewer iframe').locator('h1');
  await expect(heading).toHaveText('Front matter', { timeout: 45_000 });

  const bar = page.getByTestId('reader-chrome-bottom');
  for (const title of ['Chapter One', 'Introduction', 'Front matter']) {
    await expect(async () => {
      if ((await bar.getAttribute('aria-hidden')) === 'true') {
        const view = page.viewportSize()!;
        await page.mouse.click(view.width / 2, view.height / 2);
      }
      await expect(bar).not.toHaveAttribute('aria-hidden', 'true', { timeout: 1_500 });
    }).toPass({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Contents', exact: true }).first().click();
    await page.locator('.toc-panel .toc-item', { hasText: title }).click();
    await expect(heading).toHaveText(title, { timeout: 10_000 });
    // The same target names the chapter in the progress label.
    await expect(page.locator('.progress-display')).toContainText(title, { timeout: 10_000 });
  }
});
