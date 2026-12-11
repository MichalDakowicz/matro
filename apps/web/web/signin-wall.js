// The sign-in page's library wall: tilted poster columns drifting slowly upward beyond a soft diagonal edge.
// The wall is decorative; its title details are available by pointer and through a separate browse control.
// An older server without /api/public/catalogue, or one with the setting off, leaves the plain sign-in page.
import { h } from './dom.js';
import icons from '../../../packages/browser-ui/icons.json' with { type: 'json' };

// Enough columns and posters per column to cover a tilted 2560×1440 wall at every point of the loop; a small library repeats.
const COLUMNS = 18, PER_COLUMN = 16;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const duration = minutes => (minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`);
const svg = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
function facts(title) {
  const show = title.kind === 'show';
  return [show ? 'Show' : 'Movie', title.year,
    show ? title.seasons && plural(title.seasons, 'season') : title.runtime && duration(title.runtime),
    show && title.episodes && plural(title.episodes, 'episode')].filter(Boolean).join(' · ');
}

export async function catalogueWall(page, signal) {
  let titles;
  try {
    const response = await fetch('/api/public/catalogue', { credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    titles = response.ok ? (await response.json()).titles : null;
  } catch { return; }
  if (!Array.isArray(titles) || signal.aborted || !page.isConnected) return;
  titles = titles.filter(title => typeof title?.poster === 'string' && /^\/api\/public\/catalogue\/[a-f0-9]{16}\.jpg$/.test(title.poster));
  if (titles.length < 4) return;
  for (let i = titles.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [titles[i], titles[j]] = [titles[j], titles[i]]; }
  const n = titles.length, base = Math.max(PER_COLUMN, Math.ceil(n / COLUMNS));
  // Where the loop joins, a column's last poster meets its first: keep them different.
  const length = (base - 1) % n === 0 ? base + 1 : base;
  // `--art` feeds the blurred halo of the poster's own artwork behind it.
  const poster = index => h('span', { class: 'signin-poster', 'data-index': String(index), style: { '--art': `url("${titles[index].poster}")` } }, h('img', { src: titles[index].poster, alt: '', draggable: false, decoding: 'async' }));
  // Seconds per poster: every column drifts the same way, each a touch faster or slower, for a little depth.
  const pace = c => 11 + ((c * 7) % 5) * 1.1;
  const columns = Array.from({ length: COLUMNS }, (_, c) => {
    // Consecutive titles down a column; each column starts about 0.38 of the list further on, so every title shows up
    // and side-by-side posters differ for any library of three or more.
    const picks = Array.from({ length }, (_, k) => (k + c * Math.max(1, Math.round(n * .38))) % n);
    // Two copies: the track moves by half its height and starts again without a jump.
    return h('div', { class: 'signin-col', style: { '--dur': `${(length * pace(c)).toFixed(1)}s` } }, h('div', { class: 'signin-track' }, picks.map(poster), picks.map(poster)));
  });
  const wall = h('div', { class: 'signin-wall', 'aria-hidden': 'true' }, h('div', { class: 'signin-tilt' }, columns));

  const name = h('h2', { id: 'signin-title' }), meta = h('p', { class: 'signin-meta mono' }), about = h('p', { class: 'signin-about' }), links = h('div', { class: 'signin-links' });
  const detail = h('section', { class: 'signin-detail', id: 'signin-detail', 'aria-labelledby': name.id, hidden: true }, meta, name, about, links);
  const browse = h('button', { class: 'signin-browse', type: 'button', 'aria-controls': detail.id, 'aria-expanded': 'false' }, 'Browse posters');
  const announcement = h('p', { class: 'sr-only', role: 'status' });
  const link = (href, label, mark, text) => h('a', { class: 'signin-link', href, target: '_blank', rel: 'noopener noreferrer', 'aria-label': label },
    h('span', { class: `mark ${mark}` }), text ? h('span', { class: 'mono' }, text) : null);
  let lit = null, pending, candidate, previousPoint, browsing = false, index = -1;
  const later = (fn, ms) => { clearTimeout(pending); pending = setTimeout(fn, ms); };
  function rest(restoreFocus = false) {
    clearTimeout(pending);
    if (restoreFocus && detail.contains(document.activeElement)) browse.focus();
    browsing = false; candidate = undefined; previousPoint = null;
    wall.classList.remove('paused'); lit?.classList.remove('lit'); lit = null; detail.hidden = true;
    browse.setAttribute('aria-expanded', 'false');
    announcement.textContent = '';
  }
  function show(title, target = null) {
    clearTimeout(pending); candidate = undefined;
    lit?.classList.remove('lit'); lit = target; lit?.classList.add('lit'); wall.classList.add('paused');
    name.textContent = title.title; meta.textContent = facts(title); about.textContent = title.overview || ''; about.hidden = !title.overview;
    const type = title.kind === 'show' ? 'tv' : 'movie';
    links.replaceChildren(...[
      (title.tmdb || title.rating) && (Number.isInteger(title.tmdb) ? link(`https://www.themoviedb.org/${type}/${title.tmdb}`, `Open on TMDB${title.rating ? `, rated ${title.rating.toFixed(1)}` : ''}`, 'tmdb', title.rating?.toFixed(1))
        : h('span', { class: 'signin-link' }, h('span', { class: 'mark tmdb' }), h('span', { class: 'mono' }, title.rating.toFixed(1)))),
      /^tt\d{5,12}$/.test(title.imdb || '') && link(`https://www.imdb.com/title/${title.imdb}/`, 'Open on IMDb', 'imdb')
    ].filter(Boolean));
    links.hidden = !links.childElementCount;
    detail.classList.toggle('browsing', browsing);
    detail.hidden = false;
    browse.setAttribute('aria-expanded', 'true');
    if (browsing) {
      detail.style.removeProperty('left'); detail.style.removeProperty('top');
      announcement.textContent = title.title;
      return;
    }
    const box = target.getBoundingClientRect(), width = detail.offsetWidth, height = detail.offsetHeight, gap = 20;
    // Beside the poster, never across the soft edge into the form.
    const left = box.left - width - gap > wall.getBoundingClientRect().left + innerWidth * .14 + innerHeight * .2 ? box.left - width - gap : Math.min(box.right + gap, innerWidth - width - 16);
    detail.style.left = `${left}px`;
    detail.style.top = `${Math.max(16, Math.min(box.top + box.height / 2 - height / 2, innerHeight - height - 16))}px`;
  }
  const showPoster = target => show(titles[Number(target.dataset.index)], target);
  browse.addEventListener('click', () => {
    browsing = true;
    index = (index + 1) % n;
    show(titles[index]);
  });
  const wide = matchMedia('(min-width: 981px)');
  page.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || browsing || !wide.matches || detail.contains(document.activeElement)) return;
    const target = event.target.closest?.('.signin-poster');
    const point = [event.clientX, event.clientY], previous = previousPoint;
    previousPoint = point;
    if (!lit) { if (target) showPoster(target); return; }
    if (target === lit || detail.contains(event.target)) { clearTimeout(pending); candidate = undefined; return; }
    // Keep the card stable while the pointer closes the distance, including across neighbouring posters and gaps.
    const { left, right, top, bottom } = detail.getBoundingClientRect();
    const distance = ([x, y]) => Math.hypot(Math.max(left - x, x - right, 0), Math.max(top - y, y - bottom, 0));
    const approaching = previous && distance(point) < distance(previous);
    if (approaching || target !== candidate) {
      candidate = target;
      later(() => { if (target) showPoster(target); else rest(); }, approaching || !target ? 350 : 160);
    }
  });
  page.addEventListener('pointerleave', () => {
    if (lit && !detail.contains(document.activeElement)) later(rest, 350);
  });
  detail.addEventListener('focusin', () => clearTimeout(pending));
  detail.addEventListener('focusout', event => {
    if (!browsing && !detail.contains(event.relatedTarget) && !detail.matches(':hover')) later(rest, 350);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !detail.hidden) rest(true);
  }, { signal });
  window.addEventListener('blur', () => rest(true), { signal });
  signal.addEventListener('abort', () => rest(), { once: true });

  // Moving content needs a way to stop it that does not depend on a mouse (WCAG 2.2.2).
  const hold = h('button', { class: 'signin-hold', type: 'button', 'aria-label': 'Pause posters' });
  const paint = held => { hold.innerHTML = svg(held ? 'play' : 'pause'); hold.setAttribute('aria-label', held ? 'Play posters' : 'Pause posters'); };
  hold.addEventListener('click', () => paint(wall.classList.toggle('held')));
  paint(false);
  page.classList.add('signin');
  page.append(wall, hold, browse, announcement, detail);
}

