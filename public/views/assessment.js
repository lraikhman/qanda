import { h, api, errorBanner, fmtDate, fmtDateTime, dateField, plural, renderBars, kebab, copyText } from '../lib.js';
import { QAModal } from '../modal.js';
import { state } from '../state.js';
import { peopleEditor, sendResults } from './people.js';

const rerender = () => dispatchEvent(new HashChangeEvent('hashchange'));
const ANSWER_BADGE = { yes: 'badge-positive', partial: 'badge-pending', no: 'badge-negative', unknown: 'badge-info', na: '' };
const STATUS = { invited: ['Invited', ''], in_progress: ['In progress', 'badge-pending'], submitted: ['Submitted', 'badge-positive'], revoked: ['Revoked', 'badge-negative'] };
const TABS = [['people', 'People and progress'], ['responses', 'Responses'], ['findings', 'Findings'], ['activity', 'Activity'], ['details', 'Details']];
const PRIORITIES = ['', 'Critical', 'High', 'Medium', 'Low'];
const FSTATUS = ['', 'Open', 'In progress', 'Done', 'Accepted risk'];

const answerLabel = (def, v) => (def.answerScale.find((o) => o.value === v) || { label: v }).label;
const badge = (def, v) => h('span', { class: 'badge ' + (ANSWER_BADGE[v] ?? '') }, answerLabel(def, v));

