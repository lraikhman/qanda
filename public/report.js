import { h, api, fmtDate, fmtDateTime, errorBanner, applyBrand } from './lib.js';

const id = new URLSearchParams(location.search).get('id') || '';
const paper = document.getElementById('paper');
document.getElementById('print').addEventListener('click', () => print());

(async function () {
  const brand = await applyBrand();
  try {
    const d = await api('GET', `/api/admin/assessments/${encodeURIComponent(id)}`);
    const rs = await api('GET', `/api/admin/assessments/${encodeURIComponent(id)}/responses`);
    const def = d.template, a = d.assessment;
    document.title = `${a.clientName}: ${a.title}`;
    const people = rs.respondents.filter((p) => p.status !== 'revoked');
    const label = (v) => (def.answerScale.find((o) => o.value === v) || { label: v }).label;
    const covers = (p, sid) => { const r = d.respondents.find((x) => x.id === p.id); return !r.sections || r.sections.includes(sid); };
    const qsecs = def.sections.filter((s) => s.kind === 'questions');
    const multi = people.length > 1;

    const out = [
      h('h1', null, a.title),
      h('p', { class: 'muted' }, brand ? brand.name : ''),
      h('dl', { class: 'meta' },
        h('dt', null, 'Client'), h('dd', null, a.clientName),
        h('dt', null, 'Assessment date'), h('dd', null, a.assessmentDate ? fmtDate(a.assessmentDate) : ''),
        h('dt', null, 'Assessor'), h('dd', null, a.assessorName || ''),
        h('dt', null, 'Respondents'), h('dd', null, people.map((p) => `${p.name} (${p.status === 'submitted' ? 'submitted ' + fmtDateTime(p.submittedAt) : 'not submitted'})`).join('; ') || 'None')),
      def.description ? h('p', null, h('strong', null, 'Purpose: '), def.description) : null,
      def.responseHelp ? h('p', null, h('strong', null, 'Response options: '), def.responseHelp) : null,
    ];

    // summary
    const head = h('tr', null, h('th', null, 'Section'), def.answerScale.map((o) => h('th', { class: 'center' }, o.label)), h('th', { class: 'center' }, 'Not answered'));
    const rows = qsecs.map((s) => {
      const counts = Object.fromEntries(def.answerScale.map((o) => [o.value, 0])); let none = 0;
      for (const q of s.questions) for (const p of people) {
        if (!covers(p, s.id)) continue;
        const v = rs.answers[q.id]?.[p.id]?.answer;
        if (v && v in counts) counts[v]++; else none++;
      }
      return h('tr', null, h('td', null, s.title), def.answerScale.map((o) => h('td', { class: 'center' }, String(counts[o.value]))), h('td', { class: 'center' }, String(none)));
    });
    out.push(h('h2', null, 'Summary'), h('table', null, h('thead', null, head), h('tbody', null, rows)));
    if (multi) out.push(h('p', { class: 'evi' }, `Counts are of answers given, across ${people.length} respondents.`));

    // detail
    for (const s of qsecs) {
      const body = s.questions.map((q) => {
        const lines = people.filter((p) => covers(p, s.id)).map((p) => {
          const x = rs.answers[q.id]?.[p.id];
          return h('span', { class: 'ans' }, multi ? h('span', { class: 'muted' }, p.name + ': ') : null, h('b', null, x?.answer ? label(x.answer) : 'No answer'), x?.evidence ? h('span', { class: 'evi' }, ' \u2013 ' + x.evidence) : null);
        });
        return h('tr', null, h('td', { class: 'num' }, q.id), h('td', null, q.text), h('td', null, lines));
      });
      out.push(h('h2', null, s.title), s.note ? h('p', { class: 'evi' }, s.note) : null,
        h('table', null, h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'Security question'), h('th', null, 'Response / evidence'))), h('tbody', null, body)));
    }

    // findings
    out.push(h('h2', null, 'Security findings and actions'));
    out.push(d.findings.length
      ? h('table', null, h('thead', null, h('tr', null, ['Finding / evidence', 'Risk / impact', 'Priority', 'Action / owner', 'Due', 'Status'].map((t) => h('th', null, t)))),
        h('tbody', null, d.findings.map((f) => h('tr', null, h('td', { class: 'evi' }, f.finding), h('td', null, f.risk), h('td', null, f.priority), h('td', null, f.actionOwner), h('td', null, f.due ? fmtDate(f.due) : ''), h('td', null, f.status)))))
      : h('p', { class: 'evi' }, 'No findings recorded.'));
    out.push(h('h2', null, def.outcomeLabel || 'Assessment outcome / exclusions'), h('div', { class: 'outcome' }, a.outcome || ''));
    out.push(h('p', { class: 'foot' }, def.footer || 'Questionnaire responses are not independently verified security findings.', ` Generated ${fmtDateTime(new Date().toISOString())}.`));
    paper.replaceChildren(...out.filter(Boolean));
  } catch (e) { paper.replaceChildren(errorBanner(e.message)); }
})();
