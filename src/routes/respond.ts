import type { Env } from '../env';
import { HttpError, email as checkEmail, json, now, readJson, str } from '../http';
import { randomToken, safeEqual, sha256hex } from '../crypto';
import { clientSections, questionIds, type TemplateDef } from '../template';
import { emailBrand } from '../brand';
import { logEvent, parseSections, publicBase, type AssessmentRow, type RespondentRow } from '../data';
import { loadEmailConfig, sendAndLog } from '../mail/ses';
import { collaboratorInvite, loginCode, submitted } from '../mail/templates';
import { publicTurnstile, requireTurnstile } from '../turnstile';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;            // wrong guesses before a code is dead
const RESEND_GAP_MS = 45_000;      // between two codes for one person
const MAX_CODES_PER_HOUR = 6;      // per person
const SESSION_MS = 12 * 3600_000;  // how long a correct code keeps a browser signed in
const MAX_HELPERS = 10;            // colleagues one person may invite

interface Person { kind: 'respondent' | 'collaborator'; id: string; name: string; email: string }
interface HelperRow { id: string; respondent_id: string; name: string; email: string; invited_at: string; last_sent_at: string | null; opened_at: string | null; revoked_at: string | null }

/** Resolve a link token to the person it was sent to. A colleague's link points at the respondent whose answers they share. */
async function load(env: Env, token: string) {
  if (!TOKEN_RE.test(token)) throw new HttpError(404, 'This link is not valid.');
  const hash = await sha256hex(token);
  // A withdrawn link is checked on the primary so it stops working at once, not after replica lag.
  let r = await env.AUTHDB.prepare('SELECT * FROM respondents WHERE token_hash = ?').bind(hash).first<RespondentRow>();
  let person: Person | null = r && !r.revoked_at ? { kind: 'respondent', id: r.id, name: r.name, email: r.email } : null;
  if (!r) {
    const c = await env.AUTHDB.prepare('SELECT * FROM collaborators WHERE token_hash = ?').bind(hash).first<HelperRow>();
    if (c && !c.revoked_at) {
      r = await env.AUTHDB.prepare('SELECT * FROM respondents WHERE id = ?').bind(c.respondent_id).first<RespondentRow>();
      if (r && !r.revoked_at) person = { kind: 'collaborator', id: c.id, name: c.name, email: c.email };
    }
  }
  if (!r || !person) throw new HttpError(404, 'This link is not valid or has been withdrawn.');
  const a = (await env.DB.prepare('SELECT * FROM assessments WHERE id = ?').bind(r.assessment_id).first<AssessmentRow & { require_code: number }>())!;
  const t = (await env.DB.prepare('SELECT definition FROM templates WHERE id = ?').bind(a.template_id).first<{ definition: string }>())!;
  return { person, r, a, def: JSON.parse(t.definition) as TemplateDef };
}

const maskEmail = (e: string) => {
  const [u = '', d = ''] = e.split('@');
  return `${u.slice(0, 1)}${'•'.repeat(Math.max(2, Math.min(6, u.length - 1)))}@${d}`;
};

async function hasSession(env: Env, req: Request, person: Person): Promise<boolean> {
  const s = req.headers.get('x-qa-session') || '';
  if (!TOKEN_RE.test(s)) return false;
  const row = await env.AUTHDB.prepare('SELECT 1 AS ok FROM respondent_sessions WHERE id_hash = ? AND person_id = ? AND expires_at > ?').bind(await sha256hex(s), person.id, now()).first();
  return !!row;
}

const codeHash = (env: Env, personId: string, code: string) => sha256hex(`${env.ENCRYPTION_KEY}|respondent-code|${personId}|${code}`);

function newCode(): string {
  const u = new Uint32Array(1);
  do crypto.getRandomValues(u); while (u[0]! >= 4_294_000_000); // no modulo bias
  return String(u[0]! % 1_000_000).padStart(6, '0');
}

