(() => {
  const KEY = 'fav';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
  const save = (x) => { try { localStorage.setItem(KEY, JSON.stringify(x.slice(0, 200))); } catch { /* tryb prywatny */ } };
  const paint = () => {
    const f = load();
    document.querySelectorAll('[data-fav]').forEach((b) => {
      const on = f.includes(Number(b.dataset.fav));
      b.setAttribute('aria-pressed', on);
      b.setAttribute('aria-label', on ? 'Remove from favorites' : 'Add to favorites');
    });
  };

  document.addEventListener('click', async (e) => {
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      const id = Number(fav.dataset.fav), f = load();
      save(f.includes(id) ? f.filter((x) => x !== id) : [id, ...f]);
      return paint();
    }
    const vote = e.target.closest('[data-vote]');
    if (vote) {
      const all = document.querySelectorAll('[data-vote]');
      all.forEach((b) => { b.disabled = true; });
      try {
        const r = await fetch('/vote', { method: 'POST', body: new URLSearchParams({ id: vote.dataset.id, v: vote.dataset.vote }) });
        if (!r.ok) throw 0;
        const n = await r.json();
        all.forEach((b) => { b.querySelector('span').textContent = b.dataset.vote === 'up' ? n.likes : n.dislikes; });
        vote.classList.add('done');
      } catch { all.forEach((b) => { b.disabled = false; }); }
    }
  });

  // Podgląd: kolejne kadry tego samego filmu. Działa tam, gdzie adres miniatury kończy się numerem kadru.
  const FRAME = /^(.*\/videos_screenshots\/.*\/)(\d+)(\.jpg)$/;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stop = null;
  const play = (thumb) => {
    const img = thumb.querySelector('img'), m = img && FRAME.exec(img.src);
    if (!m || still) return;
    const first = img.src, ok = [first];
    for (let n = 1; n <= 10; n++) {
      if (n === Number(m[2])) continue;
      const p = new Image();
      p.onload = () => { if (p.naturalWidth > 1) ok.push(p.src); };
      p.src = m[1] + n + m[3];
    }
    let i = 0;
    const t = setInterval(() => { if (ok.length > 1) img.src = ok[i = (i + 1) % ok.length]; }, 650);
    stop = () => { clearInterval(t); img.src = first; stop = null; };
  };
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const thumb = e.target.closest?.('.card a')?.querySelector('.thumb');
    if (thumb?.matches('[data-on]')) return;
    document.querySelector('.thumb[data-on]')?.removeAttribute('data-on');
    stop?.();
    if (thumb) { thumb.setAttribute('data-on', ''); play(thumb); }
  });

  // Sekcje pokazują tylko pełne rzędy.
  const trim = () => document.querySelectorAll('.block > .grid, .block > .tiles').forEach((g) => {
    const cols = getComputedStyle(g).gridTemplateColumns.split(' ').length, items = [...g.children];
    const keep = items.length > cols ? items.length - (items.length % cols) : items.length;
    items.forEach((x, i) => { x.hidden = i >= keep; });
  });
  trim();
  addEventListener('resize', trim);

  const list = document.querySelector('[data-fav-list]');
  if (list && load().length) {
    fetch(`/favorites/list?ids=${load().join(',')}`).then((r) => r.text()).then((t) => {
      list.innerHTML = t;
      if (list.querySelector('.card')) document.querySelector('[data-fav-empty]').hidden = true;
      paint();
    }).catch(() => { list.textContent = 'Favorites could not load. Reload the page to try again.'; });
  }
  if (location.pathname === '/search' && !new URLSearchParams(location.search).get('q')) document.getElementById('q')?.focus();
  paint();
})();
