// The one dropdown. Every native <select> that lands in the page gets a button and a glass listbox in its place. The
// <select> stays in the DOM, hidden, as the source of truth, so `.value`, `change` events and form submits keep working
// and no caller has to know about this file. Add `data-native` to a select to leave it alone.
const valueOf = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const indexOf = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
const wrapped = new WeakSet();
let serial = 0;
// The one open list, if any: { dd, close, place, openedAt, owners }. Page-wide listeners act on it, so nothing is left behind when its markup goes away.
let openDd = null;
const menus = new WeakMap();
const svg = (tag, attrs) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); return node; };
const chevron = () => { const s = svg('svg', { viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'dd-chev', 'aria-hidden': 'true' }); s.append(svg('path', { d: 'M5 8l5 5 5-5' })); return s; };
const tick = () => { const s = svg('svg', { viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'dd-tick', 'aria-hidden': 'true' }); s.append(svg('path', { d: 'M4.5 10.5l3.5 3.5 7.5-8' })); return s; };
const textOf = option => (option.label || option.textContent).trim();
// `data-trigger` lets the closed control say something shorter than the row ("2 editions"); `data-detail` adds a quiet second line to the row.
const shownOf = option => option.dataset.trigger || textOf(option);
const flat = node => { const copy = node.cloneNode(true); copy.querySelectorAll('.dd, svg').forEach(inner => inner.remove()); return copy.textContent.replace(/\s+/g, ' ').trim(); };

