import { HttpError } from './http';

export interface AnswerOption { value: string; label: string }
export interface Question { id: string; text: string }
export interface Section {
  id: string; title: string; note?: string;
  /** 'questions' are answered by the client. 'findings' is the assessor's own table and is never shown to a client. */
  kind: 'questions' | 'findings';
  questions: Question[];
  columns?: string[];
}
export interface TemplateDef {
  schema: 1; slug: string; title: string; description: string; responseHelp: string;
  answerScale: AnswerOption[]; sections: Section[]; outcomeLabel: string; footer: string;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** Check an imported template and return a clean copy. Throws HttpError(400) with a message a person can act on. */
export function validateTemplate(input: unknown): TemplateDef {
  const bad = (m: string): never => { throw new HttpError(400, 'Template: ' + m); };
  if (!input || typeof input !== 'object') return bad('expected a JSON object');
  const t = input as Record<string, unknown>;
  const text = (v: unknown, max: number, name: string, req = true): string => {
    if (v === undefined || v === null || v === '') { if (req) bad(`${name} is required`); return ''; }
    if (typeof v !== 'string') return bad(`${name} must be text`);
    if (v.length > max) bad(`${name} is too long`);
    return v.trim();
  };
  const slug = text(t.slug, 60, 'slug');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) bad('slug may only use lower-case letters, digits and hyphens');
  const scaleIn = Array.isArray(t.answerScale) ? t.answerScale : bad('answerScale must be a list');
  if (!(scaleIn as unknown[]).length || (scaleIn as unknown[]).length > 8) bad('answerScale needs 1 to 8 options');
  const seenV = new Set<string>();
  const answerScale = (scaleIn as unknown[]).map((o, i) => {
    const r = (o ?? {}) as Record<string, unknown>;
    const value = text(r.value, 20, `answerScale[${i}].value`);
    if (!/^[a-z0-9_]+$/.test(value)) bad(`answerScale[${i}].value may only use lower-case letters, digits and _`);
    if (seenV.has(value)) bad(`answerScale value "${value}" is repeated`);
    seenV.add(value);
    return { value, label: text(r.label, 30, `answerScale[${i}].label`) };
  });
  const secIn = Array.isArray(t.sections) ? (t.sections as unknown[]) : bad('sections must be a list');
  if (!secIn.length || secIn.length > 40) bad('sections needs 1 to 40 entries');
  const seenS = new Set<string>(), seenQ = new Set<string>();
  let total = 0;
  const sections = secIn.map((s, i): Section => {
    const r = (s ?? {}) as Record<string, unknown>;
    const id = text(r.id, 32, `sections[${i}].id`);
    if (!ID_RE.test(id)) bad(`sections[${i}].id has characters that are not allowed`);
    if (seenS.has(id)) bad(`section id "${id}" is repeated`);
    seenS.add(id);
    const kind = r.kind === 'findings' ? 'findings' : 'questions';
    const qIn = Array.isArray(r.questions) ? (r.questions as unknown[]) : [];
    if (kind === 'questions' && !qIn.length) bad(`section "${id}" has no questions`);
    const questions = kind === 'findings' ? [] : qIn.map((q, j) => {
      const qr = (q ?? {}) as Record<string, unknown>;
      const qid = text(qr.id, 32, `section ${id} question ${j + 1} id`);
      if (!ID_RE.test(qid)) bad(`question id "${qid}" has characters that are not allowed`);
      if (seenQ.has(qid)) bad(`question id "${qid}" is repeated`);
      seenQ.add(qid);
      total++;
      return { id: qid, text: text(qr.text, 1000, `question ${qid} text`) };
    });
    const sec: Section = { id, title: text(r.title, 120, `section ${id} title`), kind, questions };
    const note = text(r.note, 600, `section ${id} note`, false);
    if (note) sec.note = note;
    if (kind === 'findings' && Array.isArray(r.columns)) sec.columns = (r.columns as unknown[]).slice(0, 8).map((c) => String(c).slice(0, 60));
    return sec;
  });
  if (total > 500) bad('too many questions (max 500)');
  if (!total) bad('it has no questions');
  return {
    schema: 1, slug, title: text(t.title, 150, 'title'),
    description: text(t.description, 1500, 'description', false), responseHelp: text(t.responseHelp, 500, 'responseHelp', false),
    answerScale, sections, outcomeLabel: text(t.outcomeLabel, 120, 'outcomeLabel', false) || 'Assessment outcome / exclusions',
    footer: text(t.footer, 600, 'footer', false),
  };
}

export const clientSections = (t: TemplateDef, only: string[] | null): Section[] =>
  t.sections.filter((s) => s.kind === 'questions' && (!only || only.includes(s.id)));

export const questionIds = (t: TemplateDef, only: string[] | null): string[] => clientSections(t, only).flatMap((s) => s.questions.map((q) => q.id));
