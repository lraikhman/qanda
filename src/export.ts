import type { TemplateDef } from './template';
import type { ResponseSet } from './data';

/** CSV cell: quoted, and neutralised if a spreadsheet would read it as a formula. */
export function cell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
export const row = (cols: unknown[]) => cols.map(cell).join(',');

export function responsesCsv(meta: { client: string; title: string; date: string | null }, def: TemplateDef, rs: ResponseSet): string {
  const label = new Map(def.answerScale.map((o) => [o.value, o.label]));
  const lines = [row(['Client', 'Questionnaire', 'Assessment date', 'Section', 'Question ID', 'Question', 'Respondent', 'Respondent email', 'Respondent status', 'Answer', 'Evidence', 'Last updated'])];
  for (const s of def.sections) {
    if (s.kind !== 'questions') continue;
    for (const q of s.questions) {
      const per = rs.answers[q.id] ?? {};
      const people = rs.respondents.length ? rs.respondents : [];
      if (!people.length) lines.push(row([meta.client, meta.title, meta.date, s.title, q.id, q.text, '', '', '', '', '', '']));
      for (const p of people) {
        const a = per[p.id];
        lines.push(row([meta.client, meta.title, meta.date, s.title, q.id, q.text, p.name, p.email, p.status, a?.answer ? label.get(a.answer) ?? a.answer : '', a?.evidence ?? '', a?.updatedAt ?? '']));
      }
    }
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

export function findingsCsv(meta: { client: string; title: string }, rows: { question_id: string | null; finding: string; risk: string; priority: string; action_owner: string; due: string; status: string }[]): string {
  const lines = [row(['Client', 'Questionnaire', 'Question ID', 'Finding / evidence', 'Risk / impact', 'Priority', 'Action / owner', 'Due', 'Status'])];
  for (const f of rows) lines.push(row([meta.client, meta.title, f.question_id ?? '', f.finding, f.risk, f.priority, f.action_owner, f.due, f.status]));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}
