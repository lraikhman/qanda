// Read-only view of one questionnaire version, as a client would see it (plus the assessor-only findings table, labelled).
import { h, api, fmtDate, plural, openPreview } from '../lib.js';

export async function templateView(id) {
  const t = await api('GET', '/api/admin/templates/' + encodeURIComponent(id));
  const d = t.definition;
  const latest = (await api('GET', '/api/admin/templates')).templates.find((x) => x.id === id);
  const qs = d.sections.filter((s) => s.kind !== 'findings').reduce((n, s) => n + s.questions.length, 0);
  return h('div', null,
    h('p', null, h('a', { href: '#/templates' }, '← Questionnaires')),
    h('div', { class: 'page-head' }, h('h1', null, d.title),
      h('p', { class: 'muted' }, `Version ${t.version}${latest?.latest ? ' (latest)' : ''} · ${plural(d.sections.length, 'section')}, ${plural(qs, 'question')}${latest ? ' · added ' + fmtDate(latest.createdAt) : ''}`)),
    h('div', { class: 'row action-row' },
      h('button', { class: 'btn btn-accent', type: 'button', onclick: () => openPreview(d) }, 'Preview as client'),
      latest?.latest ? h('a', { class: 'btn btn-gold', href: '#/new?t=' + id }, 'Use for a new assessment') : null,
      latest?.latest ? h('a', { class: 'btn btn-outline', href: '#/builder?t=' + id }, 'Edit (saves a new version)') : null),
    h('div', { class: 'panel section-panel' },
      d.description ? h('p', null, d.description) : null,
      d.responseHelp ? h('p', { class: 'muted' }, d.responseHelp) : null,
      h('p', null, h('strong', null, 'Answer choices: '), d.answerScale.map((o) => o.label).join(' · '))),
    d.sections.map((s, i) => h('div', { class: 'panel section-panel' },
      h('h2', null, `${i + 1}. ${s.title}`),
      s.note ? h('p', { class: 'muted' }, s.note) : null,
      s.kind === 'findings'
        ? h('p', { class: 'muted' }, 'Assessor-only findings table, never shown to the client. Columns: ' + (s.columns || []).join(', '))
        : h('ol', { class: 'tpl-questions' }, s.questions.map((q) => h('li', { value: undefined }, h('span', { class: 'builder-id' }, q.id), ' ', q.text))))),
    d.footer ? h('p', { class: 'muted' }, d.footer) : null);
}
