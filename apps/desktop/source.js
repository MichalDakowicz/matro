const form = document.querySelector('#source-form'), address = document.querySelector('#address'), status = document.querySelector('#status'), connect = document.querySelector('#connect'), local = document.querySelector('#local');
const forgetDialog = document.querySelector('#forget');
const failure = error => error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
async function run(action) {
  connect.disabled = local.disabled = true; status.textContent = 'Connecting…';
  try { await action(); } catch (error) { status.textContent = failure(error); }
  finally { connect.disabled = local.disabled = false; }
}
form.addEventListener('submit', event => { event.preventDefault(); void run(() => window.matroSource.connect(address.value)); });
local.addEventListener('click', () => { void run(() => window.matroSource.local()); });

let forgetting = '';
document.querySelector('#forget-cancel').addEventListener('click', () => forgetDialog.close());
document.querySelector('#forget-confirm').addEventListener('click', async () => {
  forgetDialog.close();
  try { await window.matroSource.forget(forgetting); await refresh(); }
  catch (error) { status.textContent = failure(error); }
});

function serverRow({ url, active }) {
  const item = document.createElement('li'), label = document.createElement('label'), radio = document.createElement('input');
  radio.type = 'radio'; radio.name = 'server'; radio.checked = active;
  // Click, not change: arrowing through the list must not switch servers.
  radio.addEventListener('click', event => { if (active) return; event.preventDefault(); address.value = url; void run(() => window.matroSource.connect(url)); });
  label.append(radio, url); item.append(label);
  if (!active) {
    const forget = document.createElement('button'); forget.type = 'button'; forget.textContent = '×';
    forget.setAttribute('aria-label', `Forget ${url}`);
    forget.addEventListener('click', () => { forgetting = url; document.querySelector('#forget-title').textContent = `Forget ${url}?`; forgetDialog.showModal(); });
    item.append(forget);
  }
  return item;
}

async function refresh() {
  const state = await window.matroSource.state();
  address.value = state.url || ''; status.textContent = state.message || '';
  document.querySelector('#current').textContent = state.active ? `Using server: ${state.url}` : 'Using the local library on this PC.';
  if (state.requests) {
    document.querySelector('h1').textContent = 'Movie requests';
    document.querySelector('#hint').textContent = 'Open your server’s movie requests in a separate Matro window.';
    connect.textContent = 'Open movie requests';
  }
  local.hidden = state.requests || !state.active;
  document.querySelector('#servers').replaceChildren(...state.servers.map(serverRow));
  document.querySelector('#saved').hidden = state.requests || !state.servers.length;
  const scan = document.querySelector('#scan');
  scan.hidden = state.requests || !state.qr;
  if (state.qr) {
    const { size, path } = state.qr, qr = document.querySelector('#qr');
    qr.setAttribute('viewBox', `-3 -3 ${size + 6} ${size + 6}`);
    qr.querySelector('path').setAttribute('d', path);
    document.querySelector('#scan-address').textContent = new URL(state.url).origin;
  }
  address.focus();
}
void refresh();