export async function assessmentView(id, tab) {
  const d = await api('GET', `/api/admin/assessments/${id}`);
  if (!TABS.some(([k]) => k === tab)) tab = 'people';
  const a = d.assessment;
  const base = `/api/admin/assessments/${id}`;
  const body = h('div');
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([k, label]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': k === tab ? 'true' : 'false', onclick: () => { location.hash = `#/a/${id}/${k}`; } }, label)));

  const head = h('div', { class: 'page-head' },
    h('div', { class: 'breadcrumb' }, h('a', { href: '#/' }, 'Assessments')),
    h('div', { class: 'row between' }, h('h1', null, a.clientName), h('span', { class: 'badge ' + (a.status === 'open' ? 'badge-info' : '') }, a.status === 'open' ? 'Open' : 'Closed')),
    h('p', { class: 'muted' }, [a.title, `v${a.templateVersion}`, a.assessmentDate ? 'Assessed ' + fmtDate(a.assessmentDate) : '', a.dueDate ? 'Due ' + fmtDate(a.dueDate) : '', a.assessorName ? 'Assessor ' + a.assessorName : ''].filter(Boolean).join(' \u00b7 ')),
    h('div', { class: 'row' },
      h('a', { class: 'btn btn-accent btn-sm', href: `/admin/report?id=${id}`, target: '_blank', rel: 'noopener' }, 'Print / PDF report'),
      h('a', { class: 'btn btn-outline btn-sm', href: `${base}/export.csv` }, 'Answers CSV'),
      h('a', { class: 'btn btn-outline btn-sm', href: `${base}/export.csv?what=findings` }, 'Findings CSV'),
      h('a', { class: 'btn btn-outline btn-sm', href: `${base}/export.json` }, 'JSON')));

  const panel = { people: peoplePanel, responses: responsesPanel, findings: findingsPanel, activity: activityPanel, details: detailsPanel }[tab];
  body.append(await panel(d, id, base));
  return h('div', null, head, tabs, body);
}

// ------------------------------------------------------------------ people and progress
async function peoplePanel(d, id, base) {
  const def = d.template;
  const live = d.respondents.filter((r) => r.status !== 'revoked');
  const rs = await api('GET', `${base}/responses`);
  const submitted = live.filter((r) => r.status === 'submitted').length;
  const done = live.reduce((n, r) => n + r.answered, 0), tot = live.reduce((n, r) => n + r.total, 0);
  const pct = tot ? Math.round((done / tot) * 100) : 0;

  // coverage per section: answered pairs / possible pairs over the people who cover that section
  const bars = def.sections.filter((s) => s.kind === 'questions').map((s) => {
    let possible = 0, got = 0;
    for (const r of live) {
      if (r.sections && !r.sections.includes(s.id)) continue;
      possible += s.questions.length;
      for (const q of s.questions) if (rs.answers[q.id]?.[r.id]?.answer) got++;
    }
    return [s.title, possible ? Math.round((got / possible) * 100) : 0, possible ? `${got}/${possible}` : 'nobody assigned'];
  });
  const barBox = h('div'); renderBars(barBox, bars, '', 100);

  const rows = d.respondents.map((r) => {
    let [label, cls] = STATUS[r.status] || [r.status, ''];
    if (submitted && r.status !== 'submitted' && r.status !== 'revoked') { label = 'Not needed'; cls = ''; }
    const items = [
      { label: 'Email the link again', onclick: async () => {
        if (!(await QAModal.confirm('Email a new link?', `${r.name} gets a new email. This makes a new link, so the one they were sent before stops working. Answers already saved are kept.`, { confirmLabel: 'Send email' }))) return;
        try {
          const x = await api('POST', `/api/admin/people/${r.id}/resend`, {});
          if (x.sent) await QAModal.alert('Email sent', `Sent to ${r.email}.`);
          else await QAModal.open({ title: 'Not emailed', body: sendResults([{ name: r.name, email: r.email, sent: false, error: x.error, link: x.link }]), buttons: [{ label: 'Close', tier: 'outline', value: true }] });
          rerender();
        } catch (e) { await QAModal.alert('Could not send', e.message); }
      } },
      { label: r.status === 'revoked' ? 'Restore with a new link' : 'Get a new link to copy', onclick: async () => {
        try {
          const x = await api('POST', `/api/admin/people/${r.id}/link`, {});
          const box = h('div', { class: 'link-box' }, h('input', { type: 'text', readonly: true, value: x.link, 'aria-label': 'Link' }), h('button', { class: 'btn btn-outline', type: 'button', onclick: async (e) => { await copyText(x.link); e.target.textContent = 'Copied'; } }, 'Copy'));
          await QAModal.open({ title: 'New link for ' + r.name, body: h('div', null, h('p', null, 'Any earlier link for this person no longer works. This one is shown only now.'), box), buttons: [{ label: 'Done', tier: 'accent', value: true }] });
          rerender();
        } catch (e) { await QAModal.alert('Could not make a link', e.message); }
      } },
    ];
    if (r.status === 'submitted') items.push({ label: 'Reopen for changes', onclick: async () => { try { await api('POST', `/api/admin/people/${r.id}/reopen`, {}); rerender(); } catch (e) { await QAModal.alert('Could not reopen', e.message); } } });
    if (r.status !== 'revoked') items.push('sep', { label: 'Withdraw their link', danger: true, onclick: async () => {
      if (!(await QAModal.confirm('Withdraw this link?', `${r.name} will no longer be able to open the questionnaire. Their saved answers are kept.`, { confirmLabel: 'Withdraw', danger: true }))) return;
      try { await api('POST', `/api/admin/people/${r.id}/revoke`, {}); rerender(); } catch (e) { await QAModal.alert('Could not withdraw', e.message); }
    } });
    const sectionNote = r.sections ? h('div', { class: 'muted' }, 'Only: ' + r.sections.map((sid) => (def.sections.find((s) => s.id === sid) || {}).title || sid).join(', ')) : null;
    return h('tr', null,
      h('td', null, h('strong', null, r.name), h('div', { class: 'muted' }, r.email), sectionNote,
        r.colleagues.length ? h('div', { class: 'muted' }, 'Also working on it: ' + r.colleagues.map((c) => c.name).join(', ')) : null),
      h('td', { 'data-label': 'Status' }, h('span', { class: 'badge ' + cls }, label)),
      h('td', { 'data-label': 'Answered' }, `${r.answered} of ${r.total}`),
      h('td', { 'data-label': 'Last emailed' }, r.lastSentAt ? fmtDateTime(r.lastSentAt) : 'Never'),
      h('td', { 'data-label': 'Submitted' }, r.submittedAt ? fmtDateTime(r.submittedAt) : ''),
      h('td', { class: 'kebab-cell' }, kebab(items).firstChild));
  });

  return h('div', null,
    a_banner(d),
    h('div', { class: 'stat-cards' },
      h('div', { class: 'stat-card panel' }, h('div', { class: 'value' }, String(live.length)), h('div', { class: 'label' }, 'People invited')),
      h('div', { class: 'stat-card panel' }, h('div', { class: 'value' }, submitted ? 'Yes' : 'No'), h('div', { class: 'label' }, 'Submitted (one is enough)')),
      h('div', { class: 'stat-card panel' }, h('div', { class: 'value' }, pct + '%'), h('div', { class: 'label' }, 'Questions answered')),
      h('div', { class: 'stat-card panel' }, h('div', { class: 'value' }, String(def.sections.reduce((n, s) => n + s.questions.length, 0))), h('div', { class: 'label' }, 'Questions in the template'))),
    h('div', { class: 'panel section-panel' },
      h('div', { class: 'row between' }, h('h2', null, 'People'), d.assessment.status === 'open' ? h('button', { class: 'btn btn-accent btn-sm', type: 'button', onclick: () => addPeopleModal(d, id, base) }, 'Add people') : null),
      d.respondents.length
        ? h('div', { class: 'stack-table table-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Person', 'Status', 'Answered', 'Last emailed', 'Submitted', ''].map((x) => h('th', null, x)))), h('tbody', null, rows)))
        : h('p', { class: 'empty' }, 'Nobody has been invited yet.')),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Answered, by section'), barBox));
}
const a_banner = (d) => (d.assessment.status === 'closed' ? errorBanner('This assessment is closed. Clients can still open their link but cannot change answers. Reopen it under Details.', 'info') : null);

