// The page scroller hides its native bar so no gutter cuts the page off at the right edge. This thumb floats over the page
// instead: it shows while scrolling or under the pointer, and drags. The shell is re-rendered often, so it is looked up each time.
export function wireOverlayScroll(selector = '.shell') {
  const rail = Object.assign(document.createElement('div'), { className: 'scroll-rail' }), thumb = rail.appendChild(Object.assign(document.createElement('div'), { className: 'scroll-thumb' }));
  rail.setAttribute('aria-hidden', 'true'); document.body.append(rail);
  let hideTimer = 0, drag = null;
  const place = () => {
    const sc = document.querySelector(selector), ratio = sc ? sc.clientHeight / sc.scrollHeight : 1;
    rail.hidden = ratio >= 1; if (rail.hidden) return null;
    const room = rail.clientHeight, size = Math.max(32, room * ratio);
    thumb.style.height = `${size}px`; thumb.style.transform = `translateY(${sc.scrollTop / (sc.scrollHeight - sc.clientHeight) * (room - size)}px)`;
    return { sc, room: room - size };
  };
  const wake = () => {
    place(); rail.classList.add('on'); clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (!drag && !rail.matches(':hover')) rail.classList.remove('on'); }, 900);
  };
  document.addEventListener('scroll', event => { if (event.target.matches?.(selector)) wake(); }, { capture: true, passive: true });
  rail.addEventListener('pointerenter', wake); rail.addEventListener('pointerleave', wake);
  rail.addEventListener('pointerdown', event => {
    const at = place(); if (!at) return;
    event.preventDefault();
    if (event.target === rail) return at.sc.scrollBy({ top: (event.clientY < thumb.getBoundingClientRect().top ? -.9 : .9) * at.sc.clientHeight, behavior: 'smooth' });
    drag = { ...at, y: event.clientY, top: at.sc.scrollTop }; thumb.setPointerCapture(event.pointerId); rail.classList.add('drag');
  });
  thumb.addEventListener('pointermove', event => { if (drag) drag.sc.scrollTop = drag.top + (event.clientY - drag.y) * (drag.sc.scrollHeight - drag.sc.clientHeight) / drag.room; });
  thumb.addEventListener('pointerup', () => { drag = null; rail.classList.remove('drag'); wake(); });
}
