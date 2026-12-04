// The one-time invite code, shown once: as text, as a link, and as a QR a phone can scan.
import { copyText, dialog, h, qrTile, selectText } from './dom.js';
import { qrCode } from '../../../packages/core/client/qr.js';

export function inviteDialog(made) {
  const link = `${location.origin}/#/join/${made.code}`;
  // The phone app and a camera app both read the query form; the copied link keeps the shorter hash form.
  const scan = `${location.origin}/?invite=${made.code}`;
  const copyCode = h('button', { class: 'pill', type: 'button' }, 'Copy code'), copyLink = h('button', { class: 'pill primary', type: 'button' }, 'Copy invite link');
  const codeText = h('p', { class: 'web-code mono', title: 'Click to select', onclick: e => selectText(e.currentTarget) }, made.code), linkText = h('p', { class: 'dim wrap small web-link', title: 'Click to select', onclick: e => selectText(e.currentTarget) }, link);
  const feedback = h('p', { class: 'web-status', role: 'status' });
  let box;
  // If the browser refuses to copy, the text is selected instead so Ctrl+C finishes the job.
  const copy = (text, button, label, shown) => async () => { const ok = await copyText(text, box.el); if (ok) { feedback.textContent = `${label} copied.`; button.textContent = 'Copied'; setTimeout(() => { button.textContent = button === copyCode ? 'Copy code' : 'Copy invite link'; }, 2000); } else { selectText(shown); feedback.textContent = 'Copying was blocked here. It is selected: press Ctrl+C (⌘C on a Mac).'; } };
  copyCode.onclick = copy(made.code, copyCode, 'Code', codeText); copyLink.onclick = copy(link, copyLink, 'Link', linkText);
  box = dialog('Invite code', h('div', {}, h('p', { class: 'muted' }, `Send this to the person you are inviting. It works once and stops working on ${new Date(made.expires).toLocaleDateString()}. They choose their own username and password, so you never see their password. This is the only time the code is shown.`),
    codeText, linkText, h('div', { class: 'show-actions' }, copyLink, copyCode), feedback,
    h('figure', { class: 'qr-block' }, qrTile(qrCode(scan)), h('figcaption', { class: 'dim small wrap' }, `Scan with Matro on a phone. It connects to ${location.origin}.`))));
  copyLink.focus();
}
