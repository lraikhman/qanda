import type { Env } from '../env';
import { HttpError, email as checkEmail, isoDate, json, now, readJson, str } from '../http';
import { randomToken, sha256hex } from '../crypto';
import { deleteSetting, getSetting, getSettings, hasSetting, setSetting } from '../settings';
import { GUID_RE, loadSso, redirectUri } from '../auth/oidc';
import type { AdminCtx } from '../auth/session';
import { validateTemplate, questionIds, type TemplateDef } from '../template';
import {
  loadAssessment, loadResponses, loadTemplate, logEvent, parseSections, publicBase, respondentProgress, type RespondentRow,
} from '../data';
import { loadEmailConfig, sendAndLog } from '../mail/ses';
import { emailBrand, getBrand, saveBrand } from '../brand';
import { invitation, invitationSummary, testMessage } from '../mail/templates';
import { breakglassStatus, enrolConfirm, enrolStart } from '../breakglass';
import { loadTurnstile, verifyTurnstile } from '../turnstile';
import { tlsGroup, tlsVersion } from '../posture';
import { findingsCsv, responsesCsv } from '../export';

interface Ctx { env: Env; req: Request; url: URL; admin: AdminCtx; p: string[]; ec: ExecutionContext }
type Handler = (c: Ctx) => Promise<Response>;

const actor = (c: Ctx) => c.admin.user.email;
const uid = () => crypto.randomUUID();
const MAX_PEOPLE = 25;

// ----- settings -----------------------------------------------------------------------------------------------------

const getAllSettings: Handler = async ({ env, req, admin }) => {
  const photo = admin.kind === 'sso' ? (await env.DB.prepare('SELECT photo FROM admin_users WHERE id = ?').bind(admin.user.id).first<{ photo: string | null }>())?.photo ?? null : null;
  const sso = await getSettings(env, 'sso.');
  const em = await getSettings(env, 'email.');
  const app = await getSettings(env, 'app.');
  const ts = await getSettings(env, 'turnstile.');
  return json({
    me: { email: admin.user.email, name: admin.user.name, photo, breakglass: admin.kind === 'breakglass' },
    sso: { tenantId: sso.tenant_id || '', clientId: sso.client_id || '', hasSecret: !!sso.client_secret, redirectUri: redirectUri(req), configured: !!(await loadSso(env)) },
    email: { region: em.region || '', accessKeyId: em.access_key_id || '', hasSecret: !!em.secret_access_key, fromAddress: em.from_address || '', fromName: em.from_name || '', replyTo: em.reply_to || '', configSet: em.config_set || '', configured: !!(await loadEmailConfig(env)) },
    app: { publicUrl: app.public_url || '' },
    brand: await getBrand(env),
    turnstile: { siteKey: ts.site_key || '', hasSecret: !!ts.secret_key, admin: ts.admin === '1', respond: ts.respond === '1' },
  });
};

const putSso: Handler = async ({ env, req, admin }) => {
  const b = await readJson(req, 4096);
  const tenantId = str(b.tenantId, 64, 'Tenant ID', { required: true });
  const clientId = str(b.clientId, 64, 'Application (client) ID', { required: true });
  if (!GUID_RE.test(tenantId)) throw new HttpError(400, 'Tenant ID must be the directory GUID (like 00000000-0000-0000-0000-000000000000)');
  if (!GUID_RE.test(clientId)) throw new HttpError(400, 'Application (client) ID must be a GUID');
  const secret = str(b.clientSecret, 300, 'Client secret');
  if (!secret && !(await hasSetting(env, 'sso.client_secret'))) throw new HttpError(400, 'Client secret is required');
  await setSetting(env, 'sso.tenant_id', tenantId.toLowerCase());
  await setSetting(env, 'sso.client_id', clientId.toLowerCase());
  if (secret) await setSetting(env, 'sso.client_secret', secret);
  await logEvent(env, admin.user.email, null, 'settings.sso');
  return json({ ok: true });
};

