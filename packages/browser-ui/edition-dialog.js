// "Which edition?": the same list dialog as "Which one?", one row per version of a title. Resolves with the picked item, or null.
import { editionDetail, editionNames } from '../core/client/editions.js';

export function askEdition({ editions, title, esc, icon, resumeAt = () => '' }) {
  if (document.getElementById('edition-dialog')) return Promise.resolve(null);
  const trigger = document.activeElement;
  const names = editionNames(editions), dialog = document.createElement('dialog');
  dialog.id = 'edition-dialog'; dialog.className = 'match-dialog'; dialog.setAttribute('aria-labelledby', 'edition-title');
  dialog.innerHTML = `<div class="section-heading"><h2 id="edition-title">Which edition?</h2><button class="icon-button" data-edition-close aria-label="Close">×</button></div>
    <div class="match-results"><p class="match-note">${esc(title)} has more than one edition. Matro plays this one next time; change it with Edition on the title page.</p>
    ${editions.map((item, index) => `<button class="match-row edition-row" data-edition-index="${index}">${icon('play')}<span class="min"><strong>${esc(names.get(item.id))}</strong><small>${esc([editionDetail(item), resumeAt(item)].filter(Boolean).join(' · '))}</small></span></button>`).join('')}</div>`;
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      resolve(dialog.returnValue === '' ? null : editions[Number(dialog.returnValue)]);
    }, { once: true });
    dialog.addEventListener('click', event => {
      const row = event.target.closest('[data-edition-index]');
      if (row) dialog.close(row.dataset.editionIndex);
      else if (event.target.closest('[data-edition-close]') || event.target === dialog) dialog.close('');
    });
    document.body.append(dialog); dialog.showModal();
  });
}
