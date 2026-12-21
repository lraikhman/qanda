// Small shared helpers for every page. Text always goes in as text nodes, never as HTML.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (k) => {
    if (k == null || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  };
  kids.forEach(add);
  return el;
}

export class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

/** JSON call. On 401 from the admin API the person is sent to the sign-in page. */
/**
 * Respondent sign-in (the emailed code) is a bearer session kept in localStorage per link, so a reload or a new tab stays signed in
 * for its lifetime. It is sent as a header because respondent pages deliberately use no cookies.
 */
const sessionKey = (path) => { const m = /^\/api\/r\/([^/]+)/.exec(path) || /^\/r\/([^/]+)/.exec(path); return m ? 'qa_s:' + m[1].slice(0, 20) : null; };
export function getRespondentSession(path) {
  const k = sessionKey(path); if (!k) return '';
  try { const v = JSON.parse(localStorage.getItem(k) || 'null'); if (v && v.exp > Date.now()) return v.s; localStorage.removeItem(k); } catch { /* ignore */ }
  return '';
}
export function setRespondentSession(path, s, hours) { const k = sessionKey(path); if (k) try { localStorage.setItem(k, JSON.stringify({ s, exp: Date.now() + hours * 3600_000 - 60_000 })); } catch { /* storage blocked */ } }
export function clearRespondentSession(path) { const k = sessionKey(path); if (k) try { localStorage.removeItem(k); } catch { /* ignore */ } }

export async function api(method, path, body, { raw = false } = {}) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  // Respondents have no cookies, so the D1 bookmark (what the database looked like after their last read or write) travels in a header.
  const respondent = path.startsWith('/api/r/');
  if (respondent) {
    try { const b = sessionStorage.getItem('qa_bookmark'); if (b) opt.headers['x-d1-bookmark'] = b; } catch { /* storage blocked: fine */ }
    const s = getRespondentSession(path); if (s) opt.headers['x-qa-session'] = s;
  }
  if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(path, opt); } catch { throw new ApiError(0, 'Could not reach the server. Check your connection.'); }
  if (respondent) { const b = res.headers.get('x-d1-bookmark'); if (b) { try { sessionStorage.setItem('qa_bookmark', b); } catch { /* storage blocked: fine */ } } }
  if (res.status === 401 && path.startsWith('/api/admin/')) { location.href = '/admin/login'; throw new ApiError(401, 'Signed out'); }
  if (raw) return res;
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `Request failed (${res.status})`, data && data.code);
  return data;
}

export const pad = (n) => String(n).padStart(2, '0');
export function fmtDate(iso) {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}
export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function parseDmy(s) {
  const t = String(s || '').trim();
  if (!t) return { iso: '' };
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (!m) return { error: 'Use dd/mm/yyyy' };
  const [d, mo, y] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return { error: 'That date does not exist' };
  return { iso: `${y}-${pad(mo)}-${pad(d)}` };
}
export function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

/** A native date field: the browser's own picker, shown in the visitor's regional format (dd/mm/yyyy for Australia). get() returns ISO yyyy-mm-dd, '' for empty, or null when what was typed is not a complete date. */
export function dateField(id, iso = '') {
  const input = h('input', { type: 'date', id, value: iso || '' });
  return {
    el: input, input,
    get() { return input.validity.badInput ? null : input.value; },
    error() { return input.validity.badInput ? 'That is not a complete date' : ''; },
  };
}

export function setColorMode(m) {
  try { localStorage.setItem('qaColorMode', m); } catch { /* private mode: applies for this page only */ }
  dispatchEvent(new CustomEvent('qa-colormode', { detail: m }));
}
export function themeSelect() {
  let cur = 'device'; try { cur = localStorage.getItem('qaColorMode') || 'device'; } catch { /* ignore */ }
  const s = h('select', { 'aria-label': 'Colour mode' },
    h('option', { value: 'device', selected: cur === 'device' }, 'Auto (device)'), h('option', { value: 'light', selected: cur === 'light' }, 'Light'), h('option', { value: 'dark', selected: cur === 'dark' }, 'Dark'));
  s.addEventListener('change', () => setColorMode(s.value));
  return s;
}

