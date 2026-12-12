// What a server adds to the settings page (packages/browser-ui/settings-page.js): who you are, the subtitles you added, your password, and for the head account the host.
import { coverSeed } from '../../../packages/core/client/cover-seed.js';
import { panelRow, pill, row } from '../../../packages/browser-ui/settings-page.js';
import { get, post, put, patch, del } from './http.js';
import { h, say, dialog, ask, languageSelect, languageName } from './dom.js';
import { inviteDialog } from './invite-dialog.js';
import { mnemoPanel } from './mnemo-link.js';
import { failure } from '../../../packages/core/client/playback-status.js';

const hue = name => coverSeed(name).hue;
const avatar = (name, big) => h('span', { class: `web-avatar${big ? ' big' : ''}`, style: { '--h': String(hue(name)) }, 'aria-hidden': 'true' }, name.slice(0, 1).toUpperCase());
const KIND = { full: 'Full', forced: 'Forced only', sdh: 'SDH / captions' };
const fail = error => say(error.message);

export function profileButton(session, open, offline) {
  const button = h('button', { type: 'button', class: 'web-profile', 'aria-label': `Profile: ${session.user.username}`, title: session.user.username, onclick: open }, avatar(session.user.username));
  watchAttention(button, session.user.username, offline);
  if (window.matroDesktop) button.append(h('span', { class: 'receiver-account-name' }, session.user.username));
  // The account sits left of the logo; the window buttons stay at the far end.
  document.querySelector('.window-zone .brand').before(button);
  return button;
}

// A count on the avatar for saves that are running, waiting or stopped by an error; paused ones are the viewer's own choice.
function watchAttention(button, username, offline) {
  const badge = h('span', { class: 'web-badge', 'aria-hidden': 'true', hidden: true });
  let run = 0;
  async function paint() {
    const current = ++run, records = await offline.store.list();
    if (current !== run) return;
    const count = new Set([...offline.jobs.keys(), ...records.filter(record => !record.complete && (record.state !== 'paused' || record.error)).map(record => record.id)]).size;
    badge.hidden = !count; badge.textContent = String(count);
    button.setAttribute('aria-label', count ? `Profile: ${username}. ${count} downloading or failed` : `Profile: ${username}`);
  }
  const refresh = () => { paint().catch(() => {}); };
  button.append(badge);
  offline.onChange(refresh);
  refresh();
}