const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
const putEmail: Handler = async ({ env, req, admin }) => {
  const b = await readJson(req, 4096);
  const region = str(b.region, 30, 'Region', { required: true });
  if (!REGION_RE.test(region)) throw new HttpError(400, 'Region should look like ap-southeast-2');
  const keyId = str(b.accessKeyId, 128, 'Access key ID', { required: true });
  if (!/^[A-Z0-9]{16,128}$/.test(keyId)) throw new HttpError(400, 'Access key ID should be 16 or more capital letters and digits');
  const secret = str(b.secretAccessKey, 200, 'Secret access key');
  if (!secret && !(await hasSetting(env, 'email.secret_access_key'))) throw new HttpError(400, 'Secret access key is required');
  const fromAddress = checkEmail(b.fromAddress, 'From address');
  const replyTo = b.replyTo ? checkEmail(b.replyTo, 'Reply-to address') : '';
  const configSet = str(b.configSet, 64, 'Configuration set');
  if (configSet && !/^[A-Za-z0-9_-]+$/.test(configSet)) throw new HttpError(400, 'Configuration set name has characters SES does not allow');
  await setSetting(env, 'email.region', region);
  await setSetting(env, 'email.access_key_id', keyId);
  if (secret) await setSetting(env, 'email.secret_access_key', secret);
  await setSetting(env, 'email.from_address', fromAddress);
  await setSetting(env, 'email.from_name', str(b.fromName, 100, 'From name'));
  for (const [k, v] of [['reply_to', replyTo], ['config_set', configSet]] as const) { if (v) await setSetting(env, 'email.' + k, v); else await deleteSetting(env, 'email.' + k); }
  await logEvent(env, admin.user.email, null, 'settings.email');
  return json({ ok: true });
};

const putBrand: Handler = async ({ env, req, admin }) => {
  await saveBrand(env, await readJson(req, 256 * 1024));
  await logEvent(env, admin.user.email, null, 'settings.brand');
  return json({ ok: true, brand: await getBrand(env) });
};

const putApp: Handler = async ({ env, req, admin }) => {
  const b = await readJson(req, 2048);
  const raw = str(b.publicUrl, 200, 'Public address');
  if (!raw) await deleteSetting(env, 'app.public_url');
  else {
    let u: URL;
    try { u = new URL(raw); } catch { throw new HttpError(400, 'Public address must be a full URL like https://qanda.example.com'); }
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') throw new HttpError(400, 'Public address must start with https://');
    await setSetting(env, 'app.public_url', u.origin);
  }
  await logEvent(env, admin.user.email, null, 'settings.app');
  return json({ ok: true });
};

const SITE_KEY_RE = /^[0-9A-Za-z_-]{8,80}$/;
/** Turning the bot check on is only allowed after a real token has passed with the keys being saved, so a typo cannot lock people out. */
const putTurnstile: Handler = async ({ env, req, admin }) => {
  const b = await readJson(req, 4096);
  const wantAdmin = b.admin === true, wantRespond = b.respond === true;
  const siteKey = str(b.siteKey, 80, 'Site key', { required: true });
  if (!SITE_KEY_RE.test(siteKey)) throw new HttpError(400, 'That does not look like a Turnstile site key');
  const secret = str(b.secretKey, 200, 'Secret key');
  const existing = await loadTurnstile(env);
  if (!secret && !existing) throw new HttpError(400, 'Secret key is required');
  if (wantAdmin || wantRespond) await verifyTurnstile(env, req, b.token, { secretKey: secret || existing!.secretKey });
  await setSetting(env, 'turnstile.site_key', siteKey);
  if (secret) await setSetting(env, 'turnstile.secret_key', secret);
  await setSetting(env, 'turnstile.admin', wantAdmin ? '1' : '0');
  await setSetting(env, 'turnstile.respond', wantRespond ? '1' : '0');
  await logEvent(env, admin.user.email, null, 'settings.turnstile', `sign-in ${wantAdmin ? 'on' : 'off'}, submit ${wantRespond ? 'on' : 'off'}`);
  return json({ ok: true });
};
const deleteTurnstile: Handler = async ({ env, admin }) => {
  for (const k of ['site_key', 'secret_key', 'admin', 'respond']) await deleteSetting(env, 'turnstile.' + k);
  await logEvent(env, admin.user.email, null, 'settings.turnstile', 'removed');
  return json({ ok: true });
};

const getSecurity: Handler = async ({ env, req }) => json({
  breakglass: await breakglassStatus(env),
  connection: { keyExchange: tlsGroup(req), tlsVersion: tlsVersion(req), postQuantum: tlsGroup(req) === 'X25519MLKEM768' },
});

const testEmail: Handler = async ({ env, req, admin }) => {
  const b = await readJson(req, 2048);
  const to = b.to ? checkEmail(b.to, 'Send to') : admin.user.email;
  const cfg = await loadEmailConfig(env);
  if (!cfg) throw new HttpError(400, 'Save the email settings first');
  const err = await sendAndLog(env, cfg, { to, ...testMessage(admin.user.email, await emailBrand(env, req)) }, { kind: 'test' });
  if (err) throw new HttpError(502, err);
  return json({ ok: true, to });
};

// ----- admin users --------------------------------------------------------------------------------------------------