async function addPeopleModal(d, id, base) {
  const editor = peopleEditor(d.template.sections);
  const msg = h('textarea', { id: 'addmsg', maxlength: 1500, placeholder: 'Optional personal message added to the email' });
  const send = h('input', { type: 'checkbox', id: 'addsend', checked: !!state.settings.email.configured, disabled: !state.settings.email.configured });
  const err = h('div');
  let results = null;
  const ok = await QAModal.open({
    title: 'Add people', wide: true, dismissValue: false,
    body: h('div', null, editor.el, h('div', { class: 'field' }, h('label', { for: 'addmsg' }, 'Message (optional)'), msg), h('div', { class: 'checkbox-field' }, send, h('label', { for: 'addsend' }, 'Email the invitations now')), err),
    buttons: [{ label: 'Cancel', tier: 'outline', value: false }, {
      label: 'Add', tier: 'gold', value: true,
      beforeClose: async () => {
        err.replaceChildren();
        try { const people = editor.get(); const r = await api('POST', `${base}/people`, { people, message: msg.value, send: send.checked }); results = r.people; }
        catch (e) { err.replaceChildren(errorBanner(e.message)); return false; }
      },
    }],
  });
  if (ok && results && results.some((p) => !p.sent)) await QAModal.open({ title: 'Added', body: sendResults(results), buttons: [{ label: 'Close', tier: 'accent', value: true }] });
  if (ok) rerender();
}

