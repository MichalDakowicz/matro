// The settings page. One column of sections, a pill rail beside it (a scrolling strip on phones), and sub-panels that
// push over the column. It only lays things out: each section is built by whoever owns the setting.
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'html') node.innerHTML = value;
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
  return node;
}
const fragment = content => {
  const out = document.createDocumentFragment();
  for (const part of [content].flat(Infinity)) {
    if (part === null || part === undefined || part === false) continue;
    if (typeof part === 'string') { const template = document.createElement('template'); template.innerHTML = part; out.append(template.content); }
    else out.append(part);
  }
  return out;
};
// Rows run in groups split by space: a run of rows is one group, a `.set-own` block (the account, sign out) stands
// alone, and notes stay outside as footnotes.
function grouped(body) {
  const out = document.createDocumentFragment();
  let group = null;
  for (const node of [...body.childNodes]) {
    if (node.nodeType !== 1 || node.classList.contains('set-note')) { out.append(node); group = null; continue; }
    if (node.classList.contains('set-own')) { out.append(el('div', { class: 'set-group' }, node)); group = null; continue; }
    if (!group) out.append(group = el('div', { class: 'set-group' }));
    group.append(node);
  }
  return out;
}
// Search folds case and accents away, so "theme" finds "Thème" and the highlight still lands on the original letters.
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export function locate(text, query) {
  let folded = ''; const at = [];
  for (let i = 0; i < text.length; i++) for (const ch of fold(text[i])) { folded += ch; at.push(i); }
  const start = query ? folded.indexOf(query) : -1;
  return start < 0 ? null : [at[start], at[start + query.length - 1] + 1];
}
const asNode = control => typeof control === 'string' ? el('div', { class: 'set-inline', html: control }) : control;

// A setting: its name and a line of help on the left, the control on the right. A row with `block` puts the control underneath.
export const row = ({ label, hint, control, block, id, terms }) => el('div', { class: `set-row${block ? ' block' : ''}`, id, 'data-terms': terms?.join('\n') },
  el('div', { class: 'set-text' }, el('b', { class: 'set-label' }, label), hint ? el('span', { class: 'set-hint' }, hint) : null),
  control ? el('div', { class: 'set-control' }, asNode(control)) : null);
