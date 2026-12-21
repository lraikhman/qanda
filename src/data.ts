import type { Env } from './env';
import { HttpError, now } from './http';
import { questionIds, type TemplateDef } from './template';

export interface AssessmentRow {
  id: string; template_id: string; title: string; client_name: string; assessor_name: string; assessment_date: string | null; due_date: string | null;
  status: 'open' | 'closed'; require_code?: number; notify_ids?: string; cc_emails?: string; notes: string; outcome: string; created_by: string; created_at: string; updated_at: string;
}
export interface RespondentRow {
  id: string; assessment_id: string; name: string; email: string; sections: string | null; status: 'invited' | 'in_progress' | 'submitted';
  invited_at: string; last_sent_at: string | null; opened_at: string | null; submitted_at: string | null; revoked_at: string | null;
}

export async function loadTemplate(env: Env, id: string): Promise<{ id: string; slug: string; version: number; def: TemplateDef }> {
  const r = await env.DB.prepare('SELECT id, slug, version, definition FROM templates WHERE id = ?').bind(id).first<{ id: string; slug: string; version: number; definition: string }>();
  if (!r) throw new HttpError(404, 'Template not found');
  return { id: r.id, slug: r.slug, version: r.version, def: JSON.parse(r.definition) as TemplateDef };
}

export async function loadAssessment(env: Env, id: string): Promise<AssessmentRow> {
  const a = await env.DB.prepare('SELECT * FROM assessments WHERE id = ?').bind(id).first<AssessmentRow>();
  if (!a) throw new HttpError(404, 'Assessment not found');
  return a;
}

export const parseSections = (s: string | null): string[] | null => (s ? (JSON.parse(s) as string[]) : null);

export async function respondentProgress(env: Env, assessmentId: string, def: TemplateDef) {
  const rs = (await env.DB.prepare('SELECT * FROM respondents WHERE assessment_id = ? ORDER BY invited_at, name').bind(assessmentId).all<RespondentRow>()).results;
  const counts = (await env.DB.prepare(
    'SELECT a.respondent_id AS rid, COUNT(a.answer) AS n FROM answers a JOIN respondents r ON r.id = a.respondent_id WHERE r.assessment_id = ? GROUP BY a.respondent_id',
  ).bind(assessmentId).all<{ rid: string; n: number }>()).results;
  const byId = new Map(counts.map((c) => [c.rid, c.n]));
  const cs = (await env.DB.prepare('SELECT c.id, c.respondent_id, c.name, c.email, c.invited_at, c.opened_at FROM collaborators c JOIN respondents r ON r.id = c.respondent_id WHERE r.assessment_id = ? AND c.revoked_at IS NULL ORDER BY c.invited_at').bind(assessmentId).all<{ id: string; respondent_id: string; name: string; email: string; invited_at: string; opened_at: string | null }>()).results;
  return rs.map((r) => ({
    id: r.id, name: r.name, email: r.email, sections: parseSections(r.sections), status: r.revoked_at ? ('revoked' as const) : r.status,
    invitedAt: r.invited_at, lastSentAt: r.last_sent_at, openedAt: r.opened_at, submittedAt: r.submitted_at,
    colleagues: cs.filter((c) => c.respondent_id === r.id).map((c) => ({ id: c.id, name: c.name, email: c.email, invitedAt: c.invited_at, openedAt: c.opened_at })),
    answered: byId.get(r.id) ?? 0, total: questionIds(def, parseSections(r.sections)).length,
  }));
}

export async function logEvent(env: Env, actor: string, assessmentId: string | null, kind: string, detail = ''): Promise<void> {
  await env.DB.prepare('INSERT INTO events (at, actor, assessment_id, kind, detail) VALUES (?,?,?,?,?)').bind(now(), actor, assessmentId, kind, detail.slice(0, 500)).run();
}

export interface ResponseSet {
  respondents: { id: string; name: string; email: string; status: string; submittedAt: string | null }[];
  answers: Record<string, Record<string, { answer: string | null; evidence: string; updatedAt: string }>>;
}

export async function loadResponses(env: Env, assessmentId: string): Promise<ResponseSet> {
  const rs = (await env.DB.prepare('SELECT id, name, email, status, submitted_at, revoked_at FROM respondents WHERE assessment_id = ? ORDER BY invited_at, name').bind(assessmentId).all<{ id: string; name: string; email: string; status: string; submitted_at: string | null; revoked_at: string | null }>()).results;
  const rows = (await env.DB.prepare(
    'SELECT a.respondent_id, a.question_id, a.answer, a.evidence, a.updated_at FROM answers a JOIN respondents r ON r.id = a.respondent_id WHERE r.assessment_id = ?',
  ).bind(assessmentId).all<{ respondent_id: string; question_id: string; answer: string | null; evidence: string; updated_at: string }>()).results;
  const answers: ResponseSet['answers'] = {};
  for (const r of rows) {
    if (!r.answer && !r.evidence) continue;
    (answers[r.question_id] ??= {})[r.respondent_id] = { answer: r.answer, evidence: r.evidence, updatedAt: r.updated_at };
  }
  return { respondents: rs.map((r) => ({ id: r.id, name: r.name, email: r.email, status: r.revoked_at ? 'revoked' : r.status, submittedAt: r.submitted_at })), answers };
}

export async function publicBase(env: Env, req: Request): Promise<string> {
  const { getSetting } = await import('./settings');
  const custom = await getSetting(env, 'app.public_url');
  return (custom || new URL(req.url).origin).replace(/\/+$/, '');
}