// ------------------------------------------------------------------ responses
async function responsesPanel(d, id, base) {
  const def = d.template;
  const rs = await api('GET', `${base}/responses`);
  const people = rs.respondents.filter((r) => r.status !== 'revoked');
  const inFindings = new Set(d.findings.map((f) => f.questionId).filter(Boolean));
  const secSel = h('select', { id: 'fsec', 'aria-label': 'Section' }, h('option', { value: '' }, 'All sections'), def.sections.filter((s) => s.kind === 'questions').map((s) => h('option', { value: s.id }, s.title)));
  const filt = h('select', { id: 'ffil', 'aria-label': 'Show' },
    h('option', { value: '' }, 'All questions'), h('option', { value: 'gaps' }, 'Gaps (Partial, No or Unknown)'), h('option', { value: 'differ' }, 'Where people disagree'), h('option', { value: 'open' }, 'Not answered by everyone'));
  const list = h('div');
  const note = h('div');
  const GAP = new Set(['partial', 'no', 'unknown']);

  function paint() {
    list.replaceChildren();
    let shown = 0;
    for (const s of def.sections) {
      if (s.kind !== 'questions' || (secSel.value && s.id !== secSel.value)) continue;
      const cards = [];
      for (const q of s.questions) {
        const per = rs.answers[q.id] || {};
        const who = people.filter((p) => { const r = d.respondents.find((x) => x.id === p.id); return !r.sections || r.sections.includes(s.id); });
        const given = who.map((p) => per[p.id]?.answer).filter(Boolean);
        const differs = new Set(given).size > 1;
        const gap = given.some((v) => GAP.has(v));
        if (filt.value === 'gaps' && !gap) continue;
        if (filt.value === 'differ' && !differs) continue;
        if (filt.value === 'open' && given.length === who.length) continue;
        shown++;
        const lines = who.length ? who.map((p) => {
          const a = per[p.id];
          return h('div', { class: 'row' }, a?.answer ? badge(def, a.answer) : h('span', { class: 'badge' }, 'No answer'), h('strong', null, p.name), a?.evidence ? h('span', { class: 'muted grow' }, a.evidence) : null);
        }) : [h('p', { class: 'muted' }, 'Nobody is assigned to this section.')];
        const add = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, inFindings.has(q.id) ? 'In findings' : 'Add to findings');
        add.disabled = inFindings.has(q.id);
        add.addEventListener('click', async () => {
          const parts = who.map((p) => { const a = per[p.id]; return a?.answer ? `${p.name}: ${answerLabel(def, a.answer)}${a.evidence ? ' (' + a.evidence + ')' : ''}` : null; }).filter(Boolean);
          try {
            await api('POST', `${base}/findings`, { questionId: q.id, finding: `${q.id} ${q.text}${parts.length ? '\n' + parts.join('\n') : ''}`.slice(0, 2000) });
            inFindings.add(q.id); add.textContent = 'In findings'; add.disabled = true;
            note.replaceChildren(errorBanner('Added to the Findings tab. Fill in the risk, priority and action there.', 'ok'));
          } catch (e) { note.replaceChildren(errorBanner(e.message)); }
        });
        cards.push(h('div', { class: 'q' + (differs ? ' divergent' : '') },
          h('div', { class: 'q-head' }, h('span', { class: 'q-num' }, q.id), h('span', { class: 'q-text' }, q.text)),
          h('div', { class: 'stack' }, lines), h('div', { class: 'row end' }, differs ? h('span', { class: 'badge badge-pending' }, 'Answers differ') : null, add)));
      }
      if (cards.length) list.append(h('h2', null, s.title), ...cards);
    }
    if (!shown) list.append(h('div', { class: 'panel empty' }, people.length ? 'Nothing matches.' : 'Nobody has been invited yet.'));
  }
  secSel.addEventListener('change', paint); filt.addEventListener('change', paint);
  paint();
  return h('div', null, h('div', { class: 'row' }, h('div', { class: 'grow' }, secSel), h('div', { class: 'grow' }, filt)), note, list);
}

// ------------------------------------------------------------------ findings
const select = (id, opts, v) => h('select', { id }, opts.map((o) => h('option', { value: o, selected: o === v }, o || 'Not set')));

async function findingModal(base, f) {
  const finding = h('textarea', { id: 'ff', maxlength: 2000, value: f?.finding || '' });
  const risk = h('textarea', { id: 'fr', maxlength: 2000, value: f?.risk || '' });
  const pri = select('fp', PRIORITIES, f?.priority || '');
  const act = h('textarea', { id: 'fa', maxlength: 1000, value: f?.actionOwner || '' });
  const due = dateField('fd', /^\d{4}-\d{2}-\d{2}$/.test(f?.due || '') ? f.due : '');
  const st = select('fs', FSTATUS, f?.status || '');
  const err = h('div');
  const row = (lab, id, el) => h('div', { class: 'field' }, h('label', { for: id }, lab), el);
  const ok = await QAModal.open({
    title: f ? 'Edit finding' : 'Add finding', wide: true, dismissValue: false,
    body: h('div', null, row('Finding / evidence', 'ff', finding), row('Risk / impact', 'fr', risk),
      h('div', { class: 'field-row' }, row('Priority', 'fp', pri), row('Status', 'fs', st)), row('Action / owner', 'fa', act), row('Due', 'fd', due.el), err),
    buttons: [{ label: 'Cancel', tier: 'outline', value: false }, {
      label: 'Save', tier: 'gold', value: true,
      beforeClose: async () => {
        err.replaceChildren();
        const dueIso = due.get();
        if (dueIso === null) { err.replaceChildren(errorBanner('Due: ' + due.error())); return false; }
        const payload = { finding: finding.value, risk: risk.value, priority: pri.value, actionOwner: act.value, due: dueIso, status: st.value, questionId: f?.questionId || undefined };
        try { if (f) await api('PATCH', `/api/admin/findings/${f.id}`, payload); else await api('POST', `${base}/findings`, payload); }
        catch (e) { err.replaceChildren(errorBanner(e.message)); return false; }
      },
    }],
  });
  if (ok) rerender();
}

