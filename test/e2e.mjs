import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sampleTemplate } from './sample-template.mjs';

const BASE = 'http://localhost:8787', MOCK = 'http://localhost:8799';
const TENANT = '11111111-2222-3333-4444-555555555555', CLIENT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const QIDS = sampleTemplate().sections.filter((s) => s.kind === 'questions').flatMap((s) => s.questions.map((q) => q.id));
let passed = 0;
const ok = (name) => { passed++; console.log('  ok  ' + name); };

class Jar {
  constructor() { this.c = {}; }
  store(res) { for (const sc of res.headers.getSetCookie?.() ?? []) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0/i.test(sc) || v === '') delete this.c[k]; else this.c[k] = v; } }
  header() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); }
}
// Respondent links ask for an emailed code. Most tests just want to be signed in, so sign in once per link and reuse the session.
const rsess = new Map();
async function codeFor(tok) {
  const before = (await mock('/__mails')).length;
  const r = await fetch(BASE + `/api/r/${tok}/code`, { method: 'POST' });
  assert.equal(r.status, 200, 'code requested');
  const m = (await mock('/__mails')).slice(before).find((x) => /is your sign-in code/.test(x.subject));
  assert.ok(m, 'code email arrived');
  return { code: /^(\d{6}) is/.exec(m.subject)[1], mail: m };
}
async function ensureSession(tok) {
  if (rsess.has(tok)) return rsess.get(tok);
  const g = await fetch(BASE + '/api/r/' + tok); const gd = g.status === 200 ? await g.json() : null;
  let s = '';
  if (gd && gd.needsCode) {
    const { code } = await codeFor(tok);
    const v = await fetch(BASE + `/api/r/${tok}/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    assert.equal(v.status, 200, 'code accepted'); s = (await v.json()).session;
  }
  rsess.set(tok, s); return s;
}
async function call(jar, method, path, body, { origin = true, headers = {}, noSession = false } = {}) {
  const h = { ...headers };
  const rm = /^\/api\/r\/([A-Za-z0-9_-]{43})(?:\/|$)/.exec(path);
  if (rm && !noSession && !h['x-qa-session']) { const s = await ensureSession(rm[1]); if (s) h['x-qa-session'] = s; }
  if (jar.header()) h.cookie = jar.header();
  if (origin && method !== 'GET') h.origin = BASE;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  jar.store(res);
  return res;
}
const json = async (res) => { try { return await res.json(); } catch { return null; } };
const mock = async (p, body) => (await fetch(MOCK + p, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined })).json();

/** Follow the sign-in redirects by hand: /auth/login -> mock authorize -> /auth/callback. Returns the final response. */
async function ssoLogin(jar) {
  let res = await call(jar, 'GET', '/auth/login');
  assert.equal(res.status, 302);
  const dest = res.headers.get('location');
  assert.ok(dest.startsWith(MOCK), 'goes to Microsoft: ' + dest);
  assert.match(dest, /code_challenge_method=S256/);
  const mres = await fetch(dest, { redirect: 'manual' });
  const back = new URL(mres.headers.get('location'));
  return call(jar, 'GET', back.pathname + back.search);
}

const admin = new Jar();
const BG = JSON.parse(readFileSync(new URL('../.wrangler/e2e-state/bg.json', import.meta.url), 'utf8'));
const b32 = (s) => { let bits = 0, acc = 0; const out = []; for (const ch of s) { acc = (acc << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch); bits += 5; if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); } } return Buffer.from(out); };
const totp = (secret, offset = 0) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset)); const h = createHmac('sha1', b32(secret)).update(c).digest(); const o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0'); };

console.log('before sign-in');
{
  let r = await call(new Jar(), 'GET', '/admin');
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/admin/login'); ok('/admin redirects to the sign-in page');
  r = await call(new Jar(), 'GET', '/api/admin/settings');
  assert.equal(r.status, 401); ok('admin API refuses an unauthenticated call');
  r = await call(new Jar(), 'GET', '/admin/login');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-security-policy'), /script-src 'self'/); assert.equal(r.headers.get('referrer-policy'), 'no-referrer'); ok('sign-in page loads with strict headers');
  r = await call(new Jar(), 'GET', '/auth/login');
  assert.equal(r.status, 302); assert.match(r.headers.get('location'), /\/admin\/login\?error=/); ok('SSO login before configuration explains itself');
  const st = await json(await call(new Jar(), 'GET', '/auth/status'));
  assert.deepEqual(st, { ssoConfigured: false, breakglassAvailable: true, turnstileSiteKey: null }); ok('status: SSO not configured; break-glass available; no bot check; no setup token any more');
}

console.log('break-glass first sign-in');
{
  const bgIn = (jar, body, o = {}) => call(jar, 'POST', '/auth/breakglass', body, o);
  let r = await bgIn(new Jar(), { username: BG.username, password: BG.password }, { origin: false });
  assert.equal(r.status, 403); ok('cross-site POST refused (no Origin)');
  r = await call(new Jar(), 'POST', '/auth/bootstrap', { token: 'anything', email: 'admin@example.test', name: 'x' }); assert.equal(r.status, 404); ok('there is no setup token route any more');
  r = await bgIn(new Jar(), { username: 'nobody', password: BG.password }); assert.equal(r.status, 403); assert.equal((await json(r)).error, 'Those details are not right.'); ok('right password, wrong username: refused');
  r = await bgIn(new Jar(), { username: BG.username, password: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' }); assert.equal(r.status, 403); ok('right username, wrong password: refused, same message');
  r = await bgIn(admin, { username: ' ' + BG.username.toUpperCase() + ' ', password: BG.password.toLowerCase().replace(/-/g, ' ') });
  assert.equal(r.status, 200); const j = await json(r); assert.equal(j.enrol, true); assert.ok(admin.c.qa_session); ok('username + password (typed loosely) open a first-time session');
  assert.match(r.headers.get('set-cookie'), /HttpOnly/); assert.match(r.headers.get('set-cookie'), /SameSite=Lax/); ok('session cookie is HttpOnly and SameSite');
  for (const p of ['/api/admin/settings', '/api/admin/templates', '/api/admin/users']) { r = await call(admin, 'GET', p); assert.equal(r.status, 403); assert.equal((await json(r)).code, 'enrol'); }
  ok('until the authenticator is registered, nothing else in the admin works');
  r = await call(admin, 'POST', '/api/admin/breakglass/enrol/confirm', { code: '123456' }); assert.equal(r.status, 400); ok('a code cannot be confirmed before a secret was shown');
  r = await call(admin, 'POST', '/api/admin/breakglass/enrol/start', {}); assert.equal(r.status, 200); const e = await json(r);
  assert.match(e.secret, /^[A-Z2-7]{32}$/); assert.ok(e.otpauth.startsWith('otpauth://totp/') && e.otpauth.includes(BG.username) && e.otpauth.includes('secret=' + e.secret)); assert.ok(e.qr.size >= 21 && e.qr.rows.length === e.qr.size && /^[01]+$/.test(e.qr.rows[0]));
  ok('the UI gets a fresh secret, an otpauth link and a QR to draw');
  r = await call(admin, 'POST', '/api/admin/breakglass/enrol/confirm', { code: totp(e.secret, 5) }); assert.equal(r.status, 400); r = await call(admin, 'POST', '/api/admin/breakglass/enrol/confirm', { code: 'abc' }); assert.equal(r.status, 400); ok('a wrong code does not register it');
  assert.equal((await bgIn(new Jar(), { username: BG.username, password: BG.password })).status, 200); ok('still only the password is needed until it is confirmed');
  r = await call(admin, 'POST', '/api/admin/breakglass/enrol/confirm', { code: totp(e.secret) }); assert.equal(r.status, 200); const keys = (await json(r)).recoveryKeys;
  assert.equal(keys.length, 10); assert.equal(new Set(keys).size, 10); assert.ok(keys.every((k) => /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/.test(k))); ok('the right code registers it and returns 10 one-time recovery keys');
  BG.totpSecret = e.secret; BG.recoveryKeys = keys;
  const s = await json(await call(admin, 'GET', '/api/admin/settings'));
  assert.equal(s.me.breakglass, true); assert.equal(s.sso.configured, false); assert.equal(s.sso.redirectUri, BASE + '/auth/callback'); ok('the same session is now a full break-glass session');
  assert.ok(!JSON.stringify(await json(await call(admin, 'GET', '/api/admin/security'))).includes(e.secret)); ok('the secret is never shown again');
  r = await call(admin, 'POST', '/api/admin/breakglass/enrol/start', {}); assert.equal(r.status, 403); ok('replacing it needs the password again');
  r = await bgIn(new Jar(), { username: BG.username, password: BG.password }); assert.equal(r.status, 403); ok('now the password alone is refused');
  r = await call(admin, 'POST', '/api/admin/users', { name: 'Ada Admin', email: 'admin@example.test' }); assert.equal(r.status, 201); ok('the first admin is added from the break-glass session');
}

console.log('bots and crawlers');
{
  const get = (path, ua) => fetch(BASE + path, { headers: ua ? { 'user-agent': ua } : {}, redirect: 'manual' });
  let r = await get('/robots.txt', 'GPTBot/1.1'); assert.equal(r.status, 200); const rt = await r.text(); assert.match(rt, /User-agent: \*\s+Disallow: \//); assert.match(rt, /User-agent: ClaudeBot/); assert.match(rt, /ai-train=no/); ok('robots.txt disallows everything and names the AI crawlers, and bots can read it');
  for (const ua of ['Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)', 'ClaudeBot/1.0', 'CCBot/2.0', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'Mozilla/5.0 AppleWebKit/537.36 (compatible; PerplexityBot/1.0)', 'Bytespider', 'meta-externalagent/1.1', 'AhrefsBot/7.0']) {
    r = await get('/admin/login', ua); assert.equal(r.status, 403, ua);
  }
  ok('known AI crawlers, search bots and SEO scrapers get a 403 everywhere');
  r = await get('/admin/login', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36'); assert.equal(r.status, 200); ok('an ordinary browser is not affected');
  assert.equal((await get('/api/r/' + 'x'.repeat(43), 'GPTBot')).status, 403); ok('respondent links are closed to bots too');
  assert.match((await get('/admin/login')).headers.get('x-robots-tag'), /noindex.*noarchive/); assert.match(await (await get('/admin/login')).text(), /name="robots"[^>]*noindex/); ok('every page also says noindex, in a header and in the page');
}

console.log('preview');
{
  let r = await fetch(BASE + '/admin/preview', { redirect: 'manual' }); assert.equal(r.status, 302); assert.match(r.headers.get('location'), /\/admin\/login/); ok('the preview page needs an admin session');
  r = await call(admin, 'GET', '/admin/preview'); assert.equal(r.status, 200); assert.match(await r.text(), /id="app"/); ok('an admin gets the client page in preview mode');
}

console.log('branding');
{
  const o = admin; // the break-glass session from above
  let r = await call(new Jar(), 'GET', '/brand.json'); const b0 = await json(r); assert.equal(b0.name, 'Your Company'); assert.equal(b0.custom, false); ok('with nothing set, a neutral name and logo are used');
  r = await fetch(BASE + '/brand/logo'); assert.equal(r.headers.get('content-type'), 'image/png'); ok('the default logo is served without signing in');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  r = await call(o, 'PUT', '/api/admin/settings/brand', { name: 'Example Co', product: 'Reviews', logo: png }); assert.equal(r.status, 200);
  const b1 = await json(await call(new Jar(), 'GET', '/brand.json')); assert.deepEqual([b1.name, b1.product, b1.custom], ['Example Co', 'Reviews', true]); ok('name, product and logo are saved and public');
  r = await fetch(BASE + '/brand/logo'); assert.equal(r.headers.get('content-type'), 'image/png'); assert.equal((await r.arrayBuffer()).byteLength, 70); ok('the uploaded logo is what is served');
  r = await call(o, 'PUT', '/api/admin/settings/brand', { name: 'X', logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }); assert.equal(r.status, 400); ok('SVG and other types are refused');
  r = await call(o, 'PUT', '/api/admin/settings/brand', { name: 'X', logo: 'data:image/png;base64,/9j/4AAQ' }); assert.equal(r.status, 400); ok('a file that is not really a PNG is refused');
  r = await call(o, 'PUT', '/api/admin/settings/brand', { name: 'A'.repeat(90) }); assert.equal(r.status, 400); ok('an over-long name is refused');
  r = await call(new Jar(), 'PUT', '/api/admin/settings/brand', { name: 'Hacked' }); assert.equal(r.status, 401); ok('branding cannot be changed without signing in');
  r = await call(o, 'PUT', '/api/admin/settings/brand', { name: 'Your Company', product: 'Q&A', logo: 'default' }); assert.equal(r.status, 200);
  assert.equal((await json(await call(new Jar(), 'GET', '/brand.json'))).custom, false); ok('the default logo can be restored');
}

console.log('settings in the UI');
{
  let r = await call(admin, 'PUT', '/api/admin/settings/sso', { tenantId: 'contoso.com', clientId: CLIENT, clientSecret: 'x' });
  assert.equal(r.status, 400); ok('tenant must be a GUID');
  r = await call(admin, 'PUT', '/api/admin/settings/sso', { tenantId: TENANT, clientId: CLIENT, clientSecret: 'test-secret' });
  assert.equal(r.status, 200); ok('SSO saved');
  const s = await json(await call(admin, 'GET', '/api/admin/settings'));
  assert.equal(s.sso.configured, true); assert.equal(s.sso.hasSecret, true);
  assert.ok(!JSON.stringify(s).includes('test-secret')); ok('client secret is never returned');
  r = await call(admin, 'PUT', '/api/admin/settings/email', { region: 'not a region', accessKeyId: 'AKIAEXAMPLEEXAMPLE1', secretAccessKey: 'abc', fromAddress: 'q@example.test' });
  assert.equal(r.status, 400); ok('SES region validated');
  r = await call(admin, 'PUT', '/api/admin/settings/email', { region: 'ap-southeast-2', accessKeyId: 'AKIAEXAMPLEEXAMPLE1', secretAccessKey: 'ses-secret-value', fromAddress: 'q@example.test', fromName: 'Example "Q&A"\r\nBcc: x@y.z', configSet: 'cs1' });
  assert.equal(r.status, 200); ok('SES saved');
  r = await call(admin, 'POST', '/api/admin/settings/email/test', { to: 'admin@example.test' });
  assert.equal(r.status, 200);
  let mails = await mock('/__mails');
  assert.equal(mails.length, 1); assert.equal(mails[0].to, 'admin@example.test'); assert.match(mails[0].auth, /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLEEXAMPLE1\/\d{8}\/ap-southeast-2\/ses\/aws4_request/); assert.equal(mails[0].configSet, 'cs1');
  assert.ok(!/[\r\n]/.test(mails[0].from)); ok('test email sent through SES with a signed request, header injection stripped');
  r = await call(admin, 'POST', '/api/admin/settings/email/test', { to: 'reject@example.test' });
  assert.equal(r.status, 502); assert.match((await json(r)).error, /not verified/); ok('an SES refusal is shown to the admin');
  r = await call(admin, 'POST', '/api/admin/users', { name: 'Ada Admin', email: 'Admin@EXAMPLE.test' });
  assert.equal(r.status, 409); ok('the first admin is already on the admin list');
  r = await call(admin, 'POST', '/api/admin/users', { name: 'Bo Second', email: 'bo@example.test' });
  assert.equal(r.status, 201); ok('second admin added');
}

console.log('Microsoft sign-in');
const sso = new Jar();
{
  await mock('/__user', { email: 'stranger@example.test', oid: 'oid-x', tid: null, tamper: false });
  let r = await ssoLogin(new Jar());
  assert.equal(r.status, 302); assert.match(decodeURIComponent(r.headers.get('location')), /not on the list/); ok('a Microsoft user who is not on the list is refused');
  await mock('/__user', { email: 'admin@example.test', oid: 'oid-admin', tid: '99999999-2222-3333-4444-555555555555' });
  r = await ssoLogin(new Jar());
  assert.match(decodeURIComponent(r.headers.get('location')), /wrong Microsoft tenant/); ok('a token from another tenant is refused');
  await mock('/__user', { tid: null, tamper: true });
  r = await ssoLogin(new Jar());
  assert.match(decodeURIComponent(r.headers.get('location')), /failed verification/); ok('a tampered ID token is refused');
  await mock('/__user', { tamper: false });
  // state must match the browser that started it
  const a = new Jar(), b = new Jar();
  let s1 = await call(a, 'GET', '/auth/login');
  const m1 = await fetch(s1.headers.get('location'), { redirect: 'manual' });
  const back = new URL(m1.headers.get('location'));
  r = await call(b, 'GET', back.pathname + back.search);
  assert.match(decodeURIComponent(r.headers.get('location')), /matched to this browser/); ok('a sign-in finished in a different browser is refused');
  r = await ssoLogin(sso);
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/admin'); assert.ok(sso.c.qa_session); ok('a listed user signs in');
  const me = await json(await call(sso, 'GET', '/api/admin/settings'));
  assert.equal(me.me.breakglass, false);
  // same email, different Microsoft account id
  await mock('/__user', { oid: 'oid-someone-else' });
  r = await ssoLogin(new Jar());
  assert.match(decodeURIComponent(r.headers.get('location')), /does not match/); ok('the account id is pinned to the first sign-in');
  await mock('/__user', { oid: 'oid-admin' });
}

console.log('assessment lifecycle');
let aid, linkA, linkB, rA, rB;
{
  assert.equal((await json(await call(sso, 'GET', '/api/admin/templates'))).templates.length, 0); ok('no questionnaire ships with the app');
  assert.equal((await call(sso, 'POST', '/api/admin/templates', { definition: sampleTemplate() })).status, 201);
  const tl = await json(await call(sso, 'GET', '/api/admin/templates'));
  assert.equal(tl.templates.length, 1); assert.equal(tl.templates[0].questions, 80); assert.equal(tl.templates[0].sections, 9); ok('a questionnaire imported by an admin: 9 sections of questions, 80 questions, plus a findings table');
  const tid = tl.templates[0].id;
  await mock('/__reset-mails', {});
  let r = await call(sso, 'POST', '/api/admin/assessments', { templateId: tid, clientName: 'Example Client', assessmentDate: '2026-12-21', dueDate: '2027-01-15', notes: 'Please be candid.', message: 'Thanks <b>both</b>',
    ccEmails: 'Boss@client.test; pa@client.test', people: [{ name: 'Alice Network', email: 'alice@client.test' }, { name: 'Bob Identity', email: 'bob@client.test', sections: ['s1', 's2'] }, { name: 'Rejected', email: 'reject@client.test' }], send: true });
  assert.equal(r.status, 201); const c = await json(r); aid = c.id;
  assert.equal(c.people.filter((p) => p.sent).length, 2); const bad = c.people.find((p) => !p.sent); assert.ok(bad.error && bad.link); ok('3 people: 2 emailed, the SES failure comes back with a link to copy');
  const mails = await mock('/__mails');
  assert.ok(mails.filter((m) => /client\.test$/.test(m.to) && /^(alice|bob)@/.test(m.to)).every((m) => !m.cc.length)); ok('invitations go to each person alone, with nobody copied');
  const sums = mails.filter((m) => /^Invitations sent/.test(m.subject)); assert.deepEqual(sums.map((m) => m.to).sort(), ['boss@client.test', 'pa@client.test']);
  assert.ok(sums.every((m) => /Alice Network/.test(m.html) && /Bob Identity/.test(m.html) && !/Rejected/.test(m.html) && !m.html.includes('/r/') && !m.text.includes('/r/'))); ok('each Cc person gets one summary of who was invited (only the invitations that were sent), with no personal links');
  assert.equal(mails.filter((m) => !/^Invitations sent/.test(m.subject)).length, 2);
  const grab = (m) => /(http:\/\/localhost:8787\/r\/[A-Za-z0-9_-]{43})/.exec(m.text)[1].replace(BASE, '');
  linkA = grab(mails.find((m) => m.to === 'alice@client.test')); linkB = grab(mails.find((m) => m.to === 'bob@client.test'));
  assert.ok(mails[0].html.includes('Thanks &lt;b&gt;both&lt;/b&gt;')); assert.match(mails[0].subject, /Example Client/); ok('invitations carry personal links; the message is HTML-escaped');
  const d = await json(await call(sso, 'GET', `/api/admin/assessments/${aid}`));
  assert.equal(d.respondents.length, 3); rA = d.respondents.find((x) => x.name === 'Alice Network').id; rB = d.respondents.find((x) => x.name === 'Bob Identity').id;
  assert.equal(d.respondents.find((x) => x.id === rB).total, 26); assert.equal(d.respondents.find((x) => x.id === rA).total, 80); ok('progress totals respect per-person sections (26 vs 80)');
  assert.equal(d.respondents.length, 3); assert.deepEqual(d.assessment.ccEmails, ['boss@client.test', 'pa@client.test']);
  r = await call(sso, 'PATCH', `/api/admin/assessments/${aid}`, { ccEmails: 'not-an-email' }); assert.equal(r.status, 400); ok('a bad Cc address is refused');
  const dbText = JSON.stringify(d); assert.ok(!dbText.includes(linkA.split('/').pop()));
}

console.log('respondent');
{
  const tokA = linkA.split('/').pop(), tokB = linkB.split('/').pop();
  let r = await call(new Jar(), 'GET', linkA);
  assert.equal(r.status, 200); assert.equal(r.headers.get('referrer-policy'), 'no-referrer'); assert.match(r.headers.get('x-robots-tag'), /noindex/); assert.equal(r.headers.get('cache-control'), 'no-store'); ok('the questionnaire page is not cacheable or indexable');
  r = await call(new Jar(), 'GET', '/api/r/' + 'A'.repeat(43)); assert.equal(r.status, 404);
  r = await call(new Jar(), 'GET', '/api/r/short'); assert.equal(r.status, 404); ok('unknown or malformed tokens give 404');
  const dA = await json(await call(new Jar(), 'GET', '/api/r/' + tokA));
  assert.equal(dA.client, 'Example Client'); assert.equal(dA.template.sections.length, 9); assert.ok(!dA.template.sections.some((s) => s.kind === 'findings')); assert.equal(dA.respondent.name, 'Alice Network'); ok('a client sees 9 sections and never the findings table');
  const dB = await json(await call(new Jar(), 'GET', '/api/r/' + tokB));
  assert.deepEqual(dB.template.sections.map((s) => s.id), ['s1', 's2']); ok('Bob only sees the two sections he was given');
  const put = (tok, body) => call(new Jar(), 'PUT', `/api/r/${tok}/answer`, body, { origin: false });
  r = await put(tokB, { questionId: '3.1', answer: 'yes' }); assert.equal(r.status, 400); ok('answering a question outside your sections is refused');
  r = await put(tokA, { questionId: '3.1', answer: 'maybe' }); assert.equal(r.status, 400); ok('an answer outside the scale is refused');
  r = await put(tokA, { questionId: '3.1', answer: 'partial' }); assert.equal(r.status, 200);
  r = await put(tokA, { questionId: '3.1', evidence: '=HYPERLINK("http://x")' }); assert.equal(r.status, 200);
  const back = await json(await call(new Jar(), 'GET', '/api/r/' + tokA));
  assert.equal(back.answers['3.1'].answer, 'partial'); assert.equal(back.answers['3.1'].evidence, '=HYPERLINK("http://x")'); ok('saving evidence does not wipe the answer, and vice versa');
  r = await put(tokA, { questionId: '3.1', answer: null }); assert.equal(r.status, 200);
  assert.equal((await json(await call(new Jar(), 'GET', '/api/r/' + tokA))).answers['3.1'].answer, null); ok('an answer can be cleared');
  r = await put(tokA, { questionId: '3.1', evidence: 'x'.repeat(4001) }); assert.equal(r.status, 400);
  for (const [q, a] of [['3.1', 'no'], ['1.1', 'yes'], ['4.2', 'unknown']]) assert.equal((await put(tokA, { questionId: q, answer: a, evidence: 'ev ' + q })).status, 200);
  for (const [q, a] of [['1.1', 'partial'], ['2.5', 'no']]) assert.equal((await put(tokB, { questionId: q, answer: a, evidence: 'bob ' + q })).status, 200);
  ok('both people answer independently');
  { // more than one admin can be told
    const users = (await json(await call(sso, 'GET', '/api/admin/users'))).users; const bo = users.find((u) => u.email === 'bo@example.test');
    r = await call(sso, 'PATCH', `/api/admin/assessments/${aid}`, { notifyIds: ['nobody'] }); assert.equal(r.status, 400); ok('only real, active admins can be added to the notification list');
    r = await call(sso, 'PATCH', `/api/admin/assessments/${aid}`, { notifyIds: [bo.id] }); assert.equal(r.status, 200);
    assert.deepEqual((await json(await call(sso, 'GET', `/api/admin/assessments/${aid}`))).assessment.notifyIds, [bo.id]); ok('the extra admin is saved on the assessment');
  }
  await mock('/__reset-mails', {});
  r = await call(new Jar(), 'POST', `/api/r/${tokB}/submit`, undefined, { origin: false }); assert.equal(r.status, 400); assert.equal((await json(r)).code, 'incomplete'); assert.match((await json(await call(new Jar(), 'POST', `/api/r/${tokB}/submit`, undefined, { origin: false }))).error, /24 questions still have no answer/); ok('submitting is refused until every question has an answer (Bob has 26 to answer and has done 2)');
  assert.equal((await json(await call(new Jar(), 'GET', `/api/r/${tokB}`))).respondent.status !== 'submitted', true);
  for (const q of QIDS.filter((x) => /^[12]\./.test(x) && x !== '1.1' && x !== '2.5')) assert.equal((await put(tokB, { questionId: q, answer: 'na' })).status, 200);
  r = await call(new Jar(), 'POST', `/api/r/${tokB}/submit`, undefined, { origin: false }); assert.equal(r.status, 200); ok('once every question is answered, Submit works');
  r = await put(tokB, { questionId: '1.1', answer: 'yes' }); assert.equal(r.status, 409); ok('after submitting, answers are locked');
  { // one submission is enough: everyone else is read-only
    const g = await json(await call(new Jar(), 'GET', `/api/r/${tokA}`)); assert.equal(g.locked, true); assert.equal(g.completedBy, 'Bob Identity');
    r = await put(tokA, { questionId: '3.1', answer: 'yes' }); assert.equal(r.status, 409); assert.match((await json(r)).error, /Bob Identity has already submitted/);
    r = await call(new Jar(), 'POST', `/api/r/${tokA}/submit`, undefined, { origin: false }); assert.equal(r.status, 409); ok('one submission is enough: once Bob submits, Alice sees it is done and can no longer change or submit');
    const list = (await json(await call(sso, 'GET', '/api/admin/assessments'))).assessments.find((x) => x.id === aid); assert.equal(list.submitted, 1); assert.equal(list.submittedBy, 'Bob Identity'); ok('the assessment list shows it as submitted, and by whom');
  }
  await new Promise((s) => setTimeout(s, 600));
  const sm = await mock('/__mails'); assert.ok(sm.some((m) => m.to === 'admin@example.test' && /Submitted/.test(m.subject))); ok('the assessment owner is emailed when someone submits');
  assert.ok(sm.some((m) => m.to === 'bo@example.test' && /Submitted/.test(m.subject))); assert.equal(sm.filter((m) => /Submitted/.test(m.subject)).length, 2); ok('and so is each extra admin on its notification list, once');
}

console.log('admin review');
{
  const d = await json(await call(sso, 'GET', `/api/admin/assessments/${aid}`));
  const rb = d.respondents.find((x) => x.id === rB), ra = d.respondents.find((x) => x.id === rA);
  assert.equal(rb.status, 'submitted'); assert.equal(rb.answered, 26); assert.equal(ra.status, 'in_progress'); assert.equal(ra.answered, 3); ok('statuses and counts');
  const rs = await json(await call(sso, 'GET', `/api/admin/assessments/${aid}/responses`));
  assert.equal(rs.answers['1.1'][rA].answer, 'yes'); assert.equal(rs.answers['1.1'][rB].answer, 'partial'); ok('responses show both people for the same question');
  let r = await call(sso, 'GET', `/api/admin/assessments/${aid}/export.csv`);
  const csv = await r.text(); assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8'); assert.match(r.headers.get('content-disposition'), /Example-Client-responses\.csv/);
  assert.ok(csv.includes('"Partial"') && csv.includes('"Bob Identity"')); ok('CSV export');
  r = await call(sso, 'GET', `/api/admin/assessments/${aid}/export.json`); const ej = await r.json(); assert.equal(ej.assessment.clientName, 'Example Client'); assert.ok(ej.answers['1.1']); ok('JSON export');
  r = await call(sso, 'POST', `/api/admin/assessments/${aid}/findings`, { questionId: '1.1', finding: '1.1 Risk register', risk: 'Unmanaged risk', priority: 'High', actionOwner: 'CISO', due: '2027-02-01', status: 'Open' });
  assert.equal(r.status, 201); const fid = (await json(r)).id;
  r = await call(sso, 'PATCH', `/api/admin/findings/${fid}`, { finding: '1.1 Risk register (edited)', risk: 'Unmanaged risk', priority: 'Critical', actionOwner: 'CISO', due: '2027-02-01', status: 'In progress' }); assert.equal(r.status, 200);
  const fc = await (await call(sso, 'GET', `/api/admin/assessments/${aid}/export.csv?what=findings`)).text(); assert.ok(fc.includes('Critical') && fc.includes('(edited)')); ok('findings add, edit, export');
  r = await call(sso, 'PATCH', `/api/admin/assessments/${aid}`, { outcome: 'Scope: whole business.' }); assert.equal(r.status, 200);
  const act = await json(await call(sso, 'GET', `/api/admin/assessments/${aid}/activity`)); assert.ok(act.emails.length >= 3 && act.events.some((e) => e.kind === 'submitted')); ok('activity log has emails and events');
  r = await call(sso, 'GET', '/admin/report?id=' + aid); assert.equal(r.status, 200); assert.match(await r.text(), /report\.js/); ok('report page is served to a signed-in admin');
  r = await call(sso, 'POST', `/api/admin/people/${rB}/reopen`, {}); assert.equal(r.status, 200);
  assert.equal((await call(new Jar(), 'PUT', `/api/r/${linkB.split('/').pop()}/answer`, { questionId: '1.1', answer: 'yes' }, { origin: false })).status, 200); ok('reopen lets a submitted person change answers');
}

console.log('links');
{
  await mock('/__reset-mails', {});
  const oldTok = linkA.split('/').pop();
  let r = await call(sso, 'POST', `/api/admin/people/${rA}/resend`, {}); assert.equal(r.status, 200); assert.equal((await json(r)).sent, true);
  const m = (await mock('/__mails')).find((x) => x.to === 'alice@client.test'); const newTok = /\/r\/([A-Za-z0-9_-]{43})/.exec(m.text)[1];
  assert.equal((await call(new Jar(), 'GET', '/api/r/' + oldTok)).status, 404); assert.equal((await call(new Jar(), 'GET', '/api/r/' + newTok)).status, 200); ok('resending makes a new link and kills the old one');
  assert.equal((await json(await call(new Jar(), 'GET', '/api/r/' + newTok))).answers['4.2'].answer, 'unknown'); ok('saved answers survive a new link');
  r = await call(sso, 'POST', `/api/admin/people/${rA}/revoke`, {}); assert.equal(r.status, 200);
  assert.equal((await call(new Jar(), 'GET', '/api/r/' + newTok)).status, 404); ok('withdrawing a link stops it working');
  r = await call(sso, 'POST', `/api/admin/people/${rA}/link`, {}); const lk = (await json(r)).link; assert.equal((await call(new Jar(), 'GET', '/api/r/' + lk.split('/').pop())).status, 200); ok('a withdrawn person can be restored with a fresh link');
  r = await call(sso, 'PATCH', `/api/admin/assessments/${aid}`, { status: 'closed' }); assert.equal(r.status, 200);
  assert.equal((await call(new Jar(), 'PUT', `/api/r/${lk.split('/').pop()}/answer`, { questionId: '1.1', answer: 'no' }, { origin: false })).status, 409); ok('a closed assessment is read-only for clients');
}

console.log('admin management');
{
  let r = await call(sso, 'GET', '/api/admin/users'); const users = (await json(r)).users; assert.equal(users.length, 2);
  const me = users.find((u) => u.email === 'admin@example.test'), bo = users.find((u) => u.email === 'bo@example.test');
  r = await call(sso, 'PATCH', '/api/admin/users/' + me.id, { active: false }); assert.equal(r.status, 400); ok('you cannot switch yourself off');
  r = await call(sso, 'DELETE', '/api/admin/users/' + me.id); assert.equal(r.status, 400);
  r = await call(sso, 'PATCH', '/api/admin/users/' + bo.id, { active: false }); assert.equal(r.status, 200);
  await mock('/__user', { email: 'bo@example.test', oid: 'oid-bo' });
  r = await ssoLogin(new Jar()); assert.match(decodeURIComponent(r.headers.get('location')), /not on the list/); ok('a switched-off admin cannot sign in');
  r = await call(sso, 'POST', '/api/admin/templates', { definition: { slug: 'x', title: 'X', answerScale: [{ value: 'yes', label: 'Yes' }], sections: [{ id: 's1', title: 'S', questions: [{ id: 'a', text: 'Q' }, { id: 'a', text: 'dup' }] }] } });
  assert.equal(r.status, 400); ok('a bad template import is refused with a reason');
  r = await call(sso, 'POST', `/api/admin/templates`, { definition: sampleTemplate() });
  assert.equal((await json(r)).version, 2); ok('re-importing a template makes version 2');
  { // template versions: deleting, and the builder's output
    const list = (await json(await call(sso, 'GET', '/api/admin/templates'))).templates;
    const v2 = list.find((t) => t.version === 2), v1 = list.find((t) => t.version === 1);
    r = await call(sso, 'DELETE', '/api/admin/templates/' + v1.id); assert.equal(r.status, 409); assert.match((await json(r)).error, /uses? this version|use this version/); ok('a version that an assessment uses cannot be deleted');
    r = await call(sso, 'DELETE', '/api/admin/templates/' + v2.id); assert.equal(r.status, 200);
    assert.ok(!(await json(await call(sso, 'GET', '/api/admin/templates'))).templates.some((t) => t.id === v2.id)); ok('an unused version can be deleted');
    r = await call(sso, 'DELETE', '/api/admin/templates/nope'); assert.equal(r.status, 404); ok('deleting something that is not there is a 404');
    r = await call(sso, 'POST', '/api/admin/templates', { definition: { schema: 1, slug: 'built-in-ui', title: 'Built in the UI', description: '', responseHelp: '', outcomeLabel: 'Outcome', footer: '', answerScale: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], sections: [{ id: 's1', title: 'One', kind: 'questions', questions: [{ id: '1.1', text: 'Is it?' }] }, { id: 's2', title: 'Findings', kind: 'findings', columns: ['Area', 'Finding'] }] } });
    assert.equal(r.status, 201); const made = (await json(r)).id; ok('a questionnaire made in the builder saves as version 1');
    assert.equal((await call(sso, 'DELETE', '/api/admin/templates/' + made)).status, 200); // tidy up: later checks use the first template in the list
  }
  r = await call(sso, 'POST', '/auth/logout'); assert.equal(r.status, 200);
  assert.equal((await call(sso, 'GET', '/api/admin/settings')).status, 401); ok('sign-out ends the session');
  const s2 = new Jar(); await mock('/__user', { email: 'admin@example.test', oid: 'oid-admin' }); await ssoLogin(s2);
  r = await call(s2, 'DELETE', `/api/admin/assessments/${aid}`); assert.equal(r.status, 200);
  assert.equal((await call(new Jar(), 'GET', '/api/r/' + lkTok())).status, 404); ok('deleting an assessment removes every link');
  function lkTok() { return linkB.split('/').pop(); }
}

console.log('break-glass');
{
  const bgLogin = (jar, password, code, headers) => call(jar, 'POST', '/auth/breakglass', { username: BG.username, password, code }, { headers });
  let r = await bgLogin(new Jar(), BG.password, '000000'); assert.equal(r.status, 403); assert.equal((await json(r)).error, 'Those details are not right.'); ok('right password but wrong code: refused');
  r = await bgLogin(new Jar(), 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA', totp(BG.totpSecret)); assert.equal(r.status, 403); ok('wrong password with a right code: refused, same message');
  r = await call(new Jar(), 'POST', '/auth/breakglass', { username: BG.username, password: BG.password, code: totp(BG.totpSecret) }, { origin: false }); assert.equal(r.status, 403); ok('break-glass sign-in refuses a cross-site POST');
  await mock('/__reset-mails', {});
  const bg = new Jar();
  r = await bgLogin(bg, BG.password.toLowerCase().replace(/-/g, ' '), totp(BG.totpSecret, 1)); assert.equal(r.status, 200); assert.ok(bg.c.qa_session); ok('password (typed from paper) plus authenticator code signs in');
  const me = await json(await call(bg, 'GET', '/api/admin/settings')); assert.equal(me.me.breakglass, true); ok('the session is flagged as break-glass');
  r = await bgLogin(new Jar(), BG.password, totp(BG.totpSecret, 1)); assert.equal(r.status, 403); ok('the same authenticator code cannot be used twice');
  const users = (await json(await call(bg, 'GET', '/api/admin/users'))).users; assert.ok(!users.some((u) => /break-glass/.test(u.email))); ok('the break-glass identity is hidden from the Admins list');
  r = await call(bg, 'PATCH', '/api/admin/users/breakglass', { active: false }); assert.equal(r.status, 404); r = await call(bg, 'DELETE', '/api/admin/users/breakglass'); assert.equal(r.status, 404); ok('and cannot be edited or removed there');
  assert.equal((await json(await call(bg, 'GET', '/api/admin/settings'))).sso.hasSecret, true); ok('it can do admin work (the point of break-glass)');
  const sec = await json(await call(bg, 'GET', '/api/admin/security')); assert.equal(sec.breakglass.configured, true); assert.equal(sec.breakglass.enrolled, true); assert.equal(sec.breakglass.username, BG.username); assert.equal(sec.breakglass.recoveryKeysLeft, 10); assert.ok(sec.connection.keyExchange); ok('security page: break-glass status and the TLS key exchange of this connection');
  await new Promise((x) => setTimeout(x, 700));
  const alert = (await mock('/__mails')).filter((m) => /Break-glass/.test(m.subject)); assert.ok(alert.some((m) => m.to === 'admin@example.test')); assert.ok(!JSON.stringify(alert).includes(BG.password)); ok('every admin is emailed when break-glass is used');
  const rec = new Jar();
  r = await bgLogin(rec, BG.password, BG.recoveryKeys[0].toLowerCase()); assert.equal(r.status, 200); ok('a recovery key works in place of the code');
  r = await bgLogin(new Jar(), BG.password, BG.recoveryKeys[0]); assert.equal(r.status, 403); ok('a recovery key works only once');
  assert.equal((await json(await call(rec, 'GET', '/api/admin/security'))).breakglass.recoveryKeysLeft, 9); ok('recovery keys left goes down');
  r = await bgLogin(new Jar(), BG.recoveryKeys[1], BG.recoveryKeys[2]); assert.equal(r.status, 403); ok('a recovery key is not a password');
  await call(bg, 'POST', '/auth/logout'); assert.equal((await call(bg, 'GET', '/api/admin/settings')).status, 401); ok('sign-out ends it');
}

console.log('Turnstile');
{
  const sso2 = new Jar(); await mock('/__user', { email: 'admin@example.test', oid: 'oid-admin' }); await ssoLogin(sso2);
  const put = (body) => call(sso2, 'PUT', '/api/admin/settings/turnstile', body);
  const keys = { siteKey: '1x00000000000000000000AA', secretKey: 'ts-secret', admin: true, respond: true };
  let r = await put(keys); assert.equal(r.status, 400); assert.equal((await json(r)).code, 'turnstile'); ok('the bot check cannot be switched on without a passing check');
  r = await put({ ...keys, token: 'nope' }); assert.equal(r.status, 400); ok('a token that fails verification does not switch it on');
  r = await put({ ...keys, secretKey: 'wrong-secret', token: 'ok-1' }); assert.equal(r.status, 400); ok('wrong secret key: refused, so a typo cannot lock anyone out');
  assert.equal((await json(await call(sso2, 'GET', '/auth/status'))).turnstileSiteKey, null);
  r = await put({ ...keys, token: 'ok-1' }); assert.equal(r.status, 200); ok('keys saved once a real check passes');
  const s = await json(await call(sso2, 'GET', '/api/admin/settings')); assert.equal(s.turnstile.hasSecret, true); assert.equal(s.turnstile.admin, true); assert.ok(!JSON.stringify(s).includes('ts-secret')); ok('the secret key is never returned');
  assert.equal((await json(await call(new Jar(), 'GET', '/auth/status'))).turnstileSiteKey, keys.siteKey); ok('the sign-in page is told the site key');
  r = await call(new Jar(), 'GET', '/auth/login'); assert.equal(r.status, 302); assert.match(r.headers.get('location'), /\/admin\/login\?error=/); ok('the plain Microsoft link no longer starts sign-in');
  r = await call(new Jar(), 'POST', '/auth/login', {}); assert.equal(r.status, 400); ok('starting Microsoft sign-in without a token is refused');
  r = await call(new Jar(), 'POST', '/auth/login', { turnstile: 'bad' }); assert.equal(r.status, 400);
  const j = new Jar(); r = await call(j, 'POST', '/auth/login', { turnstile: 'ok-2' }); assert.equal(r.status, 200);
  const dest = (await json(r)).url; assert.ok(dest.startsWith(MOCK)); assert.ok(j.c.qa_oidc); ok('with a passing token it returns the Microsoft address and binds the browser');
  const mres = await fetch(dest, { redirect: 'manual' }); const back = new URL(mres.headers.get('location'));
  r = await call(j, 'GET', back.pathname + back.search); assert.equal(r.headers.get('location'), '/admin'); ok('and the sign-in completes as before');
  r = await call(new Jar(), 'POST', '/auth/breakglass', { username: BG.username, password: BG.password, code: BG.recoveryKeys[3] });
  assert.equal(r.status, 200); ok('break-glass is not behind the bot check');
  // respondent submit
  const tl = await json(await call(sso2, 'GET', '/api/admin/templates'));
  r = await call(sso2, 'POST', '/api/admin/assessments', { templateId: tl.templates[0].id, clientName: 'Turnstile Co', people: [{ name: 'Tess', email: 'tess@client.test' }], send: false });
  const c = await json(r); const link = c.people[0].link; const tok = link.split('/').pop();
  assert.equal((await json(await call(new Jar(), 'GET', '/api/r/' + tok))).turnstileSiteKey, keys.siteKey); ok('the client form is told the site key');
  for (const q of QIDS) assert.equal((await call(new Jar(), 'PUT', `/api/r/${tok}/answer`, { questionId: q, answer: 'yes' }, { origin: false })).status, 200);
  r = await call(new Jar(), 'POST', `/api/r/${tok}/submit`, {}, { origin: false }); assert.equal(r.status, 400); ok('Submit without a token is refused');
  r = await call(new Jar(), 'POST', `/api/r/${tok}/submit`, { turnstile: 'bad' }, { origin: false }); assert.equal(r.status, 400);
  assert.equal((await json(await call(new Jar(), 'GET', '/api/r/' + tok))).respondent.status, 'in_progress'); ok('a refused submit leaves the answers unlocked');
  r = await call(new Jar(), 'POST', `/api/r/${tok}/submit`, { turnstile: 'ok-3' }, { origin: false }); assert.equal(r.status, 200); ok('Submit with a passing token works');
  assert.equal((await json(await call(new Jar(), 'GET', '/api/r/' + tok))).turnstileSiteKey, null); ok('a locked form no longer asks for it');
  r = await call(sso2, 'DELETE', '/api/admin/settings/turnstile'); assert.equal(r.status, 200);
  assert.equal((await json(await call(new Jar(), 'GET', '/auth/status'))).turnstileSiteKey, null); r = await call(new Jar(), 'GET', '/auth/login'); assert.equal(r.status, 302); assert.ok(r.headers.get('location').startsWith(MOCK)); ok('removing it puts everything back');
  await call(sso2, 'DELETE', `/api/admin/assessments/${c.id}`);
}

console.log('icons');
{
  for (const [path, type] of [['/favicon.svg', /svg/], ['/favicon.ico', /icon|octet/], ['/img/apple-touch-icon.png', /png/], ['/img/icon-512.png', /png/], ['/site.webmanifest', /json|manifest/]]) {
    const r = await call(new Jar(), 'GET', path); assert.equal(r.status, 200, path); assert.match(r.headers.get('content-type') || '', type, path);
  }
  for (const page of ['/admin/login', '/r/' + 'A'.repeat(43)]) { const t = await (await call(new Jar(), 'GET', page)).text(); assert.ok(t.includes('href="/favicon.svg"') && t.includes('rel="apple-touch-icon"') && t.includes('rel="manifest"'), page); }
  const mf = await json(await call(new Jar(), 'GET', '/site.webmanifest')); assert.equal(mf.icons.length, 3); ok('app icons, favicon, Apple icon and web manifest are served and linked from the pages');
}

console.log('avatar');
{
  const bgj = new Jar();
  let r = await call(bgj, 'POST', '/auth/breakglass', { username: BG.username, password: BG.password, code: BG.recoveryKeys[5] }); assert.equal(r.status, 200);
  const bm = (await json(await call(bgj, 'GET', '/api/admin/settings'))).me; assert.equal(bm.breakglass, true); assert.equal(bm.photo, null); ok('break-glass has no photo (the page always shows BA)');
  await mock('/__user', { email: 'admin@example.test', oid: 'oid-admin', photo: true });
  const a1 = new Jar(); await ssoLogin(a1);
  const me1 = (await json(await call(a1, 'GET', '/api/admin/settings'))).me; assert.match(me1.photo, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/); ok('a Microsoft profile photo is fetched at sign-in and returned as a small data URL');
  await mock('/__user', { photo: false });
  const a2 = new Jar(); await ssoLogin(a2);
  assert.equal((await json(await call(a2, 'GET', '/api/admin/settings'))).me.photo, null); ok('when the photo is removed in Microsoft, sign-in clears it (initials come back)');
  await mock('/__user', { photo: false });
}

console.log('emailed code');
const ssoX = new Jar(); await ssoLogin(ssoX);
{
  const tid = (await json(await call(ssoX, 'GET', '/api/admin/templates'))).templates[0].id;
  const mk = async (people, extra = {}) => json(await call(ssoX, 'POST', '/api/admin/assessments', { templateId: tid, clientName: 'Code Co', people, send: false, ...extra }));
  const tk = (c, i = 0) => c.people[i].link.split('/').pop();
  const c = await mk([{ name: 'Pat Person', email: 'pat@client.test' }, { name: 'Quinn Guess', email: 'quinn@client.test' }, { name: 'Rae Open', email: 'rae@client.test' }]);
  const [tPat, tQuinn, tRae] = [tk(c, 0), tk(c, 1), tk(c, 2)];
  const raw = (tok, method, sub, body, hdr = {}) => call(new Jar(), method, `/api/r/${tok}${sub}`, body, { origin: false, noSession: true, headers: hdr });

  let r = await raw(tPat, 'GET', ''); let g = await json(r);
  assert.equal(r.status, 200); assert.equal(g.needsCode, true); assert.ok(!g.template && !g.answers && !g.team, 'nothing but the gate');
  assert.ok(!JSON.stringify(g).includes('pat@client.test') && /^p•+@client\.test$/.test(g.to)); ok('a link alone shows only a gate with a masked email, no questions or answers');
  for (const [m, sub, body] of [['PUT', '/answer', { questionId: '1.1', answer: 'yes' }], ['POST', '/submit', {}], ['GET', '/answers'], ['POST', '/invite', { name: 'X', email: 'x@client.test' }]]) assert.equal((await raw(tPat, m, sub, body)).status, 401);
  ok('answering, submitting, polling and inviting all need the code');
  assert.equal((await raw(tPat, 'POST', '/verify', { code: '123456' })).status, 400); ok('a code that was never sent is refused');

  const before = (await mock('/__mails')).length;
  r = await raw(tPat, 'POST', '/code', {}); assert.equal(r.status, 200);
  const mail = (await mock('/__mails')).slice(before)[0];
  assert.equal(mail.to, 'pat@client.test'); assert.match(mail.subject, /^\d{6} is your sign-in code$/);
  const code = mail.subject.slice(0, 6); assert.ok(mail.text.includes(code.slice(0, 3) + ' ' + code.slice(3))); ok('the code is emailed to the invited address only');
  assert.ok(mail.html.includes('name="color-scheme" content="light dark"') && mail.html.includes('prefers-color-scheme:dark') && mail.html.includes('data-ogsc') && mail.html.includes('class="codebox'));
  assert.ok(mail.html.includes('/brand/logo') && /alt="Your Company"/.test(mail.html) && mail.html.includes('role="presentation"')); ok('the email declares light and dark support, with a dark palette for Apple, Gmail and Outlook, and the logo');
  assert.equal((await raw(tPat, 'POST', '/code', {})).status, 429); ok('asking again straight away is refused');
  r = await raw(tPat, 'POST', '/verify', { code: code === '000000' ? '000001' : '000000' }); assert.equal(r.status, 400); assert.match((await json(r)).error, /4 tries left/);
  r = await raw(tPat, 'POST', '/verify', { code }); assert.equal(r.status, 200); const sPat = (await json(r)).session; assert.match(sPat, /^[A-Za-z0-9_-]{43}$/); ok('the right code signs in; wrong ones count down');
  assert.equal((await raw(tPat, 'POST', '/verify', { code })).status, 400); ok('a code works once');
  r = await raw(tPat, 'GET', '', undefined, { 'x-qa-session': sPat }); g = await json(r); assert.equal(g.template.sections.length, 9); assert.equal(g.me.kind, 'respondent'); assert.equal(g.me.canSubmit, true); ok('with the session the questionnaire loads');
  assert.equal((await json(await raw(tQuinn, 'GET', '', undefined, { 'x-qa-session': sPat }))).needsCode, true); ok("one person's session does not open another person's link");
  assert.equal((await raw(tPat, 'PUT', '/answer', { questionId: '1.1', answer: 'yes' }, { 'x-qa-session': 'A'.repeat(43) })).status, 401); ok('a made-up session is refused');
  const db = await json(await call(ssoX, 'GET', `/api/admin/assessments/${c.id}`)); assert.ok(!JSON.stringify(db).includes(sPat));

  // guessing: five wrong, then even the right code is dead
  await raw(tQuinn, 'POST', '/code', {});
  const real = (await mock('/__mails')).filter((m) => m.to === 'quinn@client.test').at(-1).subject.slice(0, 6);
  const wrong = real === '111111' ? '222222' : '111111';
  let last; for (let i = 0; i < 5; i++) last = await raw(tQuinn, 'POST', '/verify', { code: wrong });
  assert.match((await json(last)).error, /no longer be used/);
  assert.equal((await raw(tQuinn, 'POST', '/verify', { code: real })).status, 400); ok('five wrong guesses kill the code, even the correct one afterwards');
  assert.equal((await raw(tQuinn, 'POST', '/code', {})).status, 429); ok('and a fresh code is rate limited');
  assert.equal((await raw(tQuinn, 'POST', '/verify', { code: 'abc' })).status, 400);

  // switching it off per assessment
  r = await call(ssoX, 'PATCH', `/api/admin/assessments/${c.id}`, { requireCode: false }); assert.equal(r.status, 200);
  g = await json(await raw(tRae, 'GET', '')); assert.ok(g.template, 'open without a code'); assert.equal((await raw(tRae, 'POST', '/code', {})).status, 200); ok('an assessment can switch the code off');
  assert.equal((await json(await call(ssoX, 'GET', `/api/admin/assessments/${c.id}`))).assessment.requireCode, false);
  await call(ssoX, 'PATCH', `/api/admin/assessments/${c.id}`, { requireCode: true });
  assert.equal((await json(await raw(tRae, 'GET', ''))).needsCode, true); ok('and back on');
}

console.log('colleagues');
{
  const tid = (await json(await call(ssoX, 'GET', '/api/admin/templates'))).templates[0].id;
  const c = await json(await call(ssoX, 'POST', '/api/admin/assessments', { templateId: tid, clientName: 'Team Co', people: [{ name: 'Olive Owner', email: 'olive@client.test' }], send: false }));
  const tO = c.people[0].link.split('/').pop();
  const O = (m, sub, body) => call(new Jar(), m, `/api/r/${tO}${sub}`, body, { origin: false });
  await mock('/__reset-mails', {});
  let r = await O('POST', '/invite', { name: 'Colin Colleague', email: 'colin@client.test' }); assert.equal(r.status, 201); const col = await json(r);
  const inv = (await mock('/__mails')).find((m) => m.to === 'colin@client.test'); assert.ok(inv);
  assert.equal(inv.to, 'colin@client.test'); assert.match(inv.subject, /Olive Owner invited you/); assert.ok(inv.html.includes('prefers-color-scheme:dark'));
  const tC = /\/r\/([A-Za-z0-9_-]{43})/.exec(inv.text)[1]; assert.notEqual(tC, tO); ok('the owner invites a colleague, who is emailed their own link');
  assert.equal((await O('POST', '/invite', { name: 'Again', email: 'colin@client.test' })).status, 400); assert.equal((await O('POST', '/invite', { name: 'Me', email: 'olive@client.test' })).status, 400);
  assert.equal((await O('POST', '/invite', { name: 'Bad', email: 'nope' })).status, 400); assert.equal((await O('POST', '/invite', { name: 'Bad', email: 'x@y.invalid' })).status, 400); ok('duplicates, the owner and bad addresses are refused');
  r = await O('POST', '/invite', { name: 'Reject', email: 'reject@client.test' }); assert.equal(r.status, 502);
  assert.equal((await json(await O('GET', ''))).team.helpers.length, 1); ok('an address SES refuses is not left behind');

  const C = (m, sub, body) => call(new Jar(), m, `/api/r/${tC}${sub}`, body, { origin: false });
  assert.equal((await json(await call(new Jar(), 'GET', `/api/r/${tC}`, undefined, { noSession: true }))).needsCode, true); ok('the colleague also has to enter an emailed code');
  const g = await json(await C('GET', '')); assert.equal(g.me.kind, 'collaborator'); assert.equal(g.me.canSubmit, false); assert.equal(g.me.canInvite, false); assert.equal(g.team.owner, 'Olive Owner');
  assert.ok(!JSON.stringify(g.team).includes('olive@client.test')); ok("the colleague sees the team's names, not emails");

  assert.equal((await O('PUT', '/answer', { questionId: '1.1', answer: 'yes', evidence: 'by Olive' })).status, 200);
  assert.equal((await C('PUT', '/answer', { questionId: '1.2', answer: 'no', evidence: 'by Colin' })).status, 200);
  assert.equal((await C('PUT', '/answer', { questionId: '1.1', evidence: 'edited by Colin' })).status, 200);
  let oa = await json(await O('GET', '/answers')); assert.equal(oa.answers['1.2'].answer, 'no'); assert.equal(oa.answers['1.2'].by, 'Colin Colleague'); assert.equal(oa.answers['1.1'].answer, 'yes'); assert.equal(oa.answers['1.1'].evidence, 'edited by Colin'); assert.equal(oa.answers['1.1'].by, 'Colin Colleague');
  const ca = await json(await C('GET', '/answers')); assert.equal(ca.answers['1.1'].answer, 'yes'); ok('both people save into one shared set of answers, with who last changed each');
  const d = await json(await call(ssoX, 'GET', `/api/admin/assessments/${c.id}`)); assert.equal(d.respondents.length, 1); assert.equal(d.respondents[0].answered, 2); assert.deepEqual(d.respondents[0].colleagues.map((x) => x.name), ['Colin Colleague']); ok('the admin sees one respondent with the colleague listed, and the combined count');

  assert.equal((await C('POST', '/submit', {})).status, 403); assert.equal((await C('POST', '/invite', { name: 'Z', email: 'z@client.test' })).status, 403); assert.equal((await C('DELETE', `/helpers/${col.id}`)).status, 403); ok('a colleague cannot submit, invite or remove people');

  await mock('/__reset-mails', {});
  r = await O('POST', `/helpers/${col.id}/resend`, {}); assert.equal(r.status, 200);
  const tC2 = /\/r\/([A-Za-z0-9_-]{43})/.exec((await mock('/__mails')).find((m) => m.to === 'colin@client.test').text)[1];
  assert.equal((await call(new Jar(), 'GET', `/api/r/${tC}`, undefined, { noSession: true })).status, 404); ok('emailing the link again replaces the old one');

  r = await O('DELETE', `/helpers/${col.id}`); assert.equal(r.status, 200);
  assert.equal((await call(new Jar(), 'GET', `/api/r/${tC2}`, undefined, { noSession: true })).status, 404); assert.equal((await C('PUT', '/answer', { questionId: '1.3', answer: 'yes' })).status, 404);
  assert.equal((await json(await O('GET', ''))).answers['1.2'].answer, 'no'); ok('removing a colleague stops their link at once and keeps what they saved');

  await O('POST', '/invite', { name: 'Dana Late', email: 'dana@client.test' });
  assert.equal((await O('POST', '/submit', {})).status, 400); ok('a colleague-assisted questionnaire is also refused until every question is answered');
  for (const q of QIDS) assert.equal((await O('PUT', '/answer', { questionId: q, answer: 'yes' })).status, 200);
  await mock('/__reset-mails', {});
  assert.equal((await O('POST', '/submit', {})).status, 200); await new Promise((res) => setTimeout(res, 400));
  const sm = (await mock('/__mails')).find((m) => /Submitted/.test(m.subject)); assert.ok(sm && sm.text.includes('Helped by: Dana Late')); ok('the submit notice to the admin names the colleagues who helped');
  assert.equal((await O('POST', '/invite', { name: 'Too Late', email: 'late@client.test' })).status, 409); ok('nobody can be invited after submitting');
  await call(ssoX, 'DELETE', `/api/admin/assessments/${c.id}`);
}

console.log('replacing the authenticator');
{
  const login = (code) => call(new Jar(), 'POST', '/auth/breakglass', { username: BG.username, password: BG.password, code });
  const rj = new Jar();
  let r = await call(rj, 'POST', '/auth/breakglass', { username: BG.username, password: BG.password, code: BG.recoveryKeys[6] }); assert.equal(r.status, 200); assert.equal((await json(r)).enrol, false);
  r = await call(rj, 'POST', '/api/admin/breakglass/enrol/start', { password: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' }); assert.equal(r.status, 403); ok('the wrong password cannot start a replacement');
  r = await call(rj, 'POST', '/api/admin/breakglass/enrol/start', { password: BG.password }); assert.equal(r.status, 200); const e = await json(r);
  assert.equal((await call(rj, 'POST', '/api/admin/breakglass/enrol/confirm', { code: '000000' })).status, 400);
  assert.equal((await login(BG.recoveryKeys[8])).status, 200); ok('until it is confirmed, the old recovery keys still work');
  r = await call(rj, 'POST', '/api/admin/breakglass/enrol/confirm', { code: totp(e.secret) }); assert.equal(r.status, 200); const fresh = (await json(r)).recoveryKeys;
  assert.equal(fresh.length, 10); assert.ok(!fresh.some((k) => BG.recoveryKeys.includes(k)));
  assert.equal((await login(BG.recoveryKeys[7])).status, 403); ok('after confirming, the old recovery keys stop working');
  assert.equal((await login(totp(e.secret, 1))).status, 200); ok('the new authenticator signs in');
  assert.equal((await login(fresh[0])).status, 200); assert.equal((await login(fresh[0])).status, 403); ok('a new recovery key signs in, once');
  assert.equal((await json(await call(rj, 'GET', '/api/admin/security'))).breakglass.recoveryKeysLeft, 9); ok('and the count is for the new set');
  assert.equal((await login(fresh[1])).status, 200); // a good sign-in clears the miss counter for the lock-out test below
  BG.totpSecret = e.secret; BG.recoveryKeys = fresh; // the rest of the run uses the new set (fresh[0] is spent)
}

console.log('break-glass lock-out');
{
  let last;
  for (let i = 0; i < 5; i++) last = await call(new Jar(), 'POST', '/auth/breakglass', { username: BG.username, password: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA', code: '123456' });
  assert.equal(last.status, 403); ok('five wrong attempts are refused');
  let r = await call(new Jar(), 'POST', '/auth/breakglass', { username: BG.username, password: BG.password, code: BG.recoveryKeys[4] });
  assert.equal(r.status, 429); ok('then it locks, even for the right password and a valid recovery key');
  const sso4 = new Jar(); await mock('/__user', { email: 'admin@example.test', oid: 'oid-admin' }); await ssoLogin(sso4);
  assert.equal((await json(await call(sso4, 'GET', '/api/admin/security'))).breakglass.locked, true); ok('the Security page shows it as locked');
  assert.equal((await ssoLogin(new Jar())).headers.get('location'), '/admin'); ok('Microsoft sign-in is unaffected by the lock');
}

console.log('D1 Sessions API');
{
  const j = new Jar();
  let r = await call(j, 'GET', '/auth/status'); assert.equal(r.status, 200);
  const sc = r.headers.getSetCookie().find((x) => x.startsWith('qa_bm=')); const hasBm = !!sc;
  if (hasBm) { assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/); }
  // a respondent is given the bookmark in a header, never a cookie
  const sso3 = new Jar(); await mock('/__user', { email: 'admin@example.test', oid: 'oid-admin' }); await ssoLogin(sso3);
  const tl = await json(await call(sso3, 'GET', '/api/admin/templates'));
  const c = await json(await call(sso3, 'POST', '/api/admin/assessments', { templateId: tl.templates[0].id, clientName: 'Bookmark Co', people: [{ name: 'Bea', email: 'bea@client.test' }], send: false }));
  const tok = c.people[0].link.split('/').pop();
  r = await call(new Jar(), 'PUT', `/api/r/${tok}/answer`, { questionId: '1.1', answer: 'yes' }, { origin: false });
  assert.equal(r.status, 200); assert.ok(!r.headers.getSetCookie().length, 'respondent routes set no cookies');
  const bm = r.headers.get('x-d1-bookmark');
  r = await call(new Jar(), 'GET', '/api/r/' + tok, undefined, { headers: bm ? { 'x-d1-bookmark': bm } : {} }); assert.equal((await json(r)).answers['1.1'].answer, 'yes');
  r = await call(new Jar(), 'GET', '/api/r/' + tok, undefined, { headers: { 'x-d1-bookmark': 'not a bookmark; drop table' } }); assert.equal(r.status, 200);
  ok(`respondent reads see their own writes, bookmark ${bm ? 'carried in a header' : 'not issued by the local database (normal for local dev)'}, junk bookmarks are ignored, no cookies`);
  await call(sso3, 'DELETE', `/api/admin/assessments/${c.id}`);
  ok(hasBm ? 'the admin gets a bookmark cookie (HttpOnly, SameSite)' : 'local database issues no bookmark for the admin (normal for local dev)');
}

console.log(`\n${passed} checks passed`);