function enhance(select) {
  if (wrapped.has(select) || select.multiple || select.size > 1 || select.hasAttribute('data-native')) return;
  wrapped.add(select);
  const id = `dd${++serial}`;
  const dd = document.createElement('span'); dd.className = 'dd';
  const trigger = document.createElement('button'); trigger.type = 'button'; trigger.className = 'dd-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox'); trigger.setAttribute('aria-expanded', 'false');
  const text = document.createElement('span'); text.className = 'dd-value';
  trigger.append(text, chevron());
  const list = document.createElement('div'); list.className = 'dd-list'; list.id = `${id}-list`; list.setAttribute('role', 'listbox'); list.tabIndex = -1; list.setAttribute('popover', 'manual');
  trigger.setAttribute('aria-controls', list.id);
  const focused = document.activeElement === select;
  select.before(dd); dd.append(trigger, list, select);
  select.classList.add('dd-native'); select.tabIndex = -1;

  // The trigger sits before the select, so a label that wraps both binds to the trigger, not the select. Look at every way a label can reach this control.
  const owners = () => [...new Set([...select.labels ?? [], ...trigger.labels ?? [], select.closest('label')].filter(Boolean))];
  const name = () => {
    const own = select.getAttribute('aria-label'); if (own) return own;
    const by = select.getAttribute('aria-labelledby');
    if (by) { const named = by.split(/\s+/).map(ref => document.getElementById(ref)).filter(Boolean).map(flat).join(' ').trim(); if (named) return named; }
    return owners().map(flat).find(Boolean) || '';
  };
  const selectedText = () => select.selectedIndex >= 0 ? shownOf(select.options[select.selectedIndex]) : '';
  let rebuild = () => {};
  const sync = () => {
    const label = name(), shown = selectedText();
    text.textContent = shown; text.classList.toggle('empty', !shown);
    trigger.disabled = select.disabled; dd.hidden = select.hidden;
    trigger.setAttribute('aria-label', label ? `${label}: ${shown}` : shown);
    if (label) list.setAttribute('aria-label', label); else list.removeAttribute('aria-label');
    if (openDd?.dd === dd) { if (select.disabled || select.hidden) close(); else rebuild(); }
  };
  // Programmatic changes: the value, the selected index and a form reset all reach the visible control.
  Object.defineProperty(select, 'value', { configurable: true, get() { return valueOf.get.call(this); }, set(next) { valueOf.set.call(this, next); sync(); } });
  Object.defineProperty(select, 'selectedIndex', { configurable: true, get() { return indexOf.get.call(this); }, set(next) { indexOf.set.call(this, next); sync(); } });
  new MutationObserver(sync).observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'aria-label', 'aria-labelledby', 'label', 'selected'] });
  select.addEventListener('change', sync);
  select.form?.addEventListener('reset', () => setTimeout(sync));
  select.focus = options => trigger.focus(options); // callers that put focus back on a control reach the visible one
  // A label tied by `for` would focus the hidden select; send its clicks to the visible control instead. (A wrapping label already reaches the trigger.)
  for (const label of select.labels ?? []) label.addEventListener('click', event => { if (dd.contains(event.target)) return; event.preventDefault(); trigger.focus(); trigger.click(); });

  let active = -1, typed = '', typedAt = 0;
  const rows = () => [...list.querySelectorAll('.dd-option')];
  const usable = row => !!row && row.getAttribute('aria-disabled') !== 'true';
  const enabled = () => rows().filter(usable);
  const mark = row => {
    rows().forEach(other => other.classList.toggle('active', other === row));
    if (!row) { active = -1; return list.removeAttribute('aria-activedescendant'); }
    active = rows().indexOf(row); list.setAttribute('aria-activedescendant', row.id);
    // Scroll the list itself; scrollIntoView would also move the panels around it.
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 6;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 6;
  };
  const place = () => {
    // The list lines up with what the eye sees as the control: a labelled pill (Sort · Title) counts whole, not just its value button.
    const box = (dd.closest('.select-pill, [data-dd-anchor]') || trigger).getBoundingClientRect(), edge = 8, gap = 6;
    const screenW = document.documentElement.clientWidth, screenH = document.documentElement.clientHeight;
    list.style.setProperty('min-width', `${Math.round(box.width)}px`);
    list.style.setProperty('max-height', 'none');
    const wide = list.offsetWidth, tall = list.offsetHeight;
    const below = screenH - box.bottom - gap - edge, above = box.top - gap - edge, up = tall > below && above > below;
    const room = Math.min(screenH - 2 * edge, Math.max(140, up ? above : below));
    list.style.setProperty('max-height', `${Math.floor(room)}px`);
    const height = Math.min(tall, room);
    // Left edges line up; only when that would run off the right of the screen do the right edges line up instead.
    const left = box.left + wide > screenW - edge ? box.right - wide : box.left;
    const top = up ? box.top - gap - height : box.bottom + gap;
    list.style.setProperty('left', `${Math.round(Math.max(edge, Math.min(left, screenW - edge - wide)))}px`);
    list.style.setProperty('top', `${Math.round(Math.max(edge, Math.min(top, screenH - edge - height)))}px`);
    list.classList.toggle('up', up);
  };
  function close(refocus) {
    if (openDd?.dd !== dd) return;
    openDd = null;
    try { list.hidePopover(); } catch { /* already gone with its page */ }
    trigger.setAttribute('aria-expanded', 'false');
    if (refocus === true) trigger.focus();
  }
  const choose = row => {
    if (!usable(row)) return;
    const changed = select.selectedIndex !== Number(row.dataset.index);
    indexOf.set.call(select, Number(row.dataset.index)); sync(); close(true);
    if (changed) { select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  const row = (option, index) => {
    const item = document.createElement('div'); item.id = `${id}-o${index}`; item.className = 'dd-option'; item.setAttribute('role', 'option'); item.dataset.index = index;
    item.setAttribute('aria-selected', String(index === select.selectedIndex)); if (option.matches(':disabled')) item.setAttribute('aria-disabled', 'true');
    item.dataset.value = option.value; const label = document.createElement('span'); label.textContent = textOf(option);
    if (option.dataset.detail) { const detail = document.createElement('small'); detail.textContent = option.dataset.detail; label.append(detail); }
    item.append(label, tick());
    return item;
  };
  // Optgroups become labelled groups; their rows keep the select's own option order.
  // A page that redraws its select with the same options must not replace the rows under a pointer: rebuild only when what they show changed.
  let drawn = '';
  const shape = () => JSON.stringify([...select.options].map(option => [option.value, textOf(option), option.dataset.detail || '', option.matches(':disabled'), option.parentNode.tagName === 'OPTGROUP' ? option.parentNode.label : '', option.index === select.selectedIndex]));
  rebuild = (force = false) => {
    const now = shape(); if (!force && now === drawn) return; drawn = now;
    const before = active, options = [...select.options], parts = [];
    for (const child of select.children) {
      if (child.tagName === 'OPTGROUP') {
        const group = document.createElement('div'), head = document.createElement('div');
        group.className = 'dd-group'; group.setAttribute('role', 'group'); head.className = 'dd-group-label'; head.id = `${id}-g${parts.length}`; head.textContent = child.label; group.setAttribute('aria-labelledby', head.id);
        group.append(head, ...[...child.children].filter(node => node.tagName === 'OPTION').map(option => row(option, options.indexOf(option))));
        parts.push(group);
      } else if (child.tagName === 'OPTION') parts.push(row(child, options.indexOf(child)));
    }
    list.replaceChildren(...parts);
    const chosen = rows().find(item => Number(item.dataset.index) === select.selectedIndex), kept = force ? null : rows()[before];
    mark(usable(kept) ? kept : usable(chosen) ? chosen : enabled()[0]);
  };
  const open = () => {
    if (select.disabled || openDd?.dd === dd) return;
    openDd?.close();
    openDd = { dd, close, place, openedAt: performance.now(), owners };
    trigger.setAttribute('aria-expanded', 'true');
    rebuild(true); list.showPopover(); place();
    list.focus({ preventScroll: true });
  };
  // Walk by the sign of the move and never land on a disabled row; at an end, look the other way.
  const step = (delta, from = active) => {
    const all = rows(), dir = Math.sign(delta) || 1, at = Math.max(0, Math.min(all.length - 1, from + delta));
    let i = at; while (i >= 0 && i < all.length && !usable(all[i])) i += dir;
    if (!usable(all[i])) { i = at; while (i >= 0 && i < all.length && !usable(all[i])) i -= dir; }
    if (usable(all[i])) mark(all[i]);
  };
  const ahead = key => {
    const now = Date.now(); typed = now - typedAt > 700 ? key : typed + key; typedAt = now;
    const all = enabled(), cycle = [...typed].every(letter => letter === typed[0]), start = all.indexOf(rows()[active]);
    const find = (prefix, from) => [...all.slice(from), ...all.slice(0, from)].find(item => item.textContent.trim().toLowerCase().startsWith(prefix));
    const hit = find(typed.toLowerCase(), cycle && typed.length > 1 ? start + 1 : Math.max(start, 0)) || (cycle && find(typed[0].toLowerCase(), start + 1));
    if (hit) mark(hit);
  };
  const printable = event => event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
  trigger.addEventListener('click', () => (openDd?.dd === dd ? close(true) : open()));
  // Keys are routed from one capture listener (below) so page shortcuts never see them. True: handled here.
  const onKey = event => {
    const { key } = event;
    if (openDd?.dd !== dd) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) { event.preventDefault(); open(); return true; }
      if (printable(event)) { event.preventDefault(); open(); ahead(key); return true; }
      return false;
    }
    if (key === 'Tab') { close(true); return false; }
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    if (key === 'ArrowDown') step(1);
    else if (key === 'ArrowUp') step(-1);
    else if (key === 'PageDown') step(8);
    else if (key === 'PageUp') step(-8);
    else if (key === 'Home') step(1, -1);
    else if (key === 'End') step(-1, rows().length);
    else if (key === 'Enter' || key === ' ') choose(rows()[active]);
    else if (printable(event)) ahead(key);
    else return false;
    event.preventDefault(); return true;
  };
  menus.set(trigger, onKey); menus.set(list, onKey);
  list.addEventListener('pointermove', event => { const item = event.target.closest('.dd-option'); if (usable(item) && event.pointerType !== 'touch') mark(item); });
  // preventDefault: inside a <label> a click on the list would otherwise be forwarded to the trigger and reopen it.
  list.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); choose(event.target.closest('.dd-option')); });
  list.addEventListener('focusout', event => { if (!dd.contains(event.relatedTarget) && event.relatedTarget !== null) close(); });
  sync();
  if (focused) trigger.focus();
}