async function sendCode(env: Env, req: Request, a: AssessmentRow, r: RespondentRow, person: Person): Promise<void> {
  const nowMs = Date.now();
  const prev = await env.AUTHDB.prepare('SELECT sent_at, window_start, sent_count FROM respondent_codes WHERE person_id = ?').bind(person.id).first<{ sent_at: string; window_start: string; sent_count: number }>();
  let windowStart = new Date(nowMs).toISOString(), count = 1;
  if (prev) {
    if (nowMs - Date.parse(prev.sent_at) < RESEND_GAP_MS) throw new HttpError(429, 'A code was only just sent. Give it a minute, check your spam folder, then ask again.');
    if (nowMs - Date.parse(prev.window_start) < 3600_000) {
      if (prev.sent_count >= MAX_CODES_PER_HOUR) throw new HttpError(429, 'Too many codes have been requested. Try again in an hour, or ask the person who sent the link to help.');
      windowStart = prev.window_start; count = prev.sent_count + 1;
    }
  }
  const code = newCode();
  const t = new Date(nowMs).toISOString();
  await env.AUTHDB.prepare(
    `INSERT INTO respondent_codes (person_id, code_hash, expires_at, attempts, sent_at, window_start, sent_count) VALUES (?1,?2,?3,0,?4,?5,?6)
     ON CONFLICT(person_id) DO UPDATE SET code_hash = ?2, expires_at = ?3, attempts = 0, sent_at = ?4, window_start = ?5, sent_count = ?6`,
  ).bind(person.id, await codeHash(env, person.id, code), new Date(nowMs + CODE_MINUTES * 60_000).toISOString(), t, windowStart, count).run();
  const msg = loginCode({ ...(await emailBrand(env, req)), name: person.name, code, title: a.title, client: a.client_name, minutes: CODE_MINUTES });
  const err = await sendAndLog(env, await loadEmailConfig(env), { to: person.email, ...msg }, { assessmentId: a.id, respondentId: r.id, kind: 'code' });
  if (err) {
    await env.AUTHDB.prepare('DELETE FROM respondent_codes WHERE person_id = ?').bind(person.id).run();
    console.error('sign-in code not sent', err);
    throw new HttpError(502, 'We could not email the code. Please try again shortly, or ask the person who sent the link.');
  }
}

async function verifyCode(env: Env, person: Person, raw: unknown): Promise<string> {
  const code = typeof raw === 'string' ? raw.replace(/\D/g, '') : '';
  if (code.length !== 6) throw new HttpError(400, 'Enter the 6-digit code from the email.');
  // Count the attempt first, atomically, so parallel guesses cannot beat the limit.
  const row = await env.AUTHDB.prepare('UPDATE respondent_codes SET attempts = attempts + 1 WHERE person_id = ? AND attempts < ? AND expires_at > ? RETURNING code_hash, attempts')
    .bind(person.id, MAX_ATTEMPTS, now()).first<{ code_hash: string; attempts: number }>();
  if (!row) throw new HttpError(400, 'That code has expired or been tried too many times. Ask for a new one.');
  if (!(await safeEqual(row.code_hash, await codeHash(env, person.id, code)))) {
    const left = MAX_ATTEMPTS - row.attempts;
    throw new HttpError(400, left > 0 ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'That code is not right, and it can no longer be used. Ask for a new one.');
  }
  const session = randomToken(32), t = Date.now();
  await env.AUTHDB.batch([
    env.AUTHDB.prepare('DELETE FROM respondent_codes WHERE person_id = ?').bind(person.id),
    env.AUTHDB.prepare('INSERT INTO respondent_sessions (id_hash, person_id, created_at, expires_at) VALUES (?,?,?,?)').bind(await sha256hex(session), person.id, new Date(t).toISOString(), new Date(t + SESSION_MS).toISOString()),
  ]);
  return session;
}

type AnswerMap = Record<string, { answer: string | null; evidence: string; by: string; at: string }>;
async function loadAnswers(env: Env, respondentId: string): Promise<AnswerMap> {
  const rows = (await env.DB.prepare('SELECT question_id, answer, evidence, updated_by, updated_at FROM answers WHERE respondent_id = ?').bind(respondentId).all<{ question_id: string; answer: string | null; evidence: string; updated_by: string; updated_at: string }>()).results;
  const out: AnswerMap = {};
  for (const x of rows) out[x.question_id] = { answer: x.answer, evidence: x.evidence, by: x.updated_by, at: x.updated_at };
  return out;
}

