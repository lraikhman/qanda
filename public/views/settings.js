import { h, api, errorBanner, fmtDateTime, kebab, copyText, turnstile } from '../lib.js';
import { QAModal } from '../modal.js';
import { state, refreshSettings } from '../state.js';
import { enrolView } from './enrol.js';

const TABS = [['sso', 'Microsoft sign-in'], ['email', 'Email (SES)'], ['admins', 'Admins'], ['turnstile', 'Bot check'], ['security', 'Security'], ['general', 'General']];

function field(id, label, input, hint) {
  return h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('p', { class: 'hint' }, hint) : null);
}
const text = (id, value = '', extra = {}) => h('input', { type: 'text', id, value, autocomplete: 'off', spellcheck: 'false', ...extra });

export async function settingsView(tab) {
  const s = await refreshSettings(api);
  if (!TABS.some(([k]) => k === tab)) tab = 'email';
  const body = h('div');
  const nav = h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([k, label]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': k === tab ? 'true' : 'false', onclick: () => { location.hash = '#/settings/' + k; } }, label)));
  body.append(await ({ sso: ssoPanel, email: emailPanel, admins: adminsPanel, turnstile: turnstilePanel, security: securityPanel, general: generalPanel }[tab])(s));
  return h('div', null, h('div', { class: 'page-head' }, h('h1', null, 'Settings'), h('p', { class: 'muted' }, 'Everything here is kept in the database. Secrets are encrypted and can be replaced but never read back.')), nav, body);
}

// ------------------------------------------------------------------ Microsoft sign-in
function ssoPanel(s) {
  const sso = s.sso;
  const tenant = text('tenant', sso.tenantId, { placeholder: '00000000-0000-0000-0000-000000000000' });
  const client = text('client', sso.clientId, { placeholder: '00000000-0000-0000-0000-000000000000' });
  const secret = h('input', { type: 'password', id: 'secret', autocomplete: 'new-password', placeholder: sso.hasSecret ? 'Saved. Leave blank to keep it.' : '' });
  const out = h('div');
  const redirect = h('input', { type: 'text', id: 'redir', readonly: true, value: sso.redirectUri });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); out.replaceChildren();
    try {
      await api('PUT', '/api/admin/settings/sso', { tenantId: tenant.value, clientId: client.value, clientSecret: secret.value });
      secret.value = '';
      await refreshSettings(api);
      out.replaceChildren(errorBanner('Saved. Now test it: you will be sent to Microsoft and back.', 'ok'), h('a', { class: 'btn btn-accent', href: '/auth/login' }, 'Test sign-in'));
    } catch (err) { out.replaceChildren(errorBanner(err.message)); }
  } },
    field('tenant', 'Directory (tenant) ID', tenant), field('client', 'Application (client) ID', client),
    field('secret', 'Client secret value', secret, 'The secret value, not the secret ID.'),
    out, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Save sign-in settings'));
  return h('div', { class: 'stack' },
    h('div', { class: 'panel section-panel' },
      h('div', { class: 'row between' }, h('h2', null, 'Microsoft Entra app'), h('span', { class: 'badge ' + (sso.configured ? 'badge-positive' : 'badge-pending') }, sso.configured ? 'Configured' : 'Not set up')),
      h('ol', null,
        h('li', null, 'In the Entra admin centre: App registrations, New registration. Supported account types: this organisational directory only.'),
        h('li', null, 'Add a Web redirect URI exactly as below.'),
        h('li', null, 'Certificates & secrets: create a client secret and paste its value here.'),
        h('li', null, 'Only people on the Admins tab can get in, even if Microsoft signs them in.')),
      h('div', { class: 'field' }, h('label', { for: 'redir' }, 'Redirect URI'),
        h('div', { class: 'link-box' }, redirect, h('button', { class: 'btn btn-outline', type: 'button', onclick: async (e) => { await copyText(redirect.value); e.target.textContent = 'Copied'; } }, 'Copy'))),
      form),
    s.me.breakglass ? errorBanner('Add yourself on the Admins tab first, then test Microsoft sign-in here. After that, sign out of break-glass and use Microsoft.', 'info') : null);
}

