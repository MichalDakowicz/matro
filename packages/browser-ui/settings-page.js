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
// Rows sit in panels: a run of rows makes one panel, a `.set-own` block (the account card, sign out) gets its own, and
// notes stay outside as plain footnotes.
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
const asNode = control => typeof control === 'string' ? el('div', { class: 'set-inline', html: control }) : control;

// A setting: its name and a line of help on the left, the control on the right. A row with `block` puts the control underneath.
export const row = ({ label, hint, control, block, id }) => el('div', { class: `set-row${block ? ' block' : ''}`, id },
  el('div', { class: 'set-text' }, el('b', { class: 'set-label' }, label), hint ? el('span', { class: 'set-hint' }, hint) : null),
  control ? el('div', { class: 'set-control' }, asNode(control)) : null);
// A row that opens its own panel.
export const panelRow = ({ label, hint, push, build, wide, onLeave }) => el('button', { type: 'button', class: 'set-row set-link', onclick: event => push(label, build, { wide, onLeave, from: event.currentTarget }) },
  el('div', { class: 'set-text' }, el('b', { class: 'set-label' }, label), hint ? el('span', { class: 'set-hint' }, hint) : null),
  el('span', { class: 'set-chevron', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>' }));
export const pill = (label, onclick, props = {}) => el('button', { type: 'button', class: `pill small ${props.primary ? 'primary' : ''}`.trim(), onclick, ...props.attrs }, label);
export const note = text => el('p', { class: 'set-note' }, text);

export function openSettingsPage({ sections, title = 'Settings', sub = '', start, label = 'Settings', onClose, closeLabel = 'Close settings' }) {
  const reduced = () => document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const layer = el('div', { class: 'web-layer set-layer', role: 'dialog', 'aria-modal': 'true', 'aria-label': label });
  let sub1 = null, leave = null, opener = null, closed = false, mainScroll = 0;
  const closers = [];
  const ctx = { close, push, onClose: fn => { closers.push(fn); } };
  // A section with nothing to show for this person is left out, and so is its place on the rail.
  const built = sections.filter(Boolean).map(section => ({ section, body: fragment(section.build(ctx)) })).filter(({ body }) => body.childNodes.length);
  const list = built.map(({ section }) => section);

  const rail = el('nav', { class: 'set-rail', 'aria-label': 'Settings sections' }, el('i', { class: 'set-thumb', 'aria-hidden': 'true' }),
    list.map(section => el('button', { type: 'button', class: 'set-tab', 'data-section': section.id, onclick: () => jump(section.id, true) }, section.label)));
  const blocks = built.map(({ section, body }) => el('section', { class: 'set-section', id: `set-${section.id}`, 'aria-labelledby': `set-h-${section.id}` },
    el('h2', { class: 'set-heading', id: `set-h-${section.id}`, tabindex: -1 }, section.label), grouped(body)));
  const main = el('div', { class: 'set-wrap' }, rail, el('main', { class: 'page set-page' },
    el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: -1 }, title), sub ? el('p', { class: 'page-sub' }, sub) : null)), blocks));
  const back = el('button', { class: 'web-back', type: 'button', 'aria-label': closeLabel, title: 'Back (Esc)', onclick: () => (sub1 ? pop() : close()) }, '←');
  layer.append(back, main);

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
    if (!target || sub1) return;
    mark(id);
    if (focus) target.querySelector('.set-heading').focus({ preventScroll: true });
    const top = target.getBoundingClientRect().top - layer.getBoundingClientRect().top + layer.scrollTop - (matchMedia('(max-width:720px)').matches ? 72 : 112);
    layer.scrollTo({ top, behavior: reduced() ? 'auto' : 'smooth' });
  }
  function spy() {
    if (sub1) return;
    const line = layer.getBoundingClientRect().top + 190;
    let at = list[0].id;
    for (const section of list) if (layer.querySelector(`#set-${CSS.escape(section.id)}`).getBoundingClientRect().top <= line) at = section.id;
    if (layer.scrollTop + layer.clientHeight >= layer.scrollHeight - 4) at = list.at(-1).id;
    if (rail.querySelector('[aria-current]')?.dataset.section !== at) mark(at);
  }
  layer.addEventListener('scroll', spy, { passive: true });

  // A sub-panel replaces the column until its back pill (or Esc) brings the settings back.
  // Only one sub-panel at a time: a second one replaces the first. The column's scroll comes back when it closes.
  function push(heading, build, { wide = false, onLeave, from } = {}) {
    const origin = from || document.activeElement;
    pop();
    opener = origin?.isConnected ? origin : document.activeElement; leave = onLeave || null; mainScroll = layer.scrollTop;
    const body = el('div', { class: 'set-sub-body' });
    sub1 = el('main', { class: `page set-page set-sub${wide ? ' wide' : ''}` },
      el('button', { type: 'button', class: 'pill small set-back', onclick: pop }, '‹ Settings'),
      el('header', { class: 'page-head' }, el('h1', { class: 'page-title', tabindex: -1 }, heading)), body);
    main.hidden = true; layer.append(sub1); layer.scrollTop = 0;
    body.append(fragment(build({ ...ctx, push: undefined, body })));
    back.setAttribute('aria-label', 'Back to settings');
    sub1.querySelector('.set-back').focus();
  }
  function pop() {
    if (!sub1) return;
    leave?.(); leave = null; sub1.remove(); sub1 = null; main.hidden = false; layer.scrollTop = mainScroll;
    back.setAttribute('aria-label', closeLabel);
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null; spy();
  }
  const remark = () => { const active = rail.querySelector('[aria-current]'); if (active) mark(active.dataset.section); };
  const onKey = event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { event.stopPropagation(); if (sub1) pop(); else close(); } };
  function close() {
    if (closed) return; closed = true;
    leave?.(); closers.forEach(fn => fn()); layer.remove(); document.removeEventListener('keydown', onKey, true); removeEventListener('resize', remark);
    document.body.classList.remove('web-layer-open'); onClose?.();
  }
  document.addEventListener('keydown', onKey, true);
  document.body.append(layer); document.body.classList.add('web-layer-open');
  mark(start && list.some(section => section.id === start) ? start : list[0].id);
  if (start && start !== list[0].id && list.some(section => section.id === start)) requestAnimationFrame(() => jump(start));
  addEventListener('resize', remark, { passive: true });
  back.focus();
  return { close, push, layer };
}
