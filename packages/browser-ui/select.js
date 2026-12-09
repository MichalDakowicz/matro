// The one dropdown. Every native <select> that lands in the page gets a button and a glass listbox in its place. The
// <select> stays in the DOM, hidden, as the source of truth, so `.value`, `change` events and form submits keep working
// and no caller has to know about this file. Add `data-native` to a select to leave it alone.
const valueOf = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const wrapped = new WeakSet();
let serial = 0, openMenu = null;
const menus = new WeakMap();
const svg = (tag, attrs) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); return node; };
const chevron = () => { const s = svg('svg', { viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'dd-chev', 'aria-hidden': 'true' }); s.append(svg('path', { d: 'M5 8l5 5 5-5' })); return s; };
const tick = () => { const s = svg('svg', { viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'dd-tick', 'aria-hidden': 'true' }); s.append(svg('path', { d: 'M4.5 10.5l3.5 3.5 7.5-8' })); return s; };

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

  const name = () => {
    if (select.getAttribute('aria-label')) return select.getAttribute('aria-label');
    const label = select.labels?.[0]; if (!label) return '';
    const copy = label.cloneNode(true); copy.querySelectorAll('.dd, svg').forEach(node => node.remove());
    return copy.textContent.replace(/\s+/g, ' ').trim();
  };
  const selectedText = () => select.options[select.selectedIndex]?.textContent.trim() || '';
  const sync = () => {
    const label = name(), shown = selectedText();
    text.textContent = shown; text.classList.toggle('empty', !shown);
    trigger.disabled = select.disabled; dd.hidden = select.hidden;
    trigger.setAttribute('aria-label', label ? `${label}: ${shown}` : shown); list.setAttribute('aria-label', label);
  };
  Object.defineProperty(select, 'value', { configurable: true, get() { return valueOf.get.call(this); }, set(next) { valueOf.set.call(this, next); sync(); } });
  new MutationObserver(sync).observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'aria-label', 'label'] });
  select.addEventListener('change', sync);
  select.focus = options => trigger.focus(options); // callers that put focus back on a control reach the visible one
  sync();
  if (focused) trigger.focus();

  let active = -1, typed = '', typedAt = 0, openedAt = 0;
  const rows = () => [...list.children];
  const enabled = () => rows().filter(row => row.getAttribute('aria-disabled') !== 'true');
  const mark = row => {
    rows().forEach(other => other.classList.toggle('active', other === row));
    if (!row) return list.removeAttribute('aria-activedescendant');
    active = rows().indexOf(row); list.setAttribute('aria-activedescendant', row.id);
    // Scroll the list itself; scrollIntoView would also move the panels around it.
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 6;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 6;
  };
  const place = () => {
    // The list lines up with what the eye sees as the control: a labelled pill (Sort · Title) counts whole, not just its value button.
    const box = (dd.closest('.select-pill') || trigger).getBoundingClientRect(), edge = 8, gap = 6;
    list.style.setProperty('min-width', `${Math.round(box.width)}px`);
    list.style.setProperty('max-height', 'none');
    const wide = list.offsetWidth, tall = list.offsetHeight;
    const below = innerHeight - box.bottom - gap - edge, above = box.top - gap - edge, up = tall > below && above > below;
    const room = Math.max(140, up ? above : below);
    list.style.setProperty('max-height', `${Math.floor(room)}px`);
    const height = Math.min(tall, room);
    // Left edges line up; only when that would run off the right of the screen do the right edges line up instead.
    const left = box.left + wide > innerWidth - edge ? box.right - wide : box.left;
    list.style.setProperty('left', `${Math.round(Math.max(edge, left))}px`);
    list.style.setProperty('top', `${Math.round(up ? box.top - gap - height : box.bottom + gap)}px`);
    list.classList.toggle('up', up);
  };
  const close = refocus => {
    if (openMenu !== close) return;
    openMenu = null; list.hidePopover(); trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); removeEventListener('resize', close, true); document.removeEventListener('scroll', scrolled, true);
    if (refocus === true) trigger.focus();
  };
  const outside = event => { if (!dd.contains(event.target)) close(); };
  const scrolled = event => { if (performance.now() - openedAt > 200 && (event.target === document || event.target.contains?.(dd))) close(); }; // a panel may scroll the trigger into view as the list opens
  const choose = row => {
    if (!row || row.getAttribute('aria-disabled') === 'true') return;
    const changed = select.selectedIndex !== Number(row.dataset.index);
    select.selectedIndex = Number(row.dataset.index); sync(); close(true);
    if (changed) { select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  const open = () => {
    if (select.disabled || openMenu === close) return;
    openMenu?.();
    list.replaceChildren(...[...select.options].map((option, index) => {
      const row = document.createElement('div'); row.id = `${id}-o${index}`; row.className = 'dd-option'; row.setAttribute('role', 'option'); row.dataset.index = index;
      row.setAttribute('aria-selected', String(index === select.selectedIndex)); if (option.disabled) row.setAttribute('aria-disabled', 'true');
      row.dataset.value = option.value; const label = document.createElement('span'); label.textContent = option.textContent.trim(); row.append(label, tick());
      return row;
    }));
    openMenu = close; openedAt = performance.now(); trigger.setAttribute('aria-expanded', 'true');
    list.showPopover(); place();
    document.addEventListener('pointerdown', outside, true); addEventListener('resize', close, true); document.addEventListener('scroll', scrolled, true);
    mark(rows()[select.selectedIndex] || enabled()[0]); list.focus({ preventScroll: true });
  };
  const step = (delta, from = active) => { const all = rows(), at = Math.max(0, Math.min(all.length - 1, from + delta)); let i = at; while (all[i]?.getAttribute('aria-disabled') === 'true') i += delta || 1; mark(all[i] || all[at]); };
  const ahead = key => {
    const now = Date.now(); typed = now - typedAt > 700 ? key : typed + key; typedAt = now;
    const all = enabled(), cycle = [...typed].every(letter => letter === typed[0]), start = all.indexOf(rows()[active]);
    const find = (prefix, from) => [...all.slice(from), ...all.slice(0, from)].find(row => row.textContent.trim().toLowerCase().startsWith(prefix));
    const hit = find(typed.toLowerCase(), cycle && typed.length > 1 ? start + 1 : Math.max(start, 0)) || (cycle && find(typed[0].toLowerCase(), start + 1));
    if (hit) mark(hit);
  };
  const printable = event => event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
  trigger.addEventListener('click', () => (openMenu === close ? close(true) : open()));
  // Keys are routed from one capture listener (below) so page shortcuts never see them. True: handled here.
  const onKey = event => {
    const { key } = event;
    if (openMenu !== close) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) { event.preventDefault(); open(); return true; }
      if (printable(event)) { open(); ahead(key); return true; }
      return false;
    }
    if (key === 'Tab') { close(true); return false; }
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    if (key === 'Escape') close(true);
    else if (key === 'ArrowDown') step(1);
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
  list.addEventListener('pointermove', event => { const row = event.target.closest('.dd-option'); if (row && event.pointerType !== 'touch' && row.getAttribute('aria-disabled') !== 'true') mark(row); });
  // preventDefault: inside a <label> a click on the list would otherwise be forwarded to the trigger and reopen it.
  list.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); choose(event.target.closest('.dd-option')); });
  list.addEventListener('focusout', event => { if (!dd.contains(event.relatedTarget) && event.relatedTarget !== null) close(); });
}

document.addEventListener('keydown', event => {
  const key = menus.get(event.target.closest?.('.dd-trigger, .dd-list'));
  if (!key) return;
  if (key(event)) { event.stopImmediatePropagation(); event.stopPropagation(); }
}, true);

export function enhanceSelects(root = document) {
  const scan = node => { if (node.nodeType !== 1) return; if (node.matches('select')) enhance(node); node.querySelectorAll?.('select').forEach(enhance); };
  scan(root.documentElement || root);
  new MutationObserver(records => { for (const record of records) record.addedNodes.forEach(scan); }).observe(root, { childList: true, subtree: true });
}
enhanceSelects();