/** Horizontal bars, no library. entries: [[name, value, label?]] */
export function renderBars(container, entries, cls, max) {
  container.replaceChildren();
  if (!entries.length) { container.append(h('p', { class: 'muted' }, 'Nothing to show.')); return; }
  const top = max ?? Math.max(1, ...entries.map((e) => e[1]));
  for (const [name, value, label] of entries) {
    const fill = h('div', { class: 'bar-fill' + (cls ? ' ' + cls : '') });
    fill.style.width = (value > 0 ? Math.max(2, Math.round((value / top) * 100)) : 0) + '%';
    container.append(h('div', { class: 'bar-row' },
      h('div', { class: 'bar-label' }, h('span', { class: 'name' }, name), h('span', { class: 'val' }, label ?? String(value))),
      h('div', { class: 'bar-track' }, fill)));
  }
}

// ---- kebab (row action) menu, positioned from the button's own rectangle ----
function closeMenus() { document.querySelectorAll('.kebab-menu').forEach((m) => m.remove()); }
document.addEventListener('click', (e) => { if (!e.target.closest('.kebab-btn') && !e.target.closest('.kebab-menu')) closeMenus(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });

/** items: [{label, onclick, danger?}] or 'sep' */
export function kebab(items, label = 'Actions') {
  const btn = h('button', { type: 'button', class: 'kebab-btn', 'aria-label': label, 'aria-haspopup': 'true' }, '\u22ee');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const had = document.querySelector('.kebab-menu');
    closeMenus();
    if (had && had.dataset.owner === btn.dataset.id) return;
    btn.dataset.id ||= Math.random().toString(36).slice(2);
    const menu = h('div', { class: 'kebab-menu', role: 'menu', 'data-owner': btn.dataset.id },
      items.map((it) => it === 'sep' ? h('div', { class: 'kebab-sep' }) :
        h('button', { type: 'button', role: 'menuitem', class: 'kebab-item' + (it.danger ? ' kebab-danger' : ''), onclick: () => { closeMenus(); it.onclick(); } }, it.label)));
    document.body.append(menu);
    const margin = 8;
    menu.style.top = '0px'; menu.style.left = '0px';
    const b = btn.getBoundingClientRect(), m = menu.getBoundingClientRect();
    const below = innerHeight - b.bottom, above = b.top;
    const up = below < m.height + margin && above > below;
    let top = up ? b.top - m.height - 4 : b.bottom + 4;
    top = Math.max(margin, Math.min(top, innerHeight - m.height - margin));
    let left = b.right - m.width;
    left = Math.max(margin, Math.min(left, innerWidth - m.width - margin));
    menu.style.top = top + 'px'; menu.style.left = left + 'px';
  });
  return h('div', { class: 'kebab-cell' }, btn);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export function errorBanner(msg, kind = 'error') {
  return h('div', { class: 'status-banner status-banner-' + kind, role: kind === 'error' ? 'alert' : 'status' }, msg);
}

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

/** Hamburger for the top bar below 980px. */
export function wireNav(toggle, panel) {
  toggle.addEventListener('click', () => { const o = panel.classList.toggle('open'); toggle.setAttribute('aria-expanded', o ? 'true' : 'false'); });
  panel.addEventListener('click', (e) => { if (e.target.closest('a')) { panel.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); } });
}

// ------------------------------------------------------------------ Cloudflare Turnstile (bot check)
let turnstileScript;
/** Show the Turnstile widget in `box`. Resolves to { reset }. The script comes from challenges.cloudflare.com, the only outside origin the CSP allows. */
export function turnstile(box, siteKey, { onToken, onExpire } = {}) {
  turnstileScript ||= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true; s.onload = ok;
    s.onerror = () => { turnstileScript = null; no(new Error('Could not load the Cloudflare check. Check your connection or any content blocker, then reload.')); };
    document.head.append(s);
  });
  return turnstileScript.then(() => {
    const id = window.turnstile.render(box, {
      sitekey: siteKey, theme: 'auto',
      callback: (t) => onToken && onToken(t),
      'expired-callback': () => onExpire && onExpire(),
      'error-callback': () => { onExpire && onExpire(); },
    });
    return { reset: () => window.turnstile.reset(id), remove: () => window.turnstile.remove(id) };
  });
}