export async function handleRespond(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const m = /^\/api\/r\/([^/]+)(?:\/(answer|answers|submit|code|verify|invite|helpers)(?:\/([A-Za-z0-9-]{1,64})(?:\/(resend))?)?)?$/.exec(new URL(req.url).pathname);
  if (!m) throw new HttpError(404, 'Not found');
  const [, token, action, subId, subAction] = m as unknown as [string, string, string | undefined, string | undefined, string | undefined];
  const { person, r, a, def } = await load(env, token);
  const only = parseSections(r.sections);
  // Only one submission is needed per assessment. Once any person has submitted, everyone else is read-only (reopening that person unlocks them).
  const other = await env.AUTHDB.prepare("SELECT name FROM respondents WHERE assessment_id = ? AND id <> ? AND status = 'submitted' AND revoked_at IS NULL LIMIT 1").bind(a.id, r.id).first<{ name: string }>();
  const locked = r.status === 'submitted' || a.status === 'closed' || !!other;
  const lockedMsg = r.status === 'submitted' ? 'Already submitted.' : a.status === 'closed' ? 'This assessment is closed.' : `${other?.name} has already submitted this questionnaire, so no more answers are needed.`;
  const owner = person.kind === 'respondent';
  const needCode = a.require_code === 1;

  // ---- the emailed code (the only things a link holder can do before signing in)
  if (action === 'code' && req.method === 'POST') {
    if (!needCode) return json({ sent: false });
    await sendCode(env, req, a, r, person);
    return json({ sent: true, to: maskEmail(person.email), minutes: CODE_MINUTES });
  }
  if (action === 'verify' && req.method === 'POST') {
    const session = await verifyCode(env, person, (await readJson(req, 1024)).code);
    await logEvent(env, person.name, a.id, 'code.verified', owner ? '' : 'colleague');
    return json({ session, expiresInHours: SESSION_MS / 3600_000 });
  }

  const signedIn = !needCode || (await hasSession(env, req, person));
  if (!signedIn) {
    if (!action && req.method === 'GET') return json({ needsCode: true, title: a.title, client: a.client_name, name: person.name, to: maskEmail(person.email), minutes: CODE_MINUTES });
    throw new HttpError(401, 'Enter the code we emailed you to continue.');
  }

  const helpers = async () => (await env.AUTHDB.prepare('SELECT * FROM collaborators WHERE respondent_id = ? AND revoked_at IS NULL ORDER BY invited_at').bind(r.id).all<HelperRow>()).results;

  if (!action && req.method === 'GET') {
    const t0 = now();
    if (owner && !r.opened_at) {
      await env.DB.prepare('UPDATE respondents SET opened_at = ? WHERE id = ?').bind(t0, r.id).run();
      await logEvent(env, r.name, a.id, 'opened');
    } else if (!owner) {
      const had = await env.DB.prepare('SELECT opened_at FROM collaborators WHERE id = ?').bind(person.id).first<{ opened_at: string | null }>();
      if (!had?.opened_at) {
        await env.DB.prepare('UPDATE collaborators SET opened_at = ? WHERE id = ?').bind(t0, person.id).run();
        await logEvent(env, person.name, a.id, 'opened', 'colleague of ' + r.name);
      }
    }
    const hs = await helpers();
    return json({
      title: a.title, client: a.client_name, notes: a.notes, due: a.due_date, assessor: a.assessor_name,
      respondent: { name: r.name, status: r.status, submittedAt: r.submitted_at },
      me: { kind: person.kind, name: person.name, email: person.email, canSubmit: owner, canInvite: owner },
      team: { owner: r.name, helpers: hs.map((x) => ({ id: x.id, name: x.name, ...(owner ? { email: x.email, openedAt: x.opened_at, invitedAt: x.invited_at } : {}), you: x.id === person.id })) },
      closed: a.status === 'closed', completedBy: other ? other.name : null, locked, turnstileSiteKey: locked || !owner ? null : await publicTurnstile(env, 'respond'),
      template: { description: def.description, responseHelp: def.responseHelp, answerScale: def.answerScale, footer: def.footer, sections: clientSections(def, only) },
      answers: await loadAnswers(env, r.id),
    });
  }

  // Cheap poll so colleagues see each other's saved answers.
  if (action === 'answers' && req.method === 'GET') {
    return json({ answers: await loadAnswers(env, r.id), locked, status: r.status });
  }

  if (action === 'answer' && req.method === 'PUT') {
    if (locked) throw new HttpError(409, r.status === 'submitted' ? `Already submitted. Ask ${a.assessor_name || 'the assessor'} to reopen it if something needs to change.` : lockedMsg);
    const b = await readJson(req, 16 * 1024);
    const qid = str(b.questionId, 40, 'Question', { required: true });
    if (!questionIds(def, only).includes(qid)) throw new HttpError(400, 'Unknown question');
    const hasAnswer = Object.prototype.hasOwnProperty.call(b, 'answer');
    const hasEvidence = Object.prototype.hasOwnProperty.call(b, 'evidence');
    if (!hasAnswer && !hasEvidence) throw new HttpError(400, 'Nothing to save');
    let answer: string | null = null;
    if (hasAnswer && b.answer !== null && b.answer !== '') {
      if (typeof b.answer !== 'string' || !def.answerScale.some((o) => o.value === b.answer)) throw new HttpError(400, 'That is not one of the answer options');
      answer = b.answer;
    }
    const evidence = hasEvidence ? str(b.evidence, 4000, 'Evidence', { trim: false }) : '';
    const t = now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO answers (respondent_id, question_id, answer, evidence, updated_at, updated_by) VALUES (?1,?2,?3,?4,?5,?8)
         ON CONFLICT(respondent_id, question_id) DO UPDATE SET
           answer = CASE WHEN ?6 THEN ?3 ELSE answer END, evidence = CASE WHEN ?7 THEN ?4 ELSE evidence END, updated_at = ?5, updated_by = ?8`,
      ).bind(r.id, qid, answer, evidence, t, hasAnswer ? 1 : 0, hasEvidence ? 1 : 0, person.name),
      env.DB.prepare("UPDATE respondents SET status = 'in_progress' WHERE id = ? AND status = 'invited'").bind(r.id),
    ]);
    return json({ savedAt: t });
  }

  if (action === 'submit' && req.method === 'POST') {
    if (!owner) throw new HttpError(403, `Only ${r.name} can submit. Let them know you are finished.`);
    if (locked) throw new HttpError(409, lockedMsg);
    const have = new Set((await env.AUTHDB.prepare('SELECT question_id FROM answers WHERE respondent_id = ? AND answer IS NOT NULL').bind(r.id).all<{ question_id: string }>()).results.map((x) => x.question_id));
    const missing = questionIds(def, only).filter((q) => !have.has(q));
    if (missing.length) throw new HttpError(400, `${missing.length === 1 ? '1 question still has' : missing.length + ' questions still have'} no answer. Every question needs an answer before you can submit. If something does not apply or you do not know, choose N/A or Unknown.`, 'incomplete');
    await requireTurnstile(env, req, 'respond', (await readJson(req, 4096)).turnstile);
    const t = now();
    // Atomic: if two people press Submit at the same moment, only the first counts.
    const won = await env.AUTHDB.prepare("UPDATE respondents SET status = 'submitted', submitted_at = ?1 WHERE id = ?2 AND NOT EXISTS (SELECT 1 FROM respondents WHERE assessment_id = ?3 AND status = 'submitted' AND revoked_at IS NULL)").bind(t, r.id, a.id).run();
    if (!won.meta.changes) throw new HttpError(409, 'Someone else has just submitted this questionnaire, so no more answers are needed.');
    await logEvent(env, r.name, a.id, 'submitted');
    const names = (await helpers()).map((x) => x.name);
    ctx.waitUntil((async () => {
      let extra: string[] = []; try { const v = JSON.parse(a.notify_ids || '[]'); if (Array.isArray(v)) extra = v.map(String); } catch { /* none */ }
      const ids = [...new Set([a.created_by, ...extra])];
      const people = (await env.DB.prepare(`SELECT email FROM admin_users WHERE active = 1 AND breakglass = 0 AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ email: string }>()).results;
      if (!people.length) return;
      const eb = await emailBrand(env, req); const base = eb.base;
      const msg = submitted({ ...eb, respondent: r.name, respondentEmail: r.email, title: a.title, client: a.client_name, url: `${base}/admin#/a/${a.id}`, helpers: names });
      const cfg = await loadEmailConfig(env);
      for (const p of people) await sendAndLog(env, cfg, { to: p.email, ...msg }, { assessmentId: a.id, respondentId: r.id, kind: 'submitted' });
    })());
    return json({ submittedAt: t });
  }

  // ---- colleagues (only the person the questionnaire was sent to manages them)
  if (action === 'invite' && req.method === 'POST') {
    if (!owner) throw new HttpError(403, `Only ${r.name} can invite colleagues.`);
    if (locked) throw new HttpError(409, 'This questionnaire is locked, so colleagues cannot be added.');
    const b = await readJson(req, 4096);
    const name = str(b.name, 100, 'Name', { required: true }), to = checkEmail(b.email, 'Email');
    if (to.endsWith('.invalid')) throw new HttpError(400, 'Enter a real email address.');
    const live = await helpers();
    if (to === r.email || live.some((x) => x.email === to)) throw new HttpError(400, 'That person already has access.');
    if (live.length >= MAX_HELPERS) throw new HttpError(400, `You can invite up to ${MAX_HELPERS} colleagues.`);
    const id = crypto.randomUUID(), tk = randomToken(32), t = now();
    await env.AUTHDB.prepare('INSERT INTO collaborators (id, respondent_id, name, email, token_hash, invited_at) VALUES (?,?,?,?,?,?)').bind(id, r.id, name, to, await sha256hex(tk), t).run();
    const eb = await emailBrand(env, req); const base = eb.base;
    const msg = collaboratorInvite({ ...eb, name, by: r.name, title: a.title, client: a.client_name, url: `${base}/r/${tk}`, due: a.due_date, code: needCode });
    const err = await sendAndLog(env, await loadEmailConfig(env), { to, ...msg }, { assessmentId: a.id, respondentId: r.id, kind: 'colleague' });
    if (err) {
      await env.AUTHDB.prepare('DELETE FROM collaborators WHERE id = ?').bind(id).run();
      throw new HttpError(502, 'We could not email that person. Check the address and try again.');
    }
    await env.AUTHDB.prepare('UPDATE collaborators SET last_sent_at = ? WHERE id = ?').bind(t, id).run();
    await logEvent(env, r.name, a.id, 'colleague.invited', to);
    return json({ id, name, email: to, invitedAt: t }, 201);
  }

  if (action === 'helpers' && subId) {
    if (!owner) throw new HttpError(403, `Only ${r.name} can manage colleagues.`);
    const h = (await helpers()).find((x) => x.id === subId);
    if (!h) throw new HttpError(404, 'Colleague not found');
    if (req.method === 'DELETE' && !subAction) {
      await env.AUTHDB.batch([
        env.AUTHDB.prepare('UPDATE collaborators SET revoked_at = ? WHERE id = ?').bind(now(), h.id),
        env.AUTHDB.prepare('DELETE FROM respondent_sessions WHERE person_id = ?').bind(h.id),
        env.AUTHDB.prepare('DELETE FROM respondent_codes WHERE person_id = ?').bind(h.id),
      ]);
      await logEvent(env, r.name, a.id, 'colleague.removed', h.email);
      return json({ ok: true });
    }
    if (req.method === 'POST' && subAction === 'resend') {
      if (locked) throw new HttpError(409, 'This questionnaire is locked.');
      const tk = randomToken(32);
      await env.AUTHDB.prepare('UPDATE collaborators SET token_hash = ? WHERE id = ?').bind(await sha256hex(tk), h.id).run();
      const eb = await emailBrand(env, req); const base = eb.base;
      const msg = collaboratorInvite({ ...eb, name: h.name, by: r.name, title: a.title, client: a.client_name, url: `${base}/r/${tk}`, due: a.due_date, code: needCode });
      const err = await sendAndLog(env, await loadEmailConfig(env), { to: h.email, ...msg }, { assessmentId: a.id, respondentId: r.id, kind: 'colleague' });
      if (err) throw new HttpError(502, 'We could not email that person. Try again shortly.');
      await env.AUTHDB.prepare('UPDATE collaborators SET last_sent_at = ? WHERE id = ?').bind(now(), h.id).run();
      return json({ sent: true });
    }
  }

  throw new HttpError(405, 'Method not allowed');
}
