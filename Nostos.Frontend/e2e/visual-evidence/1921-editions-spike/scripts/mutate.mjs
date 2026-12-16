export default function (s) {
  const $ = (q, r = document) => r.querySelector(q);
  const ng = (ref) => [...ref.attributes].filter((a) => a.name.startsWith('_ngcontent')).map((a) => a.name);
  const mk = (tag, cls, text, ref, style) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (ref) ng(ref).forEach((n) => e.setAttribute(n, ''));
    if (style) e.setAttribute('style', style);
    return e;
  };
  const WORK_DESC = "Plato's Socratic dialogue on justice, the just city and the just person, written around 375 BCE. Socrates and his companions build an ideal city, Kallipolis, ruled by philosopher-kings, and discuss education, the theory of forms, the immortality of the soul and the place of poetry in society.";
  const BOOK_COVER = '/api/books/cab1dab2-e14a-4c6d-b695-0e03016a7f56/cover?v=2f2026e9ca9346a7';
  const ED = {
    paper: { label: 'Paper · 2nd edition', sub: 'Second edition, revised', contrib: 'Translated by Desmond Lee', cover: '/api/books/c7115fd5-22d3-4cea-94bc-809d1bd0bebd/cover?v=84acd3876b744c39', about: null },
    audio: { label: 'Audiobook', sub: null, contrib: 'Read by Michael Scott', cover: '/api/books/bc8efdb9-316b-4c47-8d50-f41d818c68c9/cover?v=13ac7b6dbd634880',
      about: "The Republic is a Socratic dialogue, authored by Plato around 375 BCE, concerning justice, the order and character of the just city-state, and the just man. It is Plato's best-known work, and one of the world's most influential works of philosophy and political theory…" },
  }[s.edition];
  const accent = 'var(--color-accent, var(--accent, #7fc8b4))';
  const chip = (t, ref) => mk('span', null, t, ref, 'display:inline-flex;align-items:center;padding:3px 10px;border:1px solid var(--border-color, rgba(127,127,127,.35));border-radius:999px;font-size:12px;margin:0 6px 6px 0;');

  const withSynopsis = () => {
    const syn = $('.synopsis-content');
    const ph = $('.description-placeholder', syn);
    if (ph) { const p = mk('p', 'description-text', WORK_DESC, ph); ph.replaceWith(p); }
    const d = $('.description-text', syn); if (d) d.textContent = WORK_DESC;
    document.querySelector('.synopsis-metadata-block')?.classList.add('expanded');
    [...document.querySelectorAll('button')].filter((b) => /Show (all|less)/.test(b.textContent)).forEach((b) => b.remove());
  };
  const genresInto = (card, label, list) => {
    const grid = $('.meta-grid', card); const ref = $('.meta-item', grid);
    const item = mk('div', 'meta-item full-width', null, ref);
    item.append(mk('span', 'label', label, ref));
    const v = mk('div', 'value tag-list', null, ref); list.forEach((g) => v.append(chip(g, ref)));
    item.append(v); grid.append(item);
  };

  if (s.option === 'B') {
    // Hero: the book's, not the edition's.
    $('.hero-eyebrow').textContent = 'Book · 3 editions';
    $('.book-subtitle')?.remove();
    $('.hero-contributors')?.remove();
    // Cover stack: the active edition on top, the others peek out behind it.
    const ids = s.ids; const active = { paper: ids.paper, audio: ids.audio, epub: ids.epub }[s.edition];
    const others = [ids.epub, ids.audio, ids.paper].filter((i) => i !== active);
    const cc = $('.cover-card'); const frame = $('.cover-frame', cc);
    const step = s.w < 600 ? 9 : 14; const n = others.length;
    cc.style.position = 'relative';
    frame.style.cssText += `width:calc(100% - ${n * step}px);margin-top:${n * step}px;position:relative;z-index:2;box-shadow:-1px 1px 0 rgba(0,0,0,.3);`;
    cc.style.filter = 'drop-shadow(0 14px 24px rgba(0,0,0,.28))'; cc.style.boxShadow = 'none';
    others.forEach((id, i) => {
      const k = i + 1; const b = document.createElement('div');
      b.title = 'Switch to this edition';
      b.style.cssText = `position:absolute;left:${k * step}px;top:${(n - k) * step}px;width:calc(100% - ${n * step}px);aspect-ratio:2/3;border-radius:8px;background:url(/api/books/${id}/cover/thumbnail?width=640) center/cover;filter:brightness(${1 - 0.2 * k});z-index:${2 - k};box-shadow:-1px 1px 0 rgba(0,0,0,.3);cursor:pointer;`;
      cc.prepend(b);
    });
    withSynopsis();
    // Rail: About the book + This edition.
    const card = $('.details-card');
    const ed = card.cloneNode(true);
    $('.details-title', card).textContent = 'About the book';
    $('.meta-strip', card).remove();
    const grid = $('.meta-grid', card); const ref = $('.meta-item', grid);
    grid.innerHTML = '';
    const row = (label, value, full) => { const it = mk('div', 'meta-item' + (full ? ' full-width' : ''), null, ref); it.append(mk('span', 'label', label, ref), mk('span', 'value', value, ref)); grid.append(it); };
    row('First published', 'c. 375 BCE');
    grid.append(ref.cloneNode(false)); grid.lastChild.remove();
    genresInto(card, 'Genres', ['Philosophy', 'Classics', 'Political Philosophy']);
    row('Editions', 'Ebook · Audiobook · Paper', true);
    // This edition card.
    const t = $('.details-title', ed); t.textContent = 'This edition';
    const head = mk('div', null, null, t, 'display:flex;gap:12px;align-items:flex-start;margin:4px 0 16px;');
    const txt = mk('div', null, null, t, 'display:flex;flex-direction:column;gap:3px;min-width:0;');
    txt.append(mk('strong', null, ED.label, t, 'font-size:14px;'));
    if (ED.sub) txt.append(mk('span', null, ED.sub, t, 'font-size:13px;opacity:.75;'));
    txt.append(mk('span', null, ED.contrib, t, 'font-size:13px;opacity:.75;'));
    head.append(txt); t.after(head);
    if (ED.about) {
      const about = mk('div', null, null, t, 'margin-top:16px;padding-top:14px;border-top:1px solid var(--border-color, rgba(127,127,127,.25));');
      about.append(mk('span', 'details-title', 'About this edition', t, 'display:block;margin-bottom:8px;'));
      about.append(mk('p', null, ED.about, t, 'font-size:13px;line-height:1.55;opacity:.8;margin:0;'));
      ed.append(about);
    }
    ed.querySelectorAll('.meta-item').forEach((it) => { const v = it.querySelector('.value'); const l = it.querySelector('.label'); if ((v && v.textContent.trim() === '—') || (l && /Genres|Collections/.test(l.textContent))) it.remove(); });
    ed.setAttribute('style', 'margin-top:28px;');
    card.after(ed);
    if (s.w < 600) { ed.setAttribute('style', 'margin:0 0 32px;'); document.querySelector('.synopsis-metadata-block').before(ed); }
  }

  if (s.option === 'A') {
    withSynopsis();
    genresInto($('.details-card'), 'Genres', ['Philosophy', 'Classics', 'Political Philosophy']);
    const syn = $('.synopsis-content'); const h = $('h4', syn);
    h.append(mk('span', null, '  · same in all 3 editions', h, 'text-transform:none;letter-spacing:0;font-weight:400;opacity:.6;'));
  }

  if (s.option === 'C') {
    const syn = $('.synopsis-content'); const ph = $('.description-placeholder', syn);
    const box = mk('div', null, null, ph, 'display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:1px dashed var(--border-color, rgba(127,127,127,.4));border-radius:10px;');
    box.append(mk('span', null, 'This edition has no description.', ph, 'font-size:14px;opacity:.8;'));
    const btns = mk('div', null, null, ph, 'display:flex;gap:16px;');
    btns.append(mk('button', null, "Use the Ebook's description", ph, `all:unset;cursor:pointer;font-size:13px;color:${accent};`));
    btns.append(mk('button', null, "Use the Audiobook's description", ph, `all:unset;cursor:pointer;font-size:13px;color:${accent};`));
    box.append(btns); ph.replaceWith(box);
    // Tab strip of editions above the body.
    const body = $('.synopsis-metadata-block');
    const tabs = mk('div', null, null, syn, 'display:flex;gap:6px;margin:0 0 28px;border-bottom:1px solid var(--border-color, rgba(127,127,127,.25));');
    [['Ebook · Jowett', false], ['Audiobook', false], ['Paper · 2nd edition', true]].forEach(([l, on]) =>
      tabs.append(mk('button', null, l, syn, `all:unset;cursor:pointer;padding:10px 14px;font-size:14px;${on ? `border-bottom:2px solid ${accent};font-weight:600;` : 'opacity:.65;'}`)));
    body.before(tabs);
    const card = $('.details-card');
    genresInto(card, 'Genres', []);
    const g = card.querySelector('.meta-grid .meta-item:last-child .value');
    g.append(mk('span', null, 'None · Ebook has Philosophy, Classics', g, 'font-size:13px;opacity:.7;'));
    const diff = mk('span', null, 'differs', g, `margin-left:8px;font-size:11px;padding:1px 6px;border-radius:6px;border:1px solid ${accent};color:${accent};`);
    card.querySelectorAll('.meta-item .label')[0].append(diff);
  }
}