// ------------------------------------------------------------------ Email (SES)
function emailPanel(s) {
  const e = s.email;
  const region = text('region', e.region, { placeholder: 'ap-southeast-2' });
  const keyId = text('keyid', e.accessKeyId, { placeholder: 'AKIA…' });
  const secret = h('input', { type: 'password', id: 'sk', autocomplete: 'new-password', placeholder: e.hasSecret ? 'Saved. Leave blank to keep it.' : '' });
  const from = h('input', { type: 'email', id: 'from', value: e.fromAddress, placeholder: 'questionnaires@yourdomain.com.au' });
  const fromName = text('fromname', e.fromName, { placeholder: 'Example Co' });
  const reply = h('input', { type: 'email', id: 'reply', value: e.replyTo });
  const cfgSet = text('cfgset', e.configSet);
  const out = h('div');
  const to = h('input', { type: 'email', id: 'testto', value: state.me.email });
  const test = h('button', { class: 'btn btn-accent', type: 'button', disabled: !e.configured, onclick: async (ev) => {
    out.replaceChildren(); ev.target.disabled = true;
    try { const r = await api('POST', '/api/admin/settings/email/test', { to: to.value }); out.replaceChildren(errorBanner(`Test email sent to ${r.to}. Check the inbox.`, 'ok')); }
    catch (err) { out.replaceChildren(errorBanner(err.message)); }
    ev.target.disabled = false;
  } }, 'Send test email');
  const form = h('form', { onsubmit: async (ev) => {
    ev.preventDefault(); out.replaceChildren();
    try {
      await api('PUT', '/api/admin/settings/email', { region: region.value, accessKeyId: keyId.value, secretAccessKey: secret.value, fromAddress: from.value, fromName: fromName.value, replyTo: reply.value, configSet: cfgSet.value });
      secret.value = ''; await refreshSettings(api); test.disabled = false;
      out.replaceChildren(errorBanner('Saved. Send a test email to check it.', 'ok'));
    } catch (err) { out.replaceChildren(errorBanner(err.message)); }
  } },
    h('div', { class: 'field-row' }, field('region', 'AWS region', region), field('from', 'From address', from)),
    h('div', { class: 'field-row' }, field('keyid', 'Access key ID', keyId), field('sk', 'Secret access key', secret)),
    h('div', { class: 'field-row' }, field('fromname', 'From name (optional)', fromName), field('reply', 'Reply-to (optional)', reply)),
    field('cfgset', 'Configuration set (optional)', cfgSet),
    h('button', { class: 'btn btn-gold', type: 'submit' }, 'Save email settings'));
  return h('div', { class: 'stack' },
    h('div', { class: 'panel section-panel' },
      h('div', { class: 'row between' }, h('h2', null, 'Amazon SES'), h('span', { class: 'badge ' + (e.configured ? 'badge-positive' : 'badge-pending') }, e.configured ? 'Configured' : 'Not set up')),
      h('p', { class: 'muted' }, 'Invitations and submission notices are sent through SES using an IAM user that is allowed ses:SendEmail.'),
      form),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Send a test'), field('testto', 'Send to', to), out, test));
}

// ------------------------------------------------------------------ Admins
async function adminsPanel() {
  const wrap = h('div', { class: 'stack' });
  async function paint() {
    const { users } = await api('GET', '/api/admin/users');
    const name = text('uname'); const mail = h('input', { type: 'email', id: 'umail' });
    const out = h('div');
    const add = h('form', { onsubmit: async (ev) => {
      ev.preventDefault(); out.replaceChildren();
      try { await api('POST', '/api/admin/users', { name: name.value, email: mail.value }); await paint(); }
      catch (err) { out.replaceChildren(errorBanner(err.message)); }
    } }, h('div', { class: 'field-row' }, field('uname', 'Name', name), field('umail', 'Work email', mail)), out, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Add admin'));
    const rows = users.map((u) => h('tr', null,
      h('td', null, h('strong', null, u.name || u.email), h('div', { class: 'muted' }, u.name ? u.email : '')),
      h('td', { 'data-label': 'Status' }, h('span', { class: 'badge ' + (u.active ? 'badge-positive' : '') }, u.active ? 'Active' : 'Off')),
      h('td', { 'data-label': 'Last sign-in' }, u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'Never'),
      h('td', { class: 'kebab-cell' }, kebab([
        { label: u.active ? 'Switch off' : 'Switch on', onclick: async () => { try { await api('PATCH', '/api/admin/users/' + u.id, { active: !u.active }); await paint(); } catch (e) { await QAModal.alert('Could not change access', e.message); } } },
        'sep',
        { label: 'Remove', danger: true, onclick: async () => {
          if (!(await QAModal.confirm('Remove ' + u.email + '?', 'They will be signed out and lose access. Assessments they created are kept.', { confirmLabel: 'Remove', danger: true }))) return;
          try { await api('DELETE', '/api/admin/users/' + u.id); await paint(); } catch (e) { await QAModal.alert('Could not remove', e.message); }
        } },
      ]).firstChild)));
    wrap.replaceChildren(
      h('div', { class: 'panel section-panel' }, h('h2', null, 'People allowed in'),
        h('div', { class: 'stack-table table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Person'), h('th', null, 'Status'), h('th', null, 'Last sign-in'), h('th', null, ''))), h('tbody', null, rows)))),
      h('div', { class: 'panel section-panel' }, h('h2', null, 'Add an admin'), add));
  }
  await paint();
  return wrap;
}

