// The sign-in page's library wall: a tilted, slowly moving set of poster columns beyond a soft diagonal edge.
// It is decoration only (hidden from assistive tech, never focusable); pointing at a poster pauses the wall and shows the title.
// An older server without /api/public/catalogue, or one with the setting off, leaves the plain sign-in page.
import { h } from './dom.js';
import icons from '../../../packages/browser-ui/icons.json' with { type: 'json' };

// Enough columns and posters per column to cover a tilted 2560×1440 wall at every point of the loop; a small library repeats.
const COLUMNS = 18, PER_COLUMN = 16, GAP = 14;
// Preview only, until one is chosen: a = alternating columns, b = one slow drift at varied depths, c = still wall, one column glides at a time.
const VARIANT = ['b', 'c'].includes(new URLSearchParams(location.search).get('wall')) ? new URLSearchParams(location.search).get('wall') : 'a';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const duration = minutes => (minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`);
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('reduce-motion');
const svg = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
function facts(title) {
  const show = title.kind === 'show';
  return [show ? 'Show' : 'Movie', title.year,
    show ? title.seasons && plural(title.seasons, 'season') : title.runtime && duration(title.runtime),
    show && title.episodes && plural(title.episodes, 'episode')].filter(Boolean).join(' · ');
}

export async function catalogueWall(page) {
  let titles;
  try {
    const response = await fetch('/api/public/catalogue', { credentials: 'omit', signal: AbortSignal.timeout(8000) });
    titles = response.ok ? (await response.json()).titles : null;
  } catch { return; }
  if (!Array.isArray(titles) || titles.length < 4 || !page.isConnected) return;
  titles = titles.filter(title => typeof title?.poster === 'string' && /^\/api\/public\/catalogue\/[a-f0-9]{16}\.jpg$/.test(title.poster));
  for (let i = titles.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [titles[i], titles[j]] = [titles[j], titles[i]]; }
  const n = titles.length, base = Math.max(PER_COLUMN, Math.ceil(n / COLUMNS));
  // Where the loop joins, a column's last poster meets its first: keep them different.
  const length = (base - 1) % n === 0 ? base + 1 : base;
  // `--art` feeds the blurred halo of the poster's own artwork behind it.
  const poster = index => h('span', { class: 'signin-poster', 'data-index': String(index), style: { '--art': `url("${titles[index].poster}")` } }, h('img', { src: titles[index].poster, alt: '', draggable: false, decoding: 'async' }));
  // Seconds per poster: a alternates direction at three speeds; b drifts one way, each column a touch faster or slower (depth).
  const pace = c => (VARIANT === 'b' ? 11 + ((c * 7) % 5) * 1.1 : 5 + (c % 3));
  const columns = Array.from({ length: COLUMNS }, (_, c) => {
    // Consecutive titles down a column; each column starts about 0.38 of the list further on, so every title shows up
    // and side-by-side posters differ for any library of three or more.
    const picks = Array.from({ length }, (_, k) => (k + c * Math.max(1, Math.round(n * .38))) % n);
    // Two copies: the track moves by half its height and starts again without a jump.
    return h('div', { class: 'signin-col', style: { '--dur': `${(length * pace(c)).toFixed(1)}s` } }, h('div', { class: 'signin-track' }, picks.map(poster), picks.map(poster)));
  });
  const wall = h('div', { class: `signin-wall wall-${VARIANT}`, 'aria-hidden': 'true' }, h('div', { class: 'signin-tilt' }, columns));

  // The card: pointer only. It stays while the pointer travels from the poster into it, so its links can be clicked.
  const name = h('h2'), meta = h('p', { class: 'signin-meta mono' }), about = h('p', { class: 'signin-about' }), links = h('div', { class: 'signin-links' });
  const detail = h('div', { class: 'signin-detail', 'aria-hidden': 'true', hidden: true }, meta, name, about, links);
  const link = (href, label, mark, text) => h('a', { class: 'signin-link', href, target: '_blank', rel: 'noopener noreferrer', tabindex: '-1', 'aria-label': label },
    h('span', { class: `mark ${mark}` }), text ? h('span', { class: 'mono' }, text) : null);
  let lit = null, pending;
  const later = (fn, ms) => { clearTimeout(pending); pending = setTimeout(fn, ms); };
  function rest() {
    clearTimeout(pending);
    wall.classList.remove('paused'); lit?.classList.remove('lit'); lit = null; detail.hidden = true;
  }
  function show(target) {
    clearTimeout(pending);
    if (target === lit) return;
    lit?.classList.remove('lit'); lit = target; lit.classList.add('lit'); wall.classList.add('paused');
    const title = titles[Number(target.dataset.index)];
    name.textContent = title.title; meta.textContent = facts(title); about.textContent = title.overview || ''; about.hidden = !title.overview;
    const type = title.kind === 'show' ? 'tv' : 'movie';
    links.replaceChildren(...[
      (title.tmdb || title.rating) && (Number.isInteger(title.tmdb) ? link(`https://www.themoviedb.org/${type}/${title.tmdb}`, `Open on TMDB${title.rating ? `, rated ${title.rating.toFixed(1)}` : ''}`, 'tmdb', title.rating?.toFixed(1))
        : h('span', { class: 'signin-link' }, h('span', { class: 'mark tmdb' }), h('span', { class: 'mono' }, title.rating.toFixed(1)))),
      /^tt\d{5,12}$/.test(title.imdb || '') && link(`https://www.imdb.com/title/${title.imdb}/`, 'Open on IMDb', 'imdb')
    ].filter(Boolean));
    links.hidden = !links.childElementCount;
    detail.hidden = false;
    const box = target.getBoundingClientRect(), width = detail.offsetWidth, height = detail.offsetHeight, gap = 20;
    // Beside the poster, never across the soft edge into the form.
    const left = box.left - width - gap > wall.getBoundingClientRect().left + innerWidth * .14 + innerHeight * .2 ? box.left - width - gap : Math.min(box.right + gap, innerWidth - width - 16);
    detail.style.left = `${left}px`;
    detail.style.top = `${Math.max(16, Math.min(box.top + box.height / 2 - height / 2, innerHeight - height - 16))}px`;
  }
  wall.addEventListener('pointerover', event => {
    if (event.pointerType !== 'mouse') return;
    const target = event.target.closest?.('.signin-poster');
    // A first poster opens at once; moving to another waits a moment, so crossing a neighbour on the way to the card keeps it.
    if (target) { if (!lit) show(target); else if (target !== lit) later(() => show(target), 160); else clearTimeout(pending); }
    else if (lit) later(rest, 300);
  });
  wall.addEventListener('pointerleave', () => { if (lit) later(rest, 300); });
  detail.addEventListener('pointerenter', () => clearTimeout(pending));
  detail.addEventListener('pointerleave', () => later(rest, 300));

  // Moving content needs a way to stop it that does not depend on a mouse (WCAG 2.2.2).
  const hold = h('button', { class: 'signin-hold', type: 'button', 'aria-label': 'Pause posters' });
  const paint = held => { hold.innerHTML = svg(held ? 'play' : 'pause'); hold.setAttribute('aria-label', held ? 'Play posters' : 'Pause posters'); };
  hold.addEventListener('click', () => paint(wall.classList.toggle('held')));
  paint(false);
  page.classList.add('signin');
  page.append(wall, detail, hold);
  if (VARIANT === 'c') glide(wall, columns);
}

// Variant c: the wall rests; every few seconds one column (in a scattered order) glides up by one poster.
function glide(wall, columns) {
  const steps = columns.map(() => 0);
  let turn = 0;
  const timer = setInterval(() => {
    if (!wall.isConnected) { clearInterval(timer); return; }
    if (still() || wall.matches('.paused, .held') || document.hidden) return;
    const c = (turn++ * 7) % columns.length, track = columns[c].firstChild, half = track.childElementCount / 2;
    const step = track.firstChild.offsetHeight + GAP;
    steps[c]++;
    track.style.transition = '';
    track.style.transform = `translateY(${-steps[c] * step}px)`;
    // Past the first copy the second one looks the same: jump back without a transition once the glide ends.
    if (steps[c] === half) track.addEventListener('transitionend', () => { steps[c] = 0; track.style.transition = 'none'; track.style.transform = 'translateY(0)'; }, { once: true });
  }, 1400);
}
