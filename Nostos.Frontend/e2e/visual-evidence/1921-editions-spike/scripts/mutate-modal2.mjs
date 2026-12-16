export default function (s) {
  const fields = Object.fromEntries([...document.querySelectorAll('app-form-field')].filter((f) => f.getClientRects().length > 0)
    .map((f) => [f.getAttribute('label') || (f.querySelector('label')?.textContent || '').replace(/\s+/g, ' ').trim(), f]));
  const setVal = (f, v) => { const c = f?.querySelector('input, textarea'); if (c) c.value = v; };
  const core = document.querySelector('.review-core');
  const body = core.parentElement;
  const ng = [...core.attributes].filter((a) => a.name.startsWith('_ngcontent'));
  const el = (tag, css, text) => { const e = document.createElement(tag); ng.forEach((a) => e.setAttribute(a.name, '')); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
  const accent = 'var(--color-accent, #7fc8b4)';
  const muted = 'opacity:.65;';
  // Header subtitle.
  const sub = [...document.querySelectorAll('dialog p, dialog .subtitle, dialog header p')].find((p) => /Change the details/.test(p.textContent));
  if (sub) sub.textContent = 'The Republic · 3 editions';
  const wrap = el('div', 'display:flex;flex-direction:column;gap:20px;');
  // Segmented control.
  const seg = el('div', 'display:flex;padding:3px;border-radius:10px;background:var(--surface-sunken, rgba(127,127,127,.12));gap:3px;');
  [['book', 'The book', 'all 3 editions'], ['edition', 'This edition', 'Paper · 2nd edition']].forEach(([k, l, h]) => {
    const on = s.tab === k;
    const b = el('button', `all:unset;flex:1;cursor:pointer;padding:8px 12px;border-radius:8px;display:flex;flex-direction:column;align-items:center;gap:1px;${on ? 'background:var(--bg-elevated, var(--surface-raised, rgba(255,255,255,.08)));box-shadow:0 1px 3px rgba(0,0,0,.2);' : ''}`);
    b.append(el('span', `font-size:14px;font-weight:${on ? 600 : 500};${on ? '' : muted}`, l), el('span', `font-size:11.5px;${muted}`, h));
    seg.append(b);
  });
  wrap.append(seg);
  const grid = el('div', `display:grid;grid-template-columns:${s.w < 600 ? '1fr' : '1fr 1fr'};gap:14px 16px;`);
  const full = (f) => { f.style.gridColumn = '1 / -1'; return f; };
  const chips = (list, note) => {
    const box = el('div', 'display:flex;flex-direction:column;gap:8px;');
    box.append(el('span', `font-size:12px;${muted}`, note));
    const row = el('div', 'display:flex;flex-wrap:wrap;gap:8px;');
    list.forEach((c) => row.append(el('button', `all:unset;cursor:pointer;font-size:13px;padding:5px 11px;border-radius:999px;border:1px dashed var(--border-color, rgba(127,127,127,.45));`, '+ ' + c)));
    box.append(row); return box;
  };
  if (s.tab === 'book') {
    setVal(fields['Description'], "Plato's Socratic dialogue on justice, the just city and the just person, written around 375 BCE. Socrates and his companions build an ideal city, Kallipolis, ruled by philosopher-kings, and discuss education, the theory of forms, the immortality of the soul and the place of poetry in society.");
    setVal(fields['Genres'], 'Philosophy, Classics, Political Philosophy');
    grid.append(full(fields['Title']), full(fields['Author']), full(fields['Description']), full(fields['Genres']));
    wrap.append(grid, chips(['Subtitle', 'Series', 'First published'], 'Add a detail'));
  } else {
    const head = el('div', 'display:flex;gap:14px;align-items:center;');
    const img = el('img', 'width:52px;height:78px;object-fit:cover;border-radius:4px;box-shadow:0 2px 8px rgba(0,0,0,.3);'); img.src = `/api/books/${s.ids.paper}/cover/thumbnail?width=160`;
    const t = el('div', 'display:flex;flex-direction:column;gap:4px;');
    t.append(el('strong', 'font-size:14px;', 'Paper book · Penguin Classics'), el('button', `all:unset;cursor:pointer;font-size:13px;color:${accent};`, 'Change cover'));
    const look = el('button', `all:unset;cursor:pointer;margin-left:auto;font-size:13px;padding:7px 12px;border-radius:8px;border:1px solid var(--border-color, rgba(127,127,127,.4));`, 'Fill in from ISBN');
    head.append(img, t, look);
    wrap.append(head);
    for (const k of ['Translator', 'Publisher', 'Published date', 'Edition', 'Page count', 'Language']) if (fields[k]) grid.append(fields[k]);
    const isbn = fields['ISBN']; if (isbn) { isbn.querySelector('button')?.remove(); grid.append(isbn); }
    wrap.append(grid, chips(['Editor', 'Place of publication', 'About this edition', 'Collections'], 'Add a detail'));
  }
  [...body.children].forEach((c) => { c.style.display = 'none'; });
  body.append(wrap);
  const rec = [...document.querySelectorAll('dialog *')].find((e) => e.children.length > 0 && /^\s*Library record/i.test(e.textContent) && e.getBoundingClientRect().height < 140 && e.getBoundingClientRect().height > 50);
  if (rec) rec.style.display = 'none';
}
