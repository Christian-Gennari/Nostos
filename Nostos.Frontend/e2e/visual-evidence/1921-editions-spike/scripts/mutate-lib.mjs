export default function (s) {
  const R = s.ids;
  const cov = (id, w = 320) => `/api/books/${id}/cover/thumbnail?width=${w}`;
  const stacks = { 'The Republic': [R.epub, R.audio, R.paper], 'War and Peace': [R.wp, R.wpa] };
  const glyphOrder = { 'The Republic': [R.audio, R.epub, R.paper], 'War and Peace': [R.wpa, R.wp] }; // badge order: audio, ebook, physical
  const st = document.createElement('style');
  st.textContent = '.cover-wrapper.stacked{outline:none!important;border:none!important;box-shadow:none!important;background:transparent!important}.cover-wrapper.stacked::before,.cover-wrapper.stacked::after{display:none!important}';
  document.head.append(st);
  document.querySelectorAll('.book-card').forEach((card) => {
    const title = card.querySelector('.meta-title')?.textContent.trim();
    const ids = stacks[title]; if (!ids) return;
    const top = s.top && s.top[title] ? s.top[title] : ids[0];
    const order = [top, ...ids.filter((i) => i !== top)];
    const wrap = card.querySelector('.cover-wrapper');
    const step = s.w < 600 ? 5 : 8;
    const n = order.length - 1;
    wrap.classList.add('stacked'); wrap.style.overflow = 'visible'; wrap.style.background = 'transparent'; wrap.style.boxShadow = 'none';
    const cover = wrap.querySelector('nostos-book-cover');
    const img = cover.querySelector('img'); img.src = cov(top); img.style.filter = 'none';
    cover.style.cssText += `position:absolute;left:0;top:${n * step}px;width:calc(100% - ${n * step}px);height:calc(100% - ${n * step}px);border-radius:8px;overflow:hidden;z-index:1;box-shadow:none;border:1px solid var(--border-color);box-sizing:border-box;`;
    wrap.style.filter = `drop-shadow(${getComputedStyle(wrap).getPropertyValue('--cover-shadow').trim()})`;
    order.slice(1).forEach((id, i) => {
      const k = i + 1;
      const back = document.createElement('div');
      back.style.cssText = `position:absolute;left:${k * step}px;top:${(n - k) * step}px;width:calc(100% - ${n * step}px);height:calc(100% - ${n * step}px);border-radius:8px;background:url(${cov(id)}) center/cover;filter:brightness(${1 - 0.08 * k});z-index:${-k + 1 - 1};box-shadow:none;border:1px solid var(--border-color);box-sizing:border-box;`;
      back.style.zIndex = String(1 - k);
      wrap.prepend(back);
    });
    const badge = wrap.querySelector('.format-badge');
    if (badge && s.showBadge) {
      badge.style.opacity = '1'; badge.style.visibility = 'visible'; badge.style.transform = 'none';
      badge.style.right = `${n * step + 8}px`;
      const icons = [...badge.querySelectorAll('nostos-icon')];
      icons.forEach((ic, i) => {
        const on = glyphOrder[title][i] === top;
        ic.style.cssText += on ? 'background:rgba(255,255,255,.9);border-radius:999px;padding:2px;' : 'opacity:.7;padding:2px;';
        if (on) ic.querySelector('svg').style.color = '#111';
      });
    }
  });
}