// ------------------------------------------------------------------ signed-in person: avatar + menu
/** Break-glass is always "BA". Otherwise first letter of the first and last word of the name, else of the email. */
export function initialsOf(me) {
  if (me.breakglass) return 'BA';
  const words = String(me.name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return String(me.email || '?').replace(/@.*/, '').slice(0, 2).toUpperCase();
}

/** Round avatar button (profile photo if there is one, else initials) with a menu: appearance and sign out. */
export function avatarMenu(me, { onSignOut }) {
  const photo = typeof me.photo === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(me.photo) ? me.photo : '';
  const face = photo ? h('img', { src: photo, alt: '', width: 40, height: 40 }) : h('span', { 'aria-hidden': 'true' }, initialsOf(me));
  const label = me.breakglass ? 'Break-glass account' : (me.name || me.email);
  const btn = h('button', { class: 'avatar-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Account menu for ${label}` }, face);
  let cur = 'device'; try { cur = localStorage.getItem('qaColorMode') || 'device'; } catch { /* ignore */ }
  const modes = [['device', 'Auto (device)'], ['light', 'Light'], ['dark', 'Dark']];
  const modeBtns = modes.map(([v, text]) => h('button', { class: 'avatar-item', type: 'button', role: 'menuitemradio', 'aria-checked': String(cur === v), onclick: () => {
    cur = v; setColorMode(v); modeBtns.forEach((b, i) => b.setAttribute('aria-checked', String(modes[i][0] === v)));
  } }, h('span', { class: 'tick', 'aria-hidden': 'true' }, ''), text));
  const out = h('button', { class: 'avatar-item', type: 'button', role: 'menuitem', onclick: () => { close(); onSignOut(); } }, h('span', { class: 'tick', 'aria-hidden': 'true' }, ''), 'Sign out');
  const menu = h('div', { class: 'avatar-menu', role: 'menu', hidden: true, 'aria-label': 'Account' },
    h('div', { class: 'avatar-who' }, h('strong', null, me.breakglass ? 'Break-glass account' : (me.name || me.email)), me.breakglass ? h('span', null, 'Emergency access, ends after one hour') : (me.name ? h('span', null, me.email) : null)),
    h('div', { class: 'avatar-sep' }), h('div', { class: 'avatar-group' }, 'Appearance'), modeBtns, h('div', { class: 'avatar-sep' }), out);
  const items = () => [...menu.querySelectorAll('button')];
  function open() { menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); items()[0].focus(); }
  function close(refocus) { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (refocus) btn.focus(); }
  btn.addEventListener('click', () => (menu.hidden ? open() : close(true)));
  menu.addEventListener('keydown', (e) => {
    const list = items(), i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    else if (e.key === 'Tab') close();
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) close(); });
  return h('div', { class: 'avatar' }, btn, menu);
}

/** Organisation name, product name and logo come from Settings > General. The logo is already the right image (/brand/logo); this sets the words. */
export async function applyBrand() {
  try {
    const b = await (await fetch('/brand.json', { cache: 'no-cache' })).json();
    document.querySelectorAll('.brand img').forEach((i) => { i.alt = b.name; if (b.custom) i.src = '/brand/logo?v=' + encodeURIComponent(b.v); });
    document.querySelectorAll('[data-product]').forEach((e) => { e.textContent = b.product; });
    document.querySelectorAll('[data-org]').forEach((e) => { e.textContent = b.name; });
    const t = document.title.split(':'); document.title = (t.length > 1 ? t[0] + ': ' : '') + b.name + ' ' + b.product;
    return b;
  } catch { return null; }
}

/** Open the client-style preview of a questionnaire definition in a new tab. The definition goes through localStorage; nothing is sent to the server. */
export function openPreview(def) {
  try { localStorage.setItem('qa-preview', JSON.stringify(def)); } catch { return false; }
  window.open('/admin/preview', '_blank');
  return true;
}
