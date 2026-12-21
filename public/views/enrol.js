import { h, api, errorBanner, copyText } from '../lib.js';

/** Paint the QR the server drew (rows of 0/1) on a canvas: white background with a quiet zone, so any phone camera can read it in either theme. */
function qrCanvas(qr) {
  const margin = 4, cell = Math.max(3, Math.floor(224 / (qr.size + margin * 2)));
  const px = (qr.size + margin * 2) * cell;
  const c = h('canvas', { width: px, height: px, class: 'qr', role: 'img', 'aria-label': 'QR code for your authenticator app' });
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, px, px);
  g.fillStyle = '#000000';
  qr.rows.forEach((row, y) => { for (let x = 0; x < qr.size; x++) if (row[x] === '1') g.fillRect((x + margin) * cell, (y + margin) * cell, cell, cell); });
  return c;
}

const groups = (s) => s.match(/.{1,4}/g).join(' ');

/**
 * Register the break-glass authenticator. `firstTime`: the first sign-in (no password needed, the session already proved it).
 * Otherwise it replaces the existing one and asks for the password again. Calls onDone() when the person has saved the recovery keys.
 */
export function enrolView({ firstTime, onDone, onCancel }) {
  const root = h('div', { class: 'panel section-panel enrol' });
  const out = h('div');

  function ask() {
    const pw = h('input', { type: 'password', id: 'enpw', autocomplete: 'off', spellcheck: 'false' });
    const form = h('form', { onsubmit: (e) => { e.preventDefault(); begin(pw.value); } },
      h('p', { class: 'muted' }, 'This replaces the current authenticator and all recovery keys. Anything already registered stops working once you confirm. Enter the break-glass password to continue.'),
      h('div', { class: 'field' }, h('label', { for: 'enpw' }, 'Break-glass password'), pw), out,
      h('div', { class: 'row' }, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Continue'), onCancel ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: onCancel }, 'Cancel') : null));
    root.replaceChildren(h('h2', null, 'Replace the authenticator'), form);
    pw.focus();
  }

  async function begin(password) {
    out.replaceChildren();
    try { show(await api('POST', '/api/admin/breakglass/enrol/start', firstTime ? {} : { password })); }
    catch (e) { out.replaceChildren(errorBanner(e.message)); }
  }

  function show(r) {
    const code = h('input', { type: 'text', id: 'encode', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, class: 'otp-input', placeholder: '000 000', 'aria-label': '6-digit code' });
    const msg = h('div');
    const go = h('button', { class: 'btn btn-gold', type: 'button', onclick: confirm }, 'Confirm and continue');
    async function confirm() {
      msg.replaceChildren(); go.disabled = true;
      try { keys((await api('POST', '/api/admin/breakglass/enrol/confirm', { code: code.value })).recoveryKeys); }
      catch (e) { msg.replaceChildren(errorBanner(e.message)); go.disabled = false; code.select(); }
    }
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirm(); });
    root.replaceChildren(
      h('h2', null, firstTime ? 'Set up your authenticator' : 'New authenticator'),
      h('ol', null,
        h('li', null, 'Open Microsoft Authenticator or Google Authenticator on your phone and add an account (the + button), then scan this code.'),
        h('li', null, 'Enter the 6-digit code the app shows to prove it is working.')),
      h('div', { class: 'enrol-grid' },
        h('div', null, qrCanvas(r.qr)),
        h('div', null,
          h('p', { class: 'muted' }, 'Cannot scan? Enter this key in the app instead (time-based, 6 digits):'),
          h('p', null, h('strong', { class: 'code secret' }, groups(r.secret))),
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async (e) => { await copyText(r.secret); e.target.textContent = 'Copied'; } }, 'Copy key'),
            h('a', { class: 'btn btn-outline btn-sm', href: r.otpauth }, 'Open in app on this device')))),
      h('div', { class: 'field' }, h('label', { for: 'encode' }, '6-digit code from the app'), code), msg,
      h('div', { class: 'row' }, go, onCancel ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: onCancel }, 'Cancel') : null));
    code.focus();
  }

  function keys(list) {
    const text = list.join('\n');
    const saved = h('input', { type: 'checkbox', id: 'ensaved' });
    const done = h('button', { class: 'btn btn-gold', type: 'button', disabled: true, onclick: onDone }, 'Continue');
    saved.addEventListener('change', () => { done.disabled = !saved.checked; });
    root.replaceChildren(
      h('h2', null, 'Your recovery keys'),
      errorBanner('Shown once. If you lose your phone, each key signs you in once in place of the 6-digit code. Store them somewhere safe, such as a password manager, not on this computer.', 'warn'),
      h('ul', { class: 'keys code' }, list.map((k) => h('li', null, k))),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async (e) => { await copyText(text); e.target.textContent = 'Copied'; } }, 'Copy all')),
      h('div', { class: 'checkbox-field' }, saved, h('label', { for: 'ensaved' }, 'I have saved these recovery keys')),
      h('div', { class: 'row' }, done));
  }

  if (firstTime) { root.replaceChildren(h('p', { class: 'empty' }, 'Preparing…')); begin(); } else ask();
  return root;
}