const listUsers: Handler = async ({ env }) => {
  const rows = (await env.DB.prepare('SELECT id, email, name, active, created_at, last_login_at FROM admin_users WHERE breakglass = 0 ORDER BY email').all()).results;
  return json({ users: rows.map((r) => ({ id: r.id, email: r.email, name: r.name, active: !!r.active, createdAt: r.created_at, lastLoginAt: r.last_login_at })) });
};
const addUser: Handler = async (c) => {
  const b = await readJson(c.req, 2048);
  const mail = checkEmail(b.email);
  if (mail.endsWith('.invalid')) throw new HttpError(400, 'Use a real work email');
  const name = str(b.name, 100, 'Name');
  if (await c.env.DB.prepare('SELECT 1 AS x FROM admin_users WHERE email = ?').bind(mail).first()) throw new HttpError(409, 'That person is already on the list');
  const id = uid();
  await c.env.DB.prepare('INSERT INTO admin_users (id, email, name, active, created_at) VALUES (?,?,?,1,?)').bind(id, mail, name, now()).run();
  await logEvent(c.env, actor(c), null, 'user.added', mail);
  return json({ id }, 201);
};
async function activeCount(env: Env) { return (await env.DB.prepare('SELECT COUNT(*) AS n FROM admin_users WHERE active = 1 AND breakglass = 0').first<{ n: number }>())!.n; }
const patchUser: Handler = async (c) => {
  const id = c.p[0]!;
  const b = await readJson(c.req, 2048);
  const u = await c.env.DB.prepare('SELECT id, email, active FROM admin_users WHERE id = ? AND breakglass = 0').bind(id).first<{ id: string; email: string; active: number }>();
  if (!u) throw new HttpError(404, 'Not found');
  if (typeof b.active === 'boolean') {
    if (!b.active && u.id === c.admin.user.id) throw new HttpError(400, 'You cannot switch off your own access');
    if (!b.active && u.active && (await activeCount(c.env)) <= 1) throw new HttpError(400, 'At least one person must keep access');
    await c.env.DB.prepare('UPDATE admin_users SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, id).run();
    if (!b.active) await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
    await logEvent(c.env, actor(c), null, b.active ? 'user.enabled' : 'user.disabled', u.email);
  }
  if (typeof b.name === 'string') await c.env.DB.prepare('UPDATE admin_users SET name = ? WHERE id = ?').bind(str(b.name, 100, 'Name'), id).run();
  return json({ ok: true });
};
const deleteUser: Handler = async (c) => {
  const id = c.p[0]!;
  const u = await c.env.DB.prepare('SELECT id, email, active FROM admin_users WHERE id = ? AND breakglass = 0').bind(id).first<{ id: string; email: string; active: number }>();
  if (!u) throw new HttpError(404, 'Not found');
  if (u.id === c.admin.user.id) throw new HttpError(400, 'You cannot remove yourself');
  if (u.active && (await activeCount(c.env)) <= 1) throw new HttpError(400, 'At least one person must keep access');
  await c.env.DB.prepare('DELETE FROM admin_users WHERE id = ?').bind(id).run();
  await logEvent(c.env, actor(c), null, 'user.removed', u.email);
  return json({ ok: true });
};

// ----- templates ----------------------------------------------------------------------------------------------------

const listTemplates: Handler = async ({ env }) => {
  const rows = (await env.DB.prepare('SELECT id, slug, version, title, definition, created_at FROM templates ORDER BY slug, version DESC').all<{ id: string; slug: string; version: number; title: string; definition: string; created_at: string }>()).results;
  const latest = new Set<string>();
  return json({
    templates: rows.map((r) => {
      const d = JSON.parse(r.definition) as TemplateDef;
      const isLatest = !latest.has(r.slug); latest.add(r.slug);
      return { id: r.id, slug: r.slug, version: r.version, title: r.title, createdAt: r.created_at, latest: isLatest, sections: d.sections.filter((s) => s.kind === 'questions').length, questions: questionIds(d, null).length };
    }),
  });
};
const getTemplate: Handler = async ({ env, p }) => { const t = await loadTemplate(env, p[0]!); return json({ id: t.id, slug: t.slug, version: t.version, definition: t.def }); };
const deleteTemplate: Handler = async (c) => {
  const t = await loadTemplate(c.env, c.p[0]!);
  const used = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM assessments WHERE template_id = ?').bind(t.id).first<{ n: number }>();
  if (used!.n) throw new HttpError(409, `${used!.n === 1 ? 'An assessment uses' : used!.n + ' assessments use'} this version, so it cannot be deleted. Delete those assessments first, or leave it.`);
  await c.env.DB.prepare('DELETE FROM templates WHERE id = ?').bind(t.id).run();
  await logEvent(c.env, actor(c), null, 'template.deleted', `${t.slug} v${t.version}`);
  return json({ ok: true });
};
const postTemplate: Handler = async (c) => {
  const b = await readJson(c.req, 400 * 1024);
  const def = validateTemplate(b.definition ?? b);
  const v = await c.env.DB.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM templates WHERE slug = ?').bind(def.slug).first<{ v: number }>();
  const id = uid();
  await c.env.DB.prepare('INSERT INTO templates (id, slug, version, title, definition, created_at, created_by) VALUES (?,?,?,?,?,?,?)')
    .bind(id, def.slug, v!.v + 1, def.title, JSON.stringify(def), now(), actor(c)).run();
  await logEvent(c.env, actor(c), null, 'template.imported', `${def.slug} v${v!.v + 1}`);
  return json({ id, version: v!.v + 1 }, 201);
};

// ----- assessments --------------------------------------------------------------------------------------------------

/** Cc list: a list or comma / space / semicolon separated text. Each must be an email address; at most 10. */
function parseCc(v: unknown): string[] {
  const raw = Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[\s,;]+/);
  const list = [...new Set(raw.map((x) => x.trim().toLowerCase()).filter(Boolean))].map((x) => checkEmail(x, 'Cc address'));
  if (list.length > 10) throw new HttpError(400, 'At most 10 people can be copied.');
  if (list.some((x) => x.endsWith('.invalid'))) throw new HttpError(400, 'Enter real email addresses to copy.');
  return list;
}
const readCc = (a: { cc_emails?: string }): string[] => { try { const v = JSON.parse(a.cc_emails || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };

const assessmentDto = (a: Record<string, unknown>) => ({
  id: a.id, templateId: a.template_id, title: a.title, clientName: a.client_name, assessorName: a.assessor_name, assessmentDate: a.assessment_date,
  dueDate: a.due_date, requireCode: a.require_code !== 0, status: a.status, notes: a.notes, outcome: a.outcome, createdAt: a.created_at, updatedAt: a.updated_at,
  ccEmails: readCc(a as { cc_emails?: string }),
  notifyIds: (() => { try { const v = JSON.parse(String(a.notify_ids || '[]')); return Array.isArray(v) ? v : []; } catch { return []; } })(),
});

const listAssessments: Handler = async ({ env }) => {
  const rows = (await env.DB.prepare(
    `SELECT a.*, t.title AS template_title,
       (SELECT COUNT(*) FROM respondents r WHERE r.assessment_id = a.id AND r.revoked_at IS NULL) AS people,
       (SELECT COUNT(*) FROM respondents r WHERE r.assessment_id = a.id AND r.revoked_at IS NULL AND r.status = 'submitted') AS submitted,
       (SELECT r.name FROM respondents r WHERE r.assessment_id = a.id AND r.revoked_at IS NULL AND r.status = 'submitted' ORDER BY r.submitted_at LIMIT 1) AS submitted_by,
       (SELECT MAX(x.updated_at) FROM answers x JOIN respondents r ON r.id = x.respondent_id WHERE r.assessment_id = a.id) AS last_answer
     FROM assessments a JOIN templates t ON t.id = a.template_id ORDER BY a.created_at DESC LIMIT 500`,
  ).all<Record<string, unknown>>()).results;
  return json({ assessments: rows.map((r) => ({ ...assessmentDto(r), templateTitle: r.template_title, people: r.people, submitted: r.submitted, submittedBy: r.submitted_by, lastAnswerAt: r.last_answer })) });
};

type PersonIn = { name: string; email: string; sections: string[] | null };
function parsePeople(v: unknown, def: TemplateDef): PersonIn[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new HttpError(400, 'People must be a list');
  if (v.length > MAX_PEOPLE) throw new HttpError(400, `At most ${MAX_PEOPLE} people per assessment`);
  const ids = new Set(def.sections.filter((s) => s.kind === 'questions').map((s) => s.id));
  return v.map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>;
    let sections: string[] | null = null;
    if (Array.isArray(o.sections) && o.sections.length) {
      sections = o.sections.map(String);
      if (sections.some((s) => !ids.has(s))) throw new HttpError(400, `Person ${i + 1}: unknown section`);
      if (sections.length === ids.size) sections = null;
    }
    return { name: str(o.name, 100, `Person ${i + 1} name`, { required: true }), email: checkEmail(o.email, `Person ${i + 1} email`), sections };
  });
}