export function accountSettings({ session, getState, signOut }) {
  const user = session.user;
  // Read on every build: a session that drops offline later loses the head account's half until it is back.
  const isAdmin = () => user.role === 'admin' && !session.offline;
  const state = () => getState();
  const wrap = (...nodes) => nodes;

  function you(ctx) {
    const st = state();
    const mnemo = !session.offline && st?.mnemo?.enabled ? mnemoPanel(user, st) : null;
    const done = Object.values(st?.progress || {}).filter(p => p.completed).length;
    const going = Object.values(st?.progress || {}).filter(p => !p.completed && p.position > 10 && !p.hidden).length;
    const remembered = Object.keys(st?.preferences?.tracks || {}).length;
    const stats = h('div', { class: 'web-stats' }, [[done, 'Watched'], [going, 'In progress'], [st?.items.length ?? 0, 'In the library'], [remembered, 'Remembered dub / subtitle choices']].map(([n, l]) => h('div', {}, h('strong', {}, String(n)), h('span', {}, l))));
    const signOutButton = pill('Sign out', async () => {
      if (!await ask('Sign out?', 'You will need your password to sign back in. Titles saved on this device stay here.', 'Sign out')) return;
      mnemo?.dispose(); ctx.close(); await signOut();
    });
    signOutButton.classList.add('danger');
    ctx.onClose(() => mnemo?.dispose());
    return [
      window.matroDesktop && h('div', { class: 'set-server set-own' },
        row({ label: 'Server', hint: h('span', { class: 'mono' }, location.origin) }),
        row({ label: 'Change server', hint: 'Switch to another Matro server or back to your own library.', control: pill('Change server', () => { void window.matroDesktop.chooseSource(); }) })),
      h('div', { class: 'set-who set-own' }, avatar(user.username, true), h('div', { class: 'set-who-text' }, h('p', { class: 'set-name', title: user.username }, user.username),
        h('p', { class: 'set-hint' }, isAdmin() ? 'Head account · looks after the library and everyone on it' : session.offline ? 'Offline · showing titles saved on this device' : 'Viewer · watches and adds subtitles'))),
      session.offline ? row({ label: 'Reconnect', hint: 'Go back online to see the whole library and keep your progress in step.', control: pill('Reconnect', () => { ctx.close(); document.dispatchEvent(new CustomEvent('matro:refresh')); }) })
        : row({ label: 'Activity', block: true, control: stats }),
      mnemo && row({ label: 'Mnemo', block: true, control: mnemo }),
      !session.offline && panelRow({ label: 'Password', hint: 'Other devices are signed out when you change it.', push: ctx.push, build: passwordForm, terms: ['Current password', 'New password', 'Change password'] }),
      // Leaving sits apart from the settings above it.
      h('div', { class: 'set-row set-own set-leave' }, h('div', { class: 'set-text' }, h('b', { class: 'set-label' }, 'Sign out'), h('span', { class: 'set-hint' }, 'Titles saved on this device stay here.')), h('div', { class: 'set-control' }, signOutButton))
    ];
  }

  function passwordForm() {
    const current = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Current password', required: true });
    const fresh = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'New password (8 or more characters)', required: true, minLength: 8 });
    const error = h('p', { class: 'web-error', role: 'alert' });
    return h('form', { class: 'web-form', onsubmit: async e => {
      e.preventDefault(); error.textContent = '';
      try { await post('/api/me/password', { current: current.value, password: fresh.value }); current.value = fresh.value = ''; say('Password changed. Other devices were signed out.'); } catch (err) { error.textContent = failure(err); }
    } }, h('div', { class: 'ssh-fields web-fields' }, h('label', { class: 'ssh-wide' }, 'Current password', current), h('label', { class: 'ssh-wide' }, 'New password', fresh)), error, h('div', { class: 'show-actions' }, h('button', { class: 'pill', type: 'submit' }, 'Change password')));
  }

  function subtitlesAdded() {
    const added = h('div', { class: 'sources' });
    async function load() {
      const { subtitles } = await get('/api/me/subtitles');
      added.replaceChildren(...(subtitles.length ? subtitles.map(s => h('div', { class: 'source-row web-row' }, h('span', { class: 'source-icon' }, h('span', { class: 'mono' }, s.language.toUpperCase())),
        h('div', { class: 'min' }, h('span', { class: 'source-name' }, s.name), h('span', { class: 'source-path' }, `${languageName(s.language)} · ${KIND[s.kind]} · ${s.groupTitle}${s.itemKind === 'show' ? ` S${String(s.season).padStart(2, '0')}E${String(s.episode).padStart(2, '0')}` : ''}${isAdmin() && s.addedBy ? ` · by ${s.addedBy}` : ''}`)),
        h('span'), h('div', { class: 'source-actions' }, h('button', { class: 'pill small', type: 'button', onclick: () => relabel(s) }, 'Edit'),
          h('button', { class: 'pill small danger', type: 'button', 'aria-label': `Delete ${s.name}`, onclick: async () => { if (confirm(`Delete the subtitles "${s.name}" for everyone?`)) { try { await del(`/api/subtitles/${s.id}`); load(); } catch (e) { fail(e); } } } }, 'Delete'))))
        : [h('p', { class: 'muted' }, 'Subtitles you add from the player show up here, where you can rename or remove them.')]));
    }
    function relabel(s) {
      const name = h('input', { name: 'name', value: s.name, maxLength: 60, required: true }), language = languageSelect(s.language);
      const kind = h('select', { name: 'kind' }, Object.entries(KIND).map(([v, l]) => h('option', { value: v, selected: v === s.kind }, l)));
      const box = dialog('Edit subtitle label', h('form', { onsubmit: async e => { e.preventDefault(); try { await patch(`/api/subtitles/${s.id}`, { name: name.value, language: language.value, kind: kind.value }); box.close(true); load(); } catch (err) { fail(err); } } },
        h('div', { class: 'ssh-fields web-fields' }, h('label', { class: 'ssh-wide' }, 'Name shown to everyone', name), h('label', {}, 'Language', language), h('label', {}, 'Type', kind)), h('div', { class: 'show-actions' }, h('button', { class: 'pill primary', type: 'submit' }, 'Save'))));
    }
    load().catch(fail);
    return added;
  }
  const playback = ctx => session.offline ? null : panelRow({ label: 'Subtitles you added', hint: 'Rename or remove the subtitle files you added from the player.', push: ctx.push, build: subtitlesAdded, terms: ['Edit subtitle label', 'Delete'] });

  // The head account's half: who is watching, the subtitle search key, the people and their invites.
  function people() {
    const list = h('div', { class: 'sources' }), invites = h('div', { class: 'sources' });
    const when = ms => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    async function loadPeople() {
      const { users } = await get('/api/admin/users');
      list.replaceChildren(...users.map(u => h('div', { class: 'source-row web-row' }, avatar(u.username), h('div', { class: 'min' }, h('span', { class: 'source-name' }, u.username),
        h('span', { class: 'source-path' }, u.role === 'admin' ? 'Head account' : `Viewer${u.lastWatched ? ` · last watched ${new Date(u.lastWatched).toLocaleDateString()}` : ''} · ${u.subtitles} subtitle file${u.subtitles === 1 ? '' : 's'} added`)), h('span'),
        u.role === 'admin' ? h('span') : h('div', { class: 'source-actions' }, h('button', { class: 'pill small', type: 'button', onclick: () => reset(u) }, 'Reset password'),
          h('button', { class: 'pill small danger', type: 'button', onclick: async () => { if (confirm(`Remove ${u.username}? Their watch history and settings go too. Subtitles they added stay.`)) { try { await del(`/api/admin/users/${u.id}`); loadPeople(); } catch (e) { fail(e); } } } }, 'Remove')))));
    }
    function reset(u) {
      const input = h('input', { type: 'text', autocomplete: 'off', placeholder: 'New password (8 or more characters)', required: true, minLength: 8 });
      const box = dialog(`Reset password for ${u.username}`, h('form', { onsubmit: async e => { e.preventDefault(); try { await patch(`/api/admin/users/${u.id}`, { password: input.value }); box.close(true); say(`${u.username} was signed out everywhere. Give them the new password.`); } catch (err) { fail(err); } } },
        h('div', { class: 'ssh-fields web-fields' }, h('label', { class: 'ssh-wide' }, 'New password', input)), h('div', { class: 'show-actions' }, h('button', { class: 'pill primary', type: 'submit' }, 'Set password'))));
    }
    async function loadInvites() {
      const { invites: all } = await get('/api/admin/invites');
      invites.replaceChildren(...all.map(i => h('div', { class: 'source-row web-row' }, h('span', { class: 'source-icon' }, h('span', { class: 'mono' }, i.status === 'used' ? '✓' : i.status === 'expired' ? '–' : '●')),
        h('div', { class: 'min' }, h('span', { class: 'source-name' }, i.status === 'used' ? `Used by ${i.usedBy || 'a removed account'}` : i.status === 'expired' ? 'Expired' : 'Waiting to be used'),
          h('span', { class: 'source-path' }, i.status === 'used' ? `Joined ${when(i.usedAt)}` : `Created ${when(i.created)} · ${i.status === 'expired' ? 'ended' : 'valid until'} ${when(i.expires)}`)), h('span'),
        i.status === 'waiting' ? h('div', { class: 'source-actions' }, h('button', { class: 'pill small', type: 'button', onclick: async () => { try { await del(`/api/admin/invites/${i.id}`); loadInvites(); } catch (e) { fail(e); } } }, 'Revoke')) : h('span'))));
    }
    async function invite() {
      let made; try { made = await post('/api/admin/invites', { days: 7 }); } catch (err) { fail(err); return; }
      loadInvites(); inviteDialog(made);
    }
    loadPeople().catch(fail); loadInvites().catch(fail);
    return [h('p', { class: 'set-hint' }, 'Viewers keep their own progress and choices and can add subtitles. Only you can add or remove films and shows. To add someone, create a one-time invite code and send it to them: they sign up with it and pick their own password.'),
      list, h('h3', { class: 'web-sub' }, 'Invites'), invites, h('div', { class: 'show-actions' }, h('button', { class: 'pill primary', type: 'button', onclick: invite }, 'Create invite code'))];
  }
  function nowPlaying() {
    const activity = h('div', { role: 'status' });
    async function load() {
      const { playing, preparation } = await get('/api/admin/activity');
      activity.replaceChildren(
        h('p', { class: 'set-status' }, `${preparation.active}/${preparation.capacity} preparing · ${(preparation.bytes / 1024 ** 2).toFixed(1)} MiB playback cache`),
        ...(playing.length ? playing.map(entry => h('div', { class: 'source-row web-row' },
          h('div', { class: 'min' }, h('span', { class: 'source-name' }, entry.episode ? `${entry.groupTitle} · S${entry.season}E${entry.episode} · ${entry.title}` : entry.title),
            h('span', { class: 'source-path' }, [entry.username, entry.mode, entry.encoder, entry.buffering ? 'Buffering' : null].filter(Boolean).join(' · '))))) : [h('p', { class: 'set-status' }, 'No active server streams.')]));
    }
    const refresh = () => load().catch(error => { activity.textContent = failure(error); });
    void refresh();
    return row({ label: 'Now playing', hint: 'Who is streaming from this server right now.', block: true, control: h('div', { class: 'set-stack wide' }, activity, pill('Refresh activity', refresh)) });
  }
  function openSubtitles() {
    const status = h('p', { class: 'set-status', role: 'status' });
    const key = h('input', { type: 'password', required: true, 'aria-label': 'OpenSubtitles API key', maxLength: 200, autocomplete: 'off' });
    const off = h('button', { class: 'pill', type: 'button', hidden: true, onclick: () => configure('') }, 'Turn off');
    const show = ({ enabled }) => { off.hidden = !enabled; status.textContent = `Search is ${enabled ? 'on' : 'off'}. A search sends the title and language to OpenSubtitles.`; };
    async function configure(value) {
      try { show(await put('/api/admin/subtitle-search', { key: value }, { accountId: user.id })); key.value = ''; }
      catch (error) { status.textContent = failure(error); }
    }
    get('/api/subtitle-search').then(show).catch(fail);
    return row({ label: 'OpenSubtitles', hint: 'Lets viewers search subtitles from the player.', block: true, control: h('form', { class: 'set-stack wide', onsubmit: event => { event.preventDefault(); void configure(key.value); } },
      status, h('label', { class: 'search-field small' }, key), h('div', { class: 'show-actions' }, h('button', { class: 'pill primary', type: 'submit' }, 'Save API key'), off)) });
  }
  // The sign-in page's poster wall is visible to anyone who can reach the server, so the head account can turn it off.
  function signinWall() {
    const control = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-label': 'Show library on the sign-in page', 'aria-checked': 'false', disabled: true,
      onclick: async () => {
        control.disabled = true;
        try { show(await put('/api/admin/signin-catalogue', { enabled: control.getAttribute('aria-checked') !== 'true' }, { accountId: user.id })); } catch (error) { fail(error); }
        control.disabled = false;
      } });
    const show = ({ enabled }) => { control.classList.toggle('on', enabled); control.setAttribute('aria-checked', String(enabled)); };
    get('/api/admin/signin-catalogue').then(value => { show(value); control.disabled = false; }).catch(() => { control.hidden = true; });
    return row({ label: 'Show library on the sign-in page', hint: 'Anyone who opens this server sees posters and details of up to 60 titles.', control });
  }
  const host = ctx => !isAdmin() ? [] : wrap(nowPlaying(), signinWall(), openSubtitles(), ctx.downloadsRow(), panelRow({ label: 'People and invites', hint: 'Accounts, password resets and one-time invite codes.', push: ctx.push, build: people, terms: ['Invites', 'Create invite code', 'Reset password', 'Revoke', 'Remove'] }));

  return { get admin() { return isAdmin(); }, you, playback, host };
}