async function findingsPanel(d, id, base) {
  const rows = d.findings.map((f) => h('tr', null,
    h('td', { class: 'prewrap' }, f.finding || ''), h('td', { 'data-label': 'Risk / impact' }, f.risk || ''),
    h('td', { 'data-label': 'Priority' }, f.priority ? h('span', { class: 'badge ' + (f.priority === 'Critical' || f.priority === 'High' ? 'badge-negative' : f.priority === 'Medium' ? 'badge-pending' : 'badge-info') }, f.priority) : ''),
    h('td', { 'data-label': 'Action / owner' }, f.actionOwner || ''),
    h('td', { 'data-label': 'Due' }, f.due ? fmtDate(f.due) : ''), h('td', { 'data-label': 'Status' }, f.status || ''),
    h('td', { class: 'kebab-cell' }, kebab([
      { label: 'Edit', onclick: () => findingModal(base, f) }, 'sep',
      { label: 'Delete', danger: true, onclick: async () => {
        if (!(await QAModal.confirm('Delete this finding?', 'It is removed from the assessment and the report.', { confirmLabel: 'Delete', danger: true }))) return;
        try { await api('DELETE', `/api/admin/findings/${f.id}`); rerender(); } catch (e) { await QAModal.alert('Could not delete', e.message); }
      } },
    ]).firstChild)));
  const outcome = h('textarea', { id: 'outcome', maxlength: 4000, value: d.assessment.outcome || '', placeholder: 'What was assessed, what was excluded, and any limits on the result' });
  const out = h('div');
  return h('div', null,
    h('div', { class: 'panel section-panel' },
      h('div', { class: 'row between' }, h('h2', null, 'Security findings and actions'), h('button', { class: 'btn btn-accent btn-sm', type: 'button', onclick: () => findingModal(base, null) }, 'Add finding')),
      h('p', { class: 'muted' }, 'Written by the assessor. Clients never see this table. Use \u201cAdd to findings\u201d on the Responses tab to start one from an answer.'),
      rows.length ? h('div', { class: 'stack-table table-wrap' }, h('table', null, h('thead', null, h('tr', null, ['Finding / evidence', 'Risk / impact', 'Priority', 'Action / owner', 'Due', 'Status', ''].map((x) => h('th', null, x)))), h('tbody', null, rows))) : h('p', { class: 'empty' }, 'No findings yet.')),
    h('div', { class: 'panel section-panel' }, h('h2', null, d.template.outcomeLabel || 'Assessment outcome / exclusions'),
      h('div', { class: 'field' }, outcome), out,
      h('button', { class: 'btn btn-gold', type: 'button', onclick: async () => {
        try { await api('PATCH', base, { outcome: outcome.value }); out.replaceChildren(errorBanner('Saved.', 'ok')); } catch (e) { out.replaceChildren(errorBanner(e.message)); }
      } }, 'Save outcome')),
    d.template.footer ? h('p', { class: 'hint' }, d.template.footer) : null);
}

// ------------------------------------------------------------------ activity
async function activityPanel(d, id, base) {
  const x = await api('GET', `${base}/activity`);
  return h('div', null,
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Emails'),
      x.emails.length ? h('div', { class: 'stack-table table-wrap' }, h('table', null, h('thead', null, h('tr', null, ['When', 'To', 'Kind', 'Result'].map((t) => h('th', null, t)))),
        h('tbody', null, x.emails.map((m) => h('tr', null, h('td', null, fmtDateTime(m.at)), h('td', { 'data-label': 'To' }, m.to), h('td', { 'data-label': 'Kind' }, m.kind),
          h('td', { 'data-label': 'Result' }, m.ok ? h('span', { class: 'badge badge-positive' }, 'Sent') : h('span', null, h('span', { class: 'badge badge-negative' }, 'Failed'), ' ', m.error))))))) : h('p', { class: 'empty' }, 'No emails yet.')),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'History'),
      x.events.length ? h('div', { class: 'stack-table table-wrap' }, h('table', null, h('thead', null, h('tr', null, ['When', 'Who', 'What'].map((t) => h('th', null, t)))),
        h('tbody', null, x.events.map((e) => h('tr', null, h('td', null, fmtDateTime(e.at)), h('td', { 'data-label': 'Who' }, e.actor), h('td', { 'data-label': 'What' }, e.kind + (e.detail ? ': ' + e.detail : ''))))))) : h('p', { class: 'empty' }, 'Nothing yet.')));
}