// ------------------------------------------------------------------ General
function generalPanel(s) {
  const url = h('input', { type: 'url', id: 'pub', value: s.app.publicUrl, placeholder: 'https://qanda.example.com.au' });
  const out = h('div');
  const brand = s.brand;
  const bname = text('bname', brand.name, { placeholder: 'Your Company' });
  const bprod = text('bprod', brand.product, { placeholder: 'Q&A' });
  let logoData = null; // null = leave as is, 'default' = go back to the built-in logo, else a data URL
  const preview = h('img', { class: 'brand-preview', alt: 'Logo preview', src: '/brand/logo?v=' + encodeURIComponent(brand.v), height: 30 });
  const bout = h('div');
  const file = h('input', { type: 'file', id: 'blogo', accept: 'image/png,image/jpeg', class: 'hidden' });
  file.addEventListener('change', () => {
    bout.replaceChildren(); const f = file.files[0]; if (!f) return;
    if (f.size > 150 * 1024) { bout.replaceChildren(errorBanner('That file is over 150 KB. Use a smaller PNG or JPEG.')); file.value = ''; return; }
    const r = new FileReader();
    r.onload = () => { logoData = String(r.result); preview.src = logoData; };
    r.readAsDataURL(f);
  });
  const bar = h('div', { class: 'brand-bar' }, preview);
  return h('div', { class: 'stack' },
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Branding'),
      h('p', { class: 'muted' }, 'The name and logo shown in the header, on the sign-in and client pages, in the report and in emails. Use a logo that reads on a dark navy background (PNG or JPEG, up to 150 KB).'),
      h('form', { onsubmit: async (e) => {
        e.preventDefault(); bout.replaceChildren();
        try {
          await api('PUT', '/api/admin/settings/brand', { name: bname.value, product: bprod.value, ...(logoData ? { logo: logoData } : {}) });
          await refreshSettings(api); bout.replaceChildren(errorBanner('Saved. Reload the page to see it in the header.', 'ok'));
        } catch (err) { bout.replaceChildren(errorBanner(err.message)); }
      } },
        h('div', { class: 'field' }, h('label', null, 'Logo'), bar,
          h('div', { class: 'row' },
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => file.click() }, 'Upload logo'),
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { logoData = 'default'; file.value = ''; preview.src = '/img/default-logo.png'; } }, 'Use the default logo'), file)),
        h('div', { class: 'field-row' }, field('bname', 'Organisation name', bname), field('bprod', 'Product name', bprod)),
        bout, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Save branding'))),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Public address'),
      h('form', { onsubmit: async (e) => {
        e.preventDefault(); out.replaceChildren();
        try { await api('PUT', '/api/admin/settings/app', { publicUrl: url.value }); out.replaceChildren(errorBanner('Saved.', 'ok')); }
        catch (err) { out.replaceChildren(errorBanner(err.message)); }
      } },
        field('pub', 'Address used in email links', url, 'Leave blank to use the address you are on now. Set it if clients should use a custom domain.'),
        out, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Save'))));
}

