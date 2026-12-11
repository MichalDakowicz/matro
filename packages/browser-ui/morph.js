// In-place re-rendering for panels that redraw often (player menus, Up next): `patchInner` brings an element's children in
// line with new markup and keeps every node that can stay, so a change moves a check or a label without rebuilding the
// panel. No entrance animation replays, and scroll, focus and hover survive. Children with an id or a data-key are matched
// by it, so an insert or a removal never hands one row's node (or focus) to another; the rest are matched in order.
const keyOf = node => node.nodeType === 1 ? node.id || node.getAttribute('data-key') || null : null;

export function morph(node, next) {
  if (node.nodeType !== next.nodeType || node.nodeName !== next.nodeName || keyOf(node) !== keyOf(next)) { node.replaceWith(next); return; }
  if (node.nodeType !== 1) { if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue; return; }
  for (const { name } of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  // A field the viewer is using keeps what they typed or dragged.
  if (node.tagName === 'INPUT' && node !== document.activeElement) { if (node.type === 'checkbox') node.checked = next.hasAttribute('checked'); else node.value = next.getAttribute('value') ?? ''; }
  morphChildren(node, next);
}

function morphChildren(node, next) {
  const old = [...node.childNodes], keyed = new Map(), loose = [];
  for (const child of old) { const key = keyOf(child); if (!key) loose.push(child); else if (!keyed.has(key)) keyed.set(key, child); }
  const used = new Set();
  [...next.childNodes].forEach((child, index) => {
    const key = keyOf(child);
    let match = key ? keyed.get(key) : loose.find(candidate => !used.has(candidate));
    if (match) used.add(match);
    const at = node.childNodes[index] || null;
    if (!match) { node.insertBefore(child, at); return; }
    if (key) keyed.delete(key);
    if (match !== at) node.insertBefore(match, at);
    morph(match, child);
  });
  // Unmatched old nodes go, including a second node that repeated a key (the first one wins).
  for (const child of old) if (child.parentNode === node && !used.has(child)) child.remove();
}

export function patchInner(element, html) { const next = element.cloneNode(false); next.innerHTML = html; morphChildren(element, next); }