// ------------------------------------------------------------------ details
async function detailsPanel(d, id, base) {
  const a = d.assessment;
  const client = h('input', { type: 'text', id: 'dc', value: a.clientName });
  const title = h('input', { type: 'text', id: 'dt', value: a.title });
  const adate = dateField('dad', a.assessmentDate || ''), due = dateField('ddue', a.dueDate || '');
  const note = h('textarea', { id: 'dn', maxlength: 2000, value: a.notes || '' });
  const needCode = h('input', { type: 'checkbox', id: 'dcode', checked: a.requireCode });
  const admins = (await api('GET', '/api/admin/users')).users.filter((u) => u.active && !u.breakglass);
  const picked = new Set(a.notifyIds || []);
  const notifyBox = h('div', { class: 'notify-list' }, admins.map((u, i) => {
    const cb = h('input', { type: 'checkbox', id: 'nt' + i, checked: picked.has(u.id) });
    cb.addEventListener('change', () => { cb.checked ? picked.add(u.id) : picked.delete(u.id); });
    return h('div', { class: 'checkbox-field' }, cb, h('label', { for: 'nt' + i }, `${u.name || u.email} `, h('span', { class: 'muted' }, u.email)));
  }));
  const cc = h('input', { type: 'text', id: 'dcc', autocomplete: 'off', value: (a.ccEmails || []).join(', '), placeholder: 'name@example.com, another@example.com' });
  const out = h('div');
  const row = (l, i, e) => h('div', { class: 'field' }, h('label', { for: i }, l), e);
  return h('div', null,
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Assessment details'),
      h('div', { class: 'field-row' }, row('Client name', 'dc', client), row('Title', 'dt', title)),
      h('div', { class: 'field-row' }, row('Assessment date', 'dad', adate.el), row('Please answer by', 'ddue', due.el)),
      row('Note to the client', 'dn', note),
      h('div', { class: 'field' }, h('label', { for: 'dcc' }, 'Send a summary to (optional)'), cc, h('p', { class: 'hint' }, 'They get one summary email when invitations are sent, naming who was invited. It has no personal links, and they are not added as a respondent.')),
      h('div', { class: 'checkbox-field' }, needCode, h('label', { for: 'dcode' }, 'Confirm each person with a code emailed to them when they open their link')),
      h('div', { class: 'field' }, h('label', null, 'Also email when someone submits'), h('p', { class: 'hint' }, 'The person who created this assessment is always emailed. Tick anyone else who should be told too.'), notifyBox),
      out,
      h('button', { class: 'btn btn-gold', type: 'button', onclick: async () => {
        const ad = adate.get(), du = due.get();
        if (ad === null || du === null) { out.replaceChildren(errorBanner('Check the dates: ' + (adate.error() || due.error()))); return; }
        try { await api('PATCH', base, { clientName: client.value, title: title.value, assessmentDate: ad, dueDate: du, notes: note.value, requireCode: needCode.checked, ccEmails: cc.value, notifyIds: [...picked] }); out.replaceChildren(errorBanner('Saved.', 'ok')); }
        catch (e) { out.replaceChildren(errorBanner(e.message)); }
      } }, 'Save details')),
    h('div', { class: 'panel section-panel' }, h('h2', null, a.status === 'open' ? 'Close this assessment' : 'Reopen this assessment'),
      h('p', { class: 'muted' }, a.status === 'open' ? 'Closing stops clients changing their answers. Nothing is deleted.' : 'Clients will be able to change answers again (unless they have submitted).'),
      h('button', { class: 'btn btn-outline', type: 'button', onclick: async () => { try { await api('PATCH', base, { status: a.status === 'open' ? 'closed' : 'open' }); rerender(); } catch (e) { await QAModal.alert('Could not change status', e.message); } } }, a.status === 'open' ? 'Close assessment' : 'Reopen assessment')),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Delete this assessment'),
      h('p', { class: 'muted' }, 'Removes the assessment, every answer, every link and the findings. This cannot be undone. Export first if you need a copy.'),
      h('button', { class: 'btn btn-danger', type: 'button', onclick: async () => {
        const typed = await QAModal.prompt('Delete ' + a.clientName + '?', `Type the client name (${a.clientName}) to confirm.`, { confirmLabel: 'Delete forever', validate: (v) => (v.trim() === a.clientName ? '' : 'That does not match the client name') });
        if (typed === null) return;
        try { await api('DELETE', base); location.hash = '#/'; } catch (e) { await QAModal.alert('Could not delete', e.message); }
      } }, 'Delete assessment')));
}