// ------------------------------------------------------------------ Bot check (Cloudflare Turnstile)
function turnstilePanel(s) {
  const t = s.turnstile;
  const site = text('tssite', t.siteKey, { placeholder: '0x4AAAAAAA…' });
  const secret = h('input', { type: 'password', id: 'tssecret', autocomplete: 'new-password', placeholder: t.hasSecret ? 'Saved. Leave blank to keep it.' : '' });
  const onAdmin = h('input', { type: 'checkbox', id: 'tsadmin', checked: t.admin });
  const onRespond = h('input', { type: 'checkbox', id: 'tsrespond', checked: t.respond });
  const out = h('div'), box = h('div', { class: 'ts-box' });
  let token = null, widget = null;
  const check = h('button', { class: 'btn btn-accent', type: 'button', onclick: async () => {
    out.replaceChildren(); token = null;
    if (widget) { widget.remove(); widget = null; box.replaceChildren(); }
    if (!site.value.trim()) { out.replaceChildren(errorBanner('Enter the site key first.')); return; }
    try { widget = await turnstile(box, site.value.trim(), { onToken: (x) => { token = x; out.replaceChildren(errorBanner('Check passed. Now save.', 'ok')); }, onExpire: () => { token = null; } }); }
    catch (e) { out.replaceChildren(errorBanner(e.message)); }
  } }, 'Run the check');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); out.replaceChildren();
    try {
      await api('PUT', '/api/admin/settings/turnstile', { siteKey: site.value, secretKey: secret.value, admin: onAdmin.checked, respond: onRespond.checked, token });
      secret.value = ''; token = null; await refreshSettings(api);
      out.replaceChildren(errorBanner('Saved.', 'ok'));
    } catch (err) { out.replaceChildren(errorBanner(err.message)); if (widget) widget.reset(); token = null; }
  } },
    field('tssite', 'Site key', site, 'Public. From Cloudflare dashboard > Turnstile > your widget. The widget must allow this site\'s hostname.'),
    field('tssecret', 'Secret key', secret, 'Private. Stored encrypted; it can be replaced but never read back.'),
    h('div', { class: 'checkbox-field' }, onAdmin, h('label', { for: 'tsadmin' }, 'Protect the Microsoft sign-in button')),
    h('div', { class: 'checkbox-field' }, onRespond, h('label', { for: 'tsrespond' }, 'Protect Submit on the client form')),
    h('p', { class: 'hint' }, 'To switch either on, run the check below with these keys first. That proves the keys work before anybody depends on them. The break-glass sign-in is never behind the bot check, so a wrong key cannot lock you out.'),
    box, out,
    h('div', { class: 'row' }, check, h('button', { class: 'btn btn-gold', type: 'submit' }, 'Save bot check settings')));
  return h('div', { class: 'stack' },
    h('div', { class: 'panel section-panel' },
      h('div', { class: 'row between' }, h('h2', null, 'Cloudflare Turnstile'), h('span', { class: 'badge ' + (t.admin || t.respond ? 'badge-positive' : 'badge-pending') }, t.admin || t.respond ? 'On' : 'Off')),
      h('p', { class: 'muted' }, 'A privacy-friendly bot check. The Worker verifies every token with Cloudflare before it acts, and refuses if Cloudflare cannot be reached.'),
      form),
    t.siteKey ? h('div', { class: 'panel section-panel' }, h('h2', null, 'Remove'), h('p', { class: 'muted' }, 'Deletes both keys and switches the bot check off everywhere.'),
      h('button', { class: 'btn btn-danger', type: 'button', onclick: async () => {
        if (!(await QAModal.confirm('Remove the bot check?', 'Both keys are deleted and the check is switched off.', { confirmLabel: 'Remove', danger: true }))) return;
        try { await api('DELETE', '/api/admin/settings/turnstile'); await refreshSettings(api); location.hash = '#/settings/turnstile'; location.reload(); } catch (e) { await QAModal.alert('Could not remove', e.message); }
      } }, 'Remove bot check')) : null);
}