// Page-wide, installed once. Escape goes to an open list first, wherever focus is.
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && openDd && !event.isComposing) { event.preventDefault(); event.stopImmediatePropagation(); openDd.close(true); return; }
  const key = menus.get(event.target.closest?.('.dd-trigger, .dd-list'));
  if (!key) return;
  if (key(event)) { event.stopImmediatePropagation(); event.stopPropagation(); }
}, true);
// A press on the control's own label is part of the control: the label's click toggles the list, so it must not close it first.
document.addEventListener('pointerdown', event => { if (openDd && !openDd.dd.contains(event.target) && !openDd.owners().some(label => label.contains(event.target))) openDd.close(); }, true);
addEventListener('resize', () => openDd?.close(), true);
// A panel may scroll the trigger into view as the list opens: follow it for a moment, then close on any scroll that moves the control.
document.addEventListener('scroll', event => {
  if (!openDd || !(event.target === document || event.target.contains?.(openDd.dd))) return;
  if (performance.now() - openDd.openedAt < 200) openDd.place(); else openDd.close();
}, true);
// Its dialog closing or its markup being replaced ends it.
document.addEventListener('close', event => { if (openDd && event.target.contains?.(openDd.dd)) openDd.close(); }, true);

// Enhance what is inside `node` now. The page does this on its own a moment after any change; callers that move focus into freshly drawn markup call it first.
export function enhanceIn(node) {
  if (node.nodeType !== 1 || node.closest('.dd') || !(node.firstElementChild || node.matches('select'))) return;
  if (node.matches('select')) enhance(node); else node.querySelectorAll('select').forEach(enhance);
}
export function enhanceSelects(root = document) {
  const scan = enhanceIn;
  scan(root.documentElement || root);
  new MutationObserver(records => {
    if (openDd && !openDd.dd.isConnected) openDd.close();
    for (const record of records) record.addedNodes.forEach(scan);
  }).observe(root, { childList: true, subtree: true });
}
enhanceSelects();
