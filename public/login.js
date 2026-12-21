import { h, api, errorBanner, turnstile, applyBrand } from './lib.js';

applyBrand();

const card = document.getElementById('card');
const params = new URLSearchParams(location.search);

async function main() {
  let st;
  try { st = await api('GET', '/auth/status'); } catch (e) { card.replaceChildren(errorBanner(e.message)); return; }
  const kids = [h('p', { class: 'login-tag' }, 'Admin sign-in. Authorised staff only.')];
  if (params.get('error')) kids.push(errorBanner(params.get('error')));
  if (st.ssoConfigured) kids.push(microsoft(st.turnstileSiteKey));
  else kids.push(h('div', { class: 'status-banner status-banner-warn' }, 'Microsoft sign-in has not been set up yet.'));
  if (st.breakglassAvailable) {
    if (st.ssoConfigured) kids.push(h('div', { class: 'login-or' }, h('span', null, 'or')));
    kids.push(h('div', { class: 'login-alt' }, h('button', { class: 'login-link', type: 'button', onclick: () => card.replaceChildren(...breakglass()) }, 'Sign in with the break-glass account instead')));
  }
  card.replaceChildren(...kids);
}

/** A plain link when there is no bot check; with Turnstile on, the button waits for the check and starts sign-in with a POST. */
function microsoft(siteKey) {
  if (!siteKey) return h('a', { class: 'btn btn-gold', href: '/auth/login' }, 'Sign in with Microsoft');
  let token = null, widget = null;
  const msg = h('div');
  const box = h('div', { class: 'ts-box' });
  const btn = h('button', { class: 'btn btn-gold', type: 'button', disabled: true, onclick: async () => {
    btn.disabled = true; msg.replaceChildren();
    try { const r = await api('POST', '/auth/login', { turnstile: token }); location.href = r.url; }
    catch (err) { msg.replaceChildren(errorBanner(err.message)); token = null; widget && widget.reset(); }
  } }, 'Sign in with Microsoft');
  setTimeout(() => turnstile(box, siteKey, { onToken: (t) => { token = t; btn.disabled = false; }, onExpire: () => { token = null; btn.disabled = true; } })
    .then((w) => { widget = w; }).catch((e) => msg.replaceChildren(errorBanner(e.message))), 0);
  return h('div', null, box, msg, btn);
}

function breakglass() {
  const user = h('input', { type: 'text', id: 'bguser', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
  const pw = h('input', { type: 'password', id: 'bgpw', autocomplete: 'current-password', spellcheck: 'false' });
  const code = h('input', { type: 'text', id: 'bgcode', autocomplete: 'one-time-code', inputmode: 'text', spellcheck: 'false' });
  const msg = h('div');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); msg.replaceChildren();
    try { const r = await api('POST', '/auth/breakglass', { username: user.value, password: pw.value, code: code.value }); location.href = r.enrol ? '/admin' : '/admin#/settings/sso'; }
    catch (err) { msg.replaceChildren(errorBanner(err.message)); code.value = ''; }
  } },
    h('div', { class: 'field' }, h('label', { for: 'bguser' }, 'Username'), user),
    h('div', { class: 'field' }, h('label', { for: 'bgpw' }, 'Password'), pw),
    h('div', { class: 'field' }, h('label', { for: 'bgcode' }, 'Authenticator code'), code, h('p', { class: 'hint' }, 'The 6-digit code from Microsoft Authenticator or Google Authenticator, or one recovery key (each works once). First time here? Leave it blank: you will register the app next.')),
    msg,
    h('div', { class: 'row login-actions' }, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Sign in'), h('button', { class: 'btn btn-ghost', type: 'button', onclick: main }, 'Back')));
  return [h('h1', { class: 'login-h1' }, 'Break-glass sign-in'), h('p', { class: 'login-tag' }, 'For emergencies and first-time setup, when Microsoft sign-in is not working or not configured yet. Every use is logged and the admins are emailed.'), form];
}

main();