// ------------------------------------------------------------------ Security
async function securityPanel() {
  const sec = await api('GET', '/api/admin/security');
  const bgSlot = h('div');
  const replaceAuth = (slot) => h('button', { class: 'btn btn-outline', type: 'button', onclick: () => slot.replaceChildren(enrolView({ firstTime: false, onDone: () => location.reload(), onCancel: () => slot.replaceChildren() })) }, 'Replace authenticator and recovery keys');
  const bg = sec.breakglass, c = sec.connection;
  const row = (what, how, status, kind) => h('tr', null, h('td', null, h('strong', null, what)), h('td', { 'data-label': 'How' }, how), h('td', { 'data-label': 'Post-quantum' }, h('span', { class: 'badge ' + kind }, status)));
  return h('div', { class: 'stack' },
    h('div', { class: 'panel section-panel' },
      h('div', { class: 'row between' }, h('h2', null, 'This connection'), h('span', { class: 'badge ' + (c.postQuantum ? 'badge-positive' : 'badge-pending') }, c.postQuantum ? 'Post-quantum key exchange' : 'Classical key exchange')),
      h('p', null, 'Your browser and Cloudflare agreed ', h('strong', { class: 'code' }, c.keyExchange), ' over ', h('strong', null, c.tlsVersion), '.'),
      h('p', { class: 'muted' }, c.postQuantum ? 'X25519MLKEM768 is the hybrid of classical X25519 and ML-KEM-768, so recorded traffic cannot be read later by a quantum computer.' : 'Your browser did not offer the post-quantum hybrid (X25519MLKEM768). Current Chrome, Edge, Firefox and Safari do. Nothing is broken; this connection just has no post-quantum protection.')),
    h('div', { class: 'panel section-panel' },
      h('div', { class: 'row between' }, h('h2', null, 'Break-glass account'), h('span', { class: 'badge ' + (bg.configured ? 'badge-positive' : 'badge-pending') }, bg.configured ? 'Set up' : 'Not set up')),
      bg.configured
        ? h('ul', null,
          h('li', null, 'Username: ', h('strong', { class: 'code' }, bg.username), '.'),
          h('li', null, bg.enrolled ? 'Authenticator registered ' + fmtDateTime(bg.enrolledAt) + '.' : 'Authenticator not registered yet. It is registered the first time someone signs in with the username and password.'),
          h('li', null, 'Created ', fmtDateTime(bg.createdAt), '. ', bg.lastUsedAt ? 'Last used ' + fmtDateTime(bg.lastUsedAt) + '.' : 'Never used.'),
          bg.enrolled ? h('li', null, `${bg.recoveryKeysLeft} of 10 recovery keys left.`) : null,
          bg.locked ? h('li', null, 'Locked after too many wrong attempts. It unlocks by itself after 15 minutes.') : null)
        : h('p', { class: 'muted' }, 'Run npm run setup (it asks) to create it.'),
      h('p', { class: 'hint' }, 'Username and password, plus a 6-digit authenticator code (or a single-use recovery key). A new password comes from npm run setup -- --new-breakglass.'),
      bg.configured && bg.enrolled ? (state.me.breakglass ? replaceAuth(bgSlot) : h('p', { class: 'hint' }, 'To replace the authenticator or make new recovery keys, sign in with the break-glass account and come back here.')) : null,
      bgSlot),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'What is and is not post-quantum'),
      h('p', { class: 'muted' }, 'Post-quantum means safe against a future quantum computer. Only some links can be made so from here.'),
      h('div', { class: 'stack-table table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Part'), h('th', null, 'How it is protected'), h('th', null, 'Status'))),
        h('tbody', null,
          row('Browser to Cloudflare', 'TLS 1.3 with X25519MLKEM768 whenever the browser offers it. Cloudflare turns this on by default.', 'Yes, if the browser supports it', 'badge-positive'),
          row('Signatures on that link (the certificate)', 'Classical today. Cloudflare says post-quantum certificates are still being developed.', 'Not yet', 'badge-pending'),
          row('Worker to D1', 'Cloudflare\'s internal network. Cloudflare reports most connections migrated, with a few left.', 'Mostly', 'badge-info'),
          row('Worker to Microsoft and to SES', 'Cloudflare offers hybrid post-quantum key exchange on outbound connections; it applies only if Microsoft and AWS accept it.', 'Depends on them', 'badge-info'),
          row('Data at rest in D1', 'Secrets: AES-256-GCM. Tokens and recovery keys: SHA-256. These symmetric and hash primitives are not broken by known quantum attacks at these sizes.', 'Yes', 'badge-positive'),
          row('Session cookies, respondent links', '256-bit random values, kept only as SHA-256.', 'Yes', 'badge-positive'),
          row('Authenticator codes', 'HMAC-SHA1 (RFC 6238), a symmetric construction.', 'Yes', 'badge-positive'),
          row('Microsoft sign-in tokens', 'Signed by Microsoft with RSA (RS256). This app only verifies them and cannot choose the algorithm.', 'No, set by Microsoft', 'badge-negative'),
          row('Amazon SES requests', 'Signed with HMAC-SHA256 (SigV4), symmetric. The transport depends on AWS.', 'Signature yes, transport depends on AWS', 'badge-info')))),
      h('p', { class: 'hint' }, 'On a custom domain, also keep TLS 1.3 on (SSL/TLS > Edge Certificates) and leave Automatic key exchange on (SSL/TLS > Overview). workers.dev addresses use Cloudflare\'s own settings.')));
}