async function addRespondent(env: Env, assessmentId: string, p: PersonIn): Promise<{ id: string; token: string }> {
  const id = uid(), token = randomToken(32);
  await env.DB.prepare('INSERT INTO respondents (id, assessment_id, name, email, token_hash, sections, status, invited_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, assessmentId, p.name, p.email, await sha256hex(token), p.sections ? JSON.stringify(p.sections) : null, 'invited', now()).run();
  return { id, token };
}

async function sendInvite(c: Ctx, a: { id: string; title: string; client_name: string; assessor_name: string; due_date: string | null; require_code?: number; cc_emails?: string }, r: { id: string; name: string; email: string }, token: string, message: string, reminder = false): Promise<string | null> {
  const eb = await emailBrand(c.env, c.req); const base = eb.base;
  const url = `${base}/r/${token}`;
  const msg = invitation({ ...eb, code: a.require_code !== 0, name: r.name, assessor: a.assessor_name, title: a.title, client: a.client_name, url, due: a.due_date, message, reminder });
  const err = await sendAndLog(c.env, await loadEmailConfig(c.env), { to: r.email, ...msg }, { assessmentId: a.id, respondentId: r.id, kind: reminder ? 'reminder' : 'invitation' });
  if (!err) await c.env.DB.prepare('UPDATE respondents SET last_sent_at = ? WHERE id = ?').bind(now(), r.id).run();
  return err;
}

/** One summary note per person on the Cc list, after a batch of invitations went out. No links in it. */
async function sendSummary(c: Ctx, a: { id: string; title: string; client_name: string; assessor_name: string; due_date: string | null; cc_emails?: string }, sent: { name: string; email: string }[], message: string): Promise<void> {
  const to = readCc(a);
  if (!to.length || !sent.length) return;
  const eb = await emailBrand(c.env, c.req);
  const msg = invitationSummary({ ...eb, by: a.assessor_name, title: a.title, client: a.client_name, people: sent, due: a.due_date, message });
  const cfg = await loadEmailConfig(c.env);
  for (const x of to) await sendAndLog(c.env, cfg, { to: x, ...msg }, { assessmentId: a.id, kind: 'invitation-summary' });
}

const createAssessment: Handler = async (c) => {
  const b = await readJson(c.req, 64 * 1024);
  const tpl = await loadTemplate(c.env, str(b.templateId, 64, 'Questionnaire', { required: true }));
  const clientName = str(b.clientName, 150, 'Client name', { required: true });
  const title = str(b.title, 150, 'Title') || tpl.def.title;
  const people = parsePeople(b.people, tpl.def);
  const id = uid(), t = now();
  const assessor = c.admin.user.name || c.admin.user.email;
  await c.env.DB.prepare(
    'INSERT INTO assessments (id, template_id, title, client_name, assessor_name, assessment_date, due_date, status, notes, outcome, created_by, created_at, updated_at, require_code, cc_emails) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind(id, tpl.id, title, clientName, assessor, isoDate(b.assessmentDate, 'Assessment date'), isoDate(b.dueDate, 'Due date'), 'open', str(b.notes, 2000, 'Note to the client'), '', c.admin.user.id, t, t, b.requireCode === false ? 0 : 1, JSON.stringify(parseCc(b.ccEmails))).run();
  await logEvent(c.env, actor(c), id, 'created', clientName);
  const a = await loadAssessment(c.env, id);
  const message = str(b.message, 1500, 'Message');
  const results: { name: string; email: string; sent: boolean; error?: string; link?: string }[] = [];
  for (const p of people) {
    const r = await addRespondent(c.env, id, p);
    if (b.send === false) { results.push({ name: p.name, email: p.email, sent: false, link: `${await publicBase(c.env, c.req)}/r/${r.token}` }); continue; }
    const err = await sendInvite(c, a, { id: r.id, ...p }, r.token, message);
    results.push({ name: p.name, email: p.email, sent: !err, error: err ?? undefined, link: err ? `${await publicBase(c.env, c.req)}/r/${r.token}` : undefined });
  }
  await sendSummary(c, a, results.filter((x) => x.sent), message);
  return json({ id, people: results }, 201);
};

const getAssessment: Handler = async ({ env, p }) => {
  const a = await loadAssessment(env, p[0]!);
  const tpl = await loadTemplate(env, a.template_id);
  const findings = (await env.DB.prepare('SELECT * FROM findings WHERE assessment_id = ? ORDER BY sort, created_at').bind(a.id).all<Record<string, unknown>>()).results;
  return json({
    assessment: { ...assessmentDto(a as unknown as Record<string, unknown>), templateSlug: tpl.slug, templateVersion: tpl.version },
    template: tpl.def,
    respondents: await respondentProgress(env, a.id, tpl.def),
    findings: findings.map(findingDto),
  });
};

const patchAssessment: Handler = async (c) => {
  const a = await loadAssessment(c.env, c.p[0]!);
  const b = await readJson(c.req, 16 * 1024);
  const next = {
    title: 'title' in b ? str(b.title, 150, 'Title', { required: true }) : a.title,
    client_name: 'clientName' in b ? str(b.clientName, 150, 'Client name', { required: true }) : a.client_name,
    assessment_date: 'assessmentDate' in b ? isoDate(b.assessmentDate, 'Assessment date') : a.assessment_date,
    due_date: 'dueDate' in b ? isoDate(b.dueDate, 'Due date') : a.due_date,
    notes: 'notes' in b ? str(b.notes, 2000, 'Note to the client') : a.notes,
    outcome: 'outcome' in b ? str(b.outcome, 4000, 'Outcome') : a.outcome,
    status: b.status === 'open' || b.status === 'closed' ? b.status : a.status,
    require_code: typeof b.requireCode === 'boolean' ? (b.requireCode ? 1 : 0) : (a as unknown as { require_code: number }).require_code,
  };
  const cc = 'ccEmails' in b ? JSON.stringify(parseCc(b.ccEmails)) : (a.cc_emails ?? '[]');
  let notify = a.notify_ids ?? '[]';
  if ('notifyIds' in b) {
    if (!Array.isArray(b.notifyIds)) throw new HttpError(400, 'notifyIds must be a list.');
    const ids = [...new Set(b.notifyIds.map(String))];
    const ok = (await c.env.DB.prepare("SELECT id FROM admin_users WHERE active = 1 AND breakglass = 0").all<{ id: string }>()).results.map((r) => r.id);
    if (ids.some((i) => !ok.includes(i))) throw new HttpError(400, 'Pick active admins from the list.');
    notify = JSON.stringify(ids);
  }
  await c.env.DB.prepare('UPDATE assessments SET cc_emails=?, notify_ids=?, title=?, client_name=?, assessment_date=?, due_date=?, notes=?, outcome=?, status=?, require_code=?, updated_at=? WHERE id=?')
    .bind(cc, notify, next.title, next.client_name, next.assessment_date, next.due_date, next.notes, next.outcome, next.status, next.require_code, now(), a.id).run();
  if (next.require_code !== (a as unknown as { require_code: number }).require_code) await logEvent(c.env, actor(c), a.id, next.require_code ? 'code.required' : 'code.not-required');
  if (notify !== (a.notify_ids ?? '[]')) await logEvent(c.env, actor(c), a.id, 'notify.changed');
  if (next.status !== a.status) await logEvent(c.env, actor(c), a.id, next.status === 'closed' ? 'closed' : 'reopened');
  return json({ ok: true });
};

const deleteAssessment: Handler = async (c) => {
  const a = await loadAssessment(c.env, c.p[0]!);
  await c.env.DB.prepare('DELETE FROM assessments WHERE id = ?').bind(a.id).run();
  await logEvent(c.env, actor(c), null, 'deleted', `${a.client_name}: ${a.title}`);
  return json({ ok: true });
};

const addPeople: Handler = async (c) => {
  const a = await loadAssessment(c.env, c.p[0]!);
  const tpl = await loadTemplate(c.env, a.template_id);
  const b = await readJson(c.req, 16 * 1024);
  const people = parsePeople(b.people, tpl.def);
  if (!people.length) throw new HttpError(400, 'Add at least one person');
  const have = (await c.env.DB.prepare('SELECT COUNT(*) AS n FROM respondents WHERE assessment_id = ? AND revoked_at IS NULL').bind(a.id).first<{ n: number }>())!.n;
  if (have + people.length > MAX_PEOPLE) throw new HttpError(400, `At most ${MAX_PEOPLE} people per assessment`);
  const out = [];
  for (const p of people) {
    const r = await addRespondent(c.env, a.id, p);
    await logEvent(c.env, actor(c), a.id, 'person.added', p.email);
    if (b.send === false) { out.push({ name: p.name, email: p.email, sent: false, link: `${await publicBase(c.env, c.req)}/r/${r.token}` }); continue; }
    const err = await sendInvite(c, a, { id: r.id, ...p }, r.token, str(b.message, 1500, 'Message'));
    out.push({ name: p.name, email: p.email, sent: !err, error: err ?? undefined, link: err ? `${await publicBase(c.env, c.req)}/r/${r.token}` : undefined });
  }
  await sendSummary(c, a, out.filter((x) => x.sent), str(b.message, 1500, 'Message'));
  return json({ people: out }, 201);
};

async function loadRespondent(env: Env, id: string) {
  const r = await env.DB.prepare('SELECT * FROM respondents WHERE id = ?').bind(id).first<RespondentRow>();
  if (!r) throw new HttpError(404, 'Person not found');
  return { r, a: await loadAssessment(env, r.assessment_id) };
}
async function rotate(env: Env, id: string): Promise<string> {
  const token = randomToken(32);
  await env.DB.prepare('UPDATE respondents SET token_hash = ?, revoked_at = NULL WHERE id = ?').bind(await sha256hex(token), id).run();
  return token;
}

/** Links are never stored, so sending again makes a new link and the old one stops working. */
const resend: Handler = async (c) => {
  const { r, a } = await loadRespondent(c.env, c.p[0]!);
  const b = await readJson(c.req, 4096);
  const token = await rotate(c.env, r.id);
  const err = await sendInvite(c, a, r, token, str(b.message, 1500, 'Message'), r.status !== 'invited');
  await logEvent(c.env, actor(c), a.id, 'link.resent', r.email);
  if (err) return json({ sent: false, error: err, link: `${await publicBase(c.env, c.req)}/r/${token}` }, 200);
  return json({ sent: true });
};
const newLink: Handler = async (c) => {
  const { r, a } = await loadRespondent(c.env, c.p[0]!);
  const token = await rotate(c.env, r.id);
  await logEvent(c.env, actor(c), a.id, 'link.created', r.email);
  return json({ link: `${await publicBase(c.env, c.req)}/r/${token}` });
};
const reopen: Handler = async (c) => {
  const { r, a } = await loadRespondent(c.env, c.p[0]!);
  await c.env.DB.prepare("UPDATE respondents SET status = 'in_progress', submitted_at = NULL WHERE id = ?").bind(r.id).run();
  await logEvent(c.env, actor(c), a.id, 'reopened', r.email);
  return json({ ok: true });
};
const revoke: Handler = async (c) => {
  const { r, a } = await loadRespondent(c.env, c.p[0]!);
  await c.env.DB.prepare('UPDATE respondents SET revoked_at = ? WHERE id = ?').bind(now(), r.id).run();
  await logEvent(c.env, actor(c), a.id, 'link.revoked', r.email);
  return json({ ok: true });
};

const getResponses: Handler = async ({ env, p }) => { const a = await loadAssessment(env, p[0]!); return json(await loadResponses(env, a.id)); };

const getActivity: Handler = async ({ env, p }) => {
  const a = await loadAssessment(env, p[0]!);
  const ev = (await env.DB.prepare('SELECT at, actor, kind, detail FROM events WHERE assessment_id = ? ORDER BY id DESC LIMIT 100').bind(a.id).all()).results;
  const mail = (await env.DB.prepare('SELECT at, to_email, kind, ok, error FROM email_log WHERE assessment_id = ? ORDER BY id DESC LIMIT 100').bind(a.id).all()).results;
  return json({ events: ev, emails: mail.map((m) => ({ at: m.at, to: m.to_email, kind: m.kind, ok: !!m.ok, error: m.error })) });
};

// ----- findings -----------------------------------------------------------------------------------------------------

const findingDto = (f: Record<string, unknown>) => ({ id: f.id, questionId: f.question_id, finding: f.finding, risk: f.risk, priority: f.priority, actionOwner: f.action_owner, due: f.due, status: f.status });

function findingFields(b: Record<string, unknown>) {
  return {
    finding: str(b.finding, 2000, 'Finding'), risk: str(b.risk, 2000, 'Risk'), priority: str(b.priority, 40, 'Priority'),
    action_owner: str(b.actionOwner, 1000, 'Action / owner'), due: str(b.due, 60, 'Due'), status: str(b.status, 60, 'Status'),
  };
}
const addFinding: Handler = async (c) => {
  const a = await loadAssessment(c.env, c.p[0]!);
  const b = await readJson(c.req, 16 * 1024);
  const f = findingFields(b);
  const qid = b.questionId ? str(b.questionId, 40, 'Question') : null;
  const sort = (await c.env.DB.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM findings WHERE assessment_id = ?').bind(a.id).first<{ s: number }>())!.s;
  const id = uid(), t = now();
  await c.env.DB.prepare('INSERT INTO findings (id, assessment_id, question_id, finding, risk, priority, action_owner, due, status, sort, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, a.id, qid, f.finding, f.risk, f.priority, f.action_owner, f.due, f.status, sort, t, t).run();
  return json({ id }, 201);
};
const patchFinding: Handler = async (c) => {
  const b = await readJson(c.req, 16 * 1024);
  const f = findingFields(b);
  const r = await c.env.DB.prepare('UPDATE findings SET finding=?, risk=?, priority=?, action_owner=?, due=?, status=?, updated_at=? WHERE id=?')
    .bind(f.finding, f.risk, f.priority, f.action_owner, f.due, f.status, now(), c.p[0]!).run();
  if (!r.meta.changes) throw new HttpError(404, 'Finding not found');
  return json({ ok: true });
};
const deleteFinding: Handler = async (c) => { await c.env.DB.prepare('DELETE FROM findings WHERE id = ?').bind(c.p[0]!).run(); return json({ ok: true }); };

// ----- export -------------------------------------------------------------------------------------------------------

const fileName = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'assessment';

const exportCsv: Handler = async ({ env, url, p }) => {
  const a = await loadAssessment(env, p[0]!);
  const tpl = await loadTemplate(env, a.template_id);
  const what = url.searchParams.get('what') === 'findings' ? 'findings' : 'responses';
  let body: string;
  if (what === 'findings') {
    const rows = (await env.DB.prepare('SELECT * FROM findings WHERE assessment_id = ? ORDER BY sort, created_at').bind(a.id).all<{ question_id: string | null; finding: string; risk: string; priority: string; action_owner: string; due: string; status: string }>()).results;
    body = findingsCsv({ client: a.client_name, title: a.title }, rows);
  } else body = responsesCsv({ client: a.client_name, title: a.title, date: a.assessment_date }, tpl.def, await loadResponses(env, a.id));
  return new Response(body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${fileName(a.client_name)}-${what}.csv"`, 'cache-control': 'no-store' } });
};
const exportJson: Handler = async ({ env, p }) => {
  const a = await loadAssessment(env, p[0]!);
  const tpl = await loadTemplate(env, a.template_id);
  const findings = (await env.DB.prepare('SELECT * FROM findings WHERE assessment_id = ? ORDER BY sort, created_at').bind(a.id).all<Record<string, unknown>>()).results;
  const out = { exportedAt: now(), assessment: assessmentDto(a as unknown as Record<string, unknown>), template: { slug: tpl.slug, version: tpl.version, definition: tpl.def }, ...(await loadResponses(env, a.id)), findings: findings.map(findingDto) };
  return new Response(JSON.stringify(out, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${fileName(a.client_name)}.json"`, 'cache-control': 'no-store' } });
};

// ----- table --------------------------------------------------------------------------------------------------------

const routes: [string, RegExp, Handler][] = [
  ['GET', /^\/settings$/, getAllSettings],
  ['PUT', /^\/settings\/sso$/, putSso],
  ['PUT', /^\/settings\/email$/, putEmail],
  ['PUT', /^\/settings\/app$/, putApp],
  ['PUT', /^\/settings\/brand$/, putBrand],
  ['PUT', /^\/settings\/turnstile$/, putTurnstile],
  ['DELETE', /^\/settings\/turnstile$/, deleteTurnstile],
  ['GET', /^\/security$/, getSecurity],
  ['POST', /^\/breakglass\/enrol\/start$/, async (c) => json(await enrolStart(c.env, c.admin, (await readJson(c.req, 1024)).password))],
  ['POST', /^\/breakglass\/enrol\/confirm$/, async (c) => json(await enrolConfirm(c.env, c.admin, (await readJson(c.req, 1024)).code))],
  ['POST', /^\/settings\/email\/test$/, testEmail],
  ['GET', /^\/users$/, listUsers],
  ['POST', /^\/users$/, addUser],
  ['PATCH', /^\/users\/([^/]+)$/, patchUser],
  ['DELETE', /^\/users\/([^/]+)$/, deleteUser],
  ['GET', /^\/templates$/, listTemplates],
  ['POST', /^\/templates$/, postTemplate],
  ['GET', /^\/templates\/([^/]+)$/, getTemplate],
  ['DELETE', /^\/templates\/([^/]+)$/, deleteTemplate],
  ['GET', /^\/assessments$/, listAssessments],
  ['POST', /^\/assessments$/, createAssessment],
  ['GET', /^\/assessments\/([^/]+)$/, getAssessment],
  ['PATCH', /^\/assessments\/([^/]+)$/, patchAssessment],
  ['DELETE', /^\/assessments\/([^/]+)$/, deleteAssessment],
  ['POST', /^\/assessments\/([^/]+)\/people$/, addPeople],
  ['GET', /^\/assessments\/([^/]+)\/responses$/, getResponses],
  ['GET', /^\/assessments\/([^/]+)\/activity$/, getActivity],
  ['POST', /^\/assessments\/([^/]+)\/findings$/, addFinding],
  ['GET', /^\/assessments\/([^/]+)\/export\.csv$/, exportCsv],
  ['GET', /^\/assessments\/([^/]+)\/export\.json$/, exportJson],
  ['PATCH', /^\/findings\/([^/]+)$/, patchFinding],
  ['DELETE', /^\/findings\/([^/]+)$/, deleteFinding],
  ['POST', /^\/people\/([^/]+)\/resend$/, resend],
  ['POST', /^\/people\/([^/]+)\/link$/, newLink],
  ['POST', /^\/people\/([^/]+)\/reopen$/, reopen],
  ['POST', /^\/people\/([^/]+)\/revoke$/, revoke],
];

export async function handleAdminApi(req: Request, env: Env, ec: ExecutionContext, admin: AdminCtx): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/admin/, '');
  // A first break-glass sign-in may do exactly one thing: register the authenticator.
  if (admin.kind === 'enrol' && !path.startsWith('/breakglass/enrol/')) throw new HttpError(403, 'Register your authenticator app first.', 'enrol');
  let seenPath = false;
  for (const [method, re, h] of routes) {
    const m = re.exec(path);
    if (!m) continue;
    seenPath = true;
    if (method !== req.method) continue;
    return h({ env, req, url, admin, p: m.slice(1), ec });
  }
  throw new HttpError(seenPath ? 405 : 404, seenPath ? 'Method not allowed' : 'Not found');
}

export { getSetting };
