export default function (s) {
  const fields = Object.fromEntries([...document.querySelectorAll('app-form-field')].filter((f) => f.getClientRects().length > 0).map((f) => [f.getAttribute('label') || (f.querySelector('label')?.textContent || '').replace(/\s+/g, ' ').trim(), f]));
  const core = document.querySelector('.review-core');
  const coreHead = core.querySelector('.section-heading');
  core.querySelector('h3').textContent = 'The book';
  const p = coreHead.querySelector('p'); if (p) p.textContent = 'Saved once for all 3 editions. Switching edition never changes these.';
  const author = fields['Author'];
  const setVal = (f, v) => { const c = f.querySelector('input, textarea'); if (c) c.value = v; };
  // Book section: title, author, subtitle, description, genres, series, volume.
  let after = author;
  for (const k of ['Subtitle', 'Description', 'Genres', 'Series', 'Volume #', 'Personal review / notes']) { const f = fields[k]; if (!f) continue; after.after(f); after = f; }
  setVal(fields['Subtitle'], '');
  setVal(fields['Description'], "Plato's Socratic dialogue on justice, the just city and the just person, written around 375 BCE. Socrates and his companions build an ideal city, Kallipolis, ruled by philosopher-kings, and discuss education, the theory of forms, the immortality of the soul and the place of poetry in society.");
  setVal(fields['Genres'], 'Philosophy, Classics, Political Philosophy');
  // Edition section: built from the first metadata group.
  const groups = [...document.querySelectorAll('.metadata-group')];
  const ed = groups[0];
  ed.querySelector('h3').textContent = 'This edition · Paper, 2nd edition';
  const edHead = ed.querySelector('.section-heading');
  let ep = edHead.querySelector('p');
  if (!ep) { ep = document.createElement('p'); [...coreHead.querySelector('p').attributes].forEach((a) => ep.setAttribute(a.name, a.value)); edHead.querySelector('h3').after(ep); }
  ep.textContent = 'Only this copy. The ebook and the audiobook keep their own.';
  const body = fields['Editor'].parentElement;
  const order = ['Book type', 'Translator', 'Editor', 'Publisher', 'Place of pub.', 'Published date', 'Edition', 'Language', 'Page count', 'ISBN'];
  let last = null;
  for (const k of order) { const f = fields[k]; if (!f) continue; if (last) last.after(f); else body.prepend(f); last = f; }
  // "About this edition": a second, optional blurb.
  const about = fields['Description'].cloneNode(true);
  const lab = about.querySelector('label'); if (lab) lab.textContent = 'About this edition (optional)';
  setVal(about, '');
  const ta = about.querySelector('textarea'); if (ta) { ta.placeholder = 'What only this edition has: a translator\'s introduction, a narrator, extra essays'; ta.rows = 2; }
  last.after(about);
  const coll = document.querySelector('app-collection-picker')?.closest('.collection-field');
  if (coll) about.after(coll);
  // Drop the now-empty groups (Publication, Identifiers) and the disclosure chrome.
  const rv = fields['Personal review / notes']?.querySelector('label'); if (rv) rv.textContent = 'Your review';
  groups.slice(1).forEach((g) => { if (!g.querySelector('app-form-field')) g.remove(); });
  const det = document.querySelector('details.metadata-disclosure');
  const inner = det.querySelector('.metadata-groups'); det.replaceWith(inner);
}