// A row that opens its own panel.
// `terms` names what is inside the panel, so search can find it and point here.
export const panelRow = ({ label, hint, push, build, wide, onLeave, terms }) => el('button', { type: 'button', class: 'set-row set-link', 'data-terms': terms?.join('\n'), onclick: event => push(label, build, { wide, onLeave, from: event.currentTarget }) },
  el('div', { class: 'set-text' }, el('b', { class: 'set-label' }, label), hint ? el('span', { class: 'set-hint' }, hint) : null),
  el('span', { class: 'set-chevron', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>' }));
export const pill = (label, onclick, props = {}) => el('button', { type: 'button', class: `pill small ${props.primary ? 'primary' : ''}`.trim(), onclick, ...props.attrs }, label);
export const note = text => el('p', { class: 'set-note' }, text);

// While a full-page layer is up, the app beneath it (bar the dock) and every layer below the top one are inert: the keyboard and screen readers stay on the page in front.
export function syncLayers() {
  const top = [...document.querySelectorAll('.web-layer')].at(-1);
  for (const node of document.querySelectorAll('.web-layer')) node.inert = !!top && node !== top;
  // The dock is the one part of the app left live: it rides above the layer, beside its back arrow.
  for (const node of document.querySelectorAll('#app > :not(.shell), #app > .shell > :not(.dock-wrap)')) node.inert = !!top;
}
export function openSettingsPage({ sections, title = 'Settings', sub = '', start, label = 'Settings', onClose, closeLabel = 'Close settings' }) {
  const reduced = () => document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const layer = el('div', { class: 'web-layer set-layer', role: 'dialog', 'aria-label': label });
  let sub1 = null, backFromSub = null, leave = null, opener = null, closed = false, mainScroll = 0;
  const closers = [];
  const ctx = { close, push, onClose: fn => { closers.push(fn); } };
  // A section with nothing to show for this person is left out, and so is its place on the rail.
  const built = sections.filter(Boolean).map(section => ({ section, body: fragment(section.build(ctx)) })).filter(({ body }) => body.childNodes.length);
  const list = built.map(({ section }) => section);

  const rail = el('nav', { class: 'set-rail', 'aria-label': 'Settings sections' }, el('i', { class: 'set-thumb', 'aria-hidden': 'true' }),
    list.map(section => el('button', { type: 'button', class: 'set-tab', 'data-section': section.id, onclick: () => jump(section.id, true) }, section.label)));
  const blocks = built.map(({ section, body }) => el('section', { class: 'set-section', id: `set-${section.id}`, 'aria-labelledby': `set-h-${section.id}` },
    el('h2', { class: 'set-heading', id: `set-h-${section.id}`, tabindex: -1 }, section.label), el('div', { class: 'set-body' }, grouped(body))));
  const search = el('input', { type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings', autocomplete: 'off', spellcheck: false,
    oninput: () => find(search.value), onkeydown: event => { if (event.key === 'Enter') { event.preventDefault(); reach(find(search.value)); } } });
  const empty = el('p', { class: 'set-empty', role: 'status', hidden: true });
  const main = el('div', { class: 'set-wrap' }, rail, el('main', { class: 'page set-page' },
    el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: -1 }, title), sub ? el('p', { class: 'page-sub' }, sub) : null)),
    el('label', { class: 'search-field small set-search' }, el('span', { 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>' }), search, el('kbd', { 'aria-hidden': 'true' }, '/')),
    empty, blocks));
  const back = el('button', { class: 'web-back', type: 'button', 'aria-label': closeLabel, title: 'Back (Esc)', onclick: () => (backFromSub || close)() }, '←');
  layer.append(back, main);

  // Filtering: every row, the account and sign out are items; a match on the section name keeps the whole section.
  const marked = new Map();
  function highlight(node, query) {
    const text = node.textContent;
    if (node.children.length) return !!locate(text, query);
    const span = locate(text, query); if (!span) return false;
    marked.set(node, text);
    node.replaceChildren(text.slice(0, span[0]), el('mark', {}, text.slice(...span)), text.slice(span[1]));
    return true;
  }
  function find(raw) {
    const query = fold(raw.trim());
    for (const [node, text] of marked) node.textContent = text;
    marked.clear(); layer.querySelectorAll('.set-found').forEach(node => node.remove());
    let first = null;
    for (const block of blocks) {
      const sectionHit = !!query && highlight(block.querySelector('.set-heading'), query);
      let any = false;
      for (const item of block.querySelectorAll('.set-group > *')) {
        let hit = !query || sectionHit;
        if (query) for (const text of item.querySelectorAll('.set-label, .set-hint, .set-name')) if (highlight(text, query)) hit = true;
        const term = query && !hit ? (item.dataset.terms || '').split('\n').find(t => t && locate(t, query)) : null;
        if (term) { const found = el('span', { class: 'set-found' }, term); highlight(found, query); item.querySelector('.set-text')?.append(found); hit = true; }
        item.hidden = !hit; any ||= hit;
        if (hit && query && !first) first = item;
      }
      // A group with nothing left steps out of the rhythm, and its first remaining row drops the hairline above it.
      for (const group of block.querySelectorAll('.set-group')) {
        const shown = [...group.children].filter(child => !child.hidden);
        group.hidden = !shown.length;
        for (const child of group.children) child.classList.toggle('set-lead', child === shown[0]);
      }
      block.querySelectorAll('.set-note').forEach(node => { node.hidden = !!query && !sectionHit; });
      block.hidden = !any; rail.querySelector(`[data-section="${CSS.escape(block.id.slice(4))}"]`).hidden = !any;
    }
    empty.hidden = !query || !!first; empty.textContent = `No settings match "${raw.trim()}"`;
    rail.hidden = !!query && !first;
    spy(true);
    return first;
  }
  function reach(item) {
    if (!item) return;
    const target = item.matches('button') ? item : item.querySelector('button:not([disabled]), select, input') || item.closest('.set-section').querySelector('.set-heading');
    item.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  }
  function mark(id) {
    const tab = rail.querySelector(`[data-section="${CSS.escape(id)}"]`); if (!tab) return;
    rail.querySelectorAll('.set-tab').forEach(node => { if (node === tab) node.setAttribute('aria-current', 'true'); else node.removeAttribute('aria-current'); });
    const thumb = rail.querySelector('.set-thumb');
    thumb.style.setProperty('--x', `${tab.offsetLeft}px`); thumb.style.setProperty('--y', `${tab.offsetTop}px`);
    thumb.style.setProperty('--w', `${tab.offsetWidth}px`); thumb.style.setProperty('--h', `${tab.offsetHeight}px`);
    thumb.classList.add('on');
    if (rail.scrollWidth > rail.clientWidth) rail.scrollTo({ left: tab.offsetLeft - 70, behavior: reduced() ? 'auto' : 'smooth' });
  }
  // Moving through the rail moves focus too, so the keyboard lands in the section it picked.
  function jump(id, focus = false) {
    const target = layer.querySelector(`#set-${CSS.escape(id)}`);
    if (!target || target.hidden || sub1) return;
    mark(id);
    if (focus) target.querySelector('.set-heading').focus({ preventScroll: true });
    const top = target.getBoundingClientRect().top - layer.getBoundingClientRect().top + layer.scrollTop - (matchMedia('(max-width:720px)').matches ? 72 : 112);
    layer.scrollTo({ top, behavior: reduced() ? 'auto' : 'smooth' });
  }
  function spy(force = false) {
    const shown = list.filter(section => !layer.querySelector(`#set-${CSS.escape(section.id)}`).hidden);
    if (sub1 || !shown.length) return;
    const line = layer.getBoundingClientRect().top + 190;
    let at = shown[0].id;
    for (const section of shown) if (layer.querySelector(`#set-${CSS.escape(section.id)}`).getBoundingClientRect().top <= line) at = section.id;
    if (layer.scrollTop > 0 && layer.scrollTop + layer.clientHeight >= layer.scrollHeight - 4) at = shown.at(-1).id;
    if (force || rail.querySelector('[aria-current]')?.dataset.section !== at) mark(at);
  }
  layer.addEventListener('scroll', spy, { passive: true });

  // A sub-panel replaces the column until its back pill (or Esc) brings the settings back.
  // Only one sub-panel at a time: a second one replaces the first. The column's scroll comes back when it closes.
  function push(heading, build, { wide = false, onLeave, from, returnTo } = {}) {
    const origin = from || document.activeElement;
    pop();
    opener = origin?.isConnected ? origin : document.activeElement; leave = onLeave || null; mainScroll = layer.scrollTop;
    // A sub-panel opened from another page returns there by closing the layer.
    backFromSub = returnTo ? close : pop;
    const body = el('div', { class: 'set-sub-body' });
    sub1 = el('main', { class: `page set-page set-sub${wide ? ' wide' : ''}` },
      el('button', { type: 'button', class: 'pill small set-back', onclick: backFromSub }, `‹ ${returnTo || 'Settings'}`),
      el('header', { class: 'page-head' }, el('h1', { class: 'page-title', tabindex: -1 }, heading)), body);
    main.hidden = true; layer.append(sub1); layer.scrollTop = 0;
    body.append(fragment(build({ ...ctx, push: undefined, body })));
    back.setAttribute('aria-label', `Back to ${returnTo || 'settings'}`);
    sub1.querySelector('.set-back').focus();
  }
  function pop() {
    if (!sub1) return;
    leave?.(); leave = null; sub1.remove(); sub1 = null; backFromSub = null; main.hidden = false; layer.scrollTop = mainScroll;
    back.setAttribute('aria-label', closeLabel);
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null; spy();
  }
  const remark = () => { const active = rail.querySelector('[aria-current]'); if (active) mark(active.dataset.section); };
  const typing = node => node instanceof Element && node.matches('input, textarea, select, [contenteditable]');
  // Esc steps back one level: out of a sub-panel, then out of a search, then out of settings. "/" and Ctrl/Cmd+F search.
  const onKey = event => {
    if (document.querySelector('dialog[open]') || [...document.querySelectorAll('.web-layer')].at(-1) !== layer) return;
    if (event.key === 'Escape') { event.stopPropagation(); if (backFromSub) backFromSub(); else if (search.value) { search.value = ''; find(''); search.focus(); } else close(); return; }
    if ((event.key === '/' && !typing(event.target) && !event.ctrlKey && !event.metaKey && !event.altKey) || ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f')) {
      event.preventDefault(); event.stopPropagation(); pop(); search.focus(); search.select();
    }
  };
  function close() {
    if (closed) return; closed = true;
    leave?.(); closers.forEach(fn => fn()); layer.remove(); document.removeEventListener('keydown', onKey, true); removeEventListener('resize', remark);
    if (!document.querySelector('.web-layer')) document.body.classList.remove('web-layer-open');
    syncLayers(); onClose?.();
  }
  find('');
  document.addEventListener('keydown', onKey, true);
  document.body.append(layer); document.body.classList.add('web-layer-open'); syncLayers();
  mark(start && list.some(section => section.id === start) ? start : list[0].id);
  if (start && start !== list[0].id && list.some(section => section.id === start)) requestAnimationFrame(() => jump(start));
  addEventListener('resize', remark, { passive: true });
  back.focus();
  return { close, push, layer };
}
