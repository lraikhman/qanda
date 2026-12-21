import { h, api, errorBanner, fmtDate, fmtDateTime, dateField, today, plural } from '../lib.js';
import { state } from '../state.js';
import { peopleEditor, sendResults } from './people.js';

export async function assessmentsView() {
  const { assessments } = await api('GET', '/api/admin/assessments');
  const open = assessments.filter((a) => a.status === 'open');
  const waiting = open.filter((a) => !a.submitted).length;
  const rows = assessments.map((a) => h('tr', null,
    h('td', null, h('a', { href: '#/a/' + a.id }, h('strong', null, a.clientName)), h('div', { class: 'muted' }, a.title)),
    h('td', { 'data-label': 'Status' }, h('span', { class: 'badge ' + (a.status === 'open' ? 'badge-info' : '') }, a.status === 'open' ? 'Open' : 'Closed')),
    h('td', { 'data-label': 'Responses' }, a.submitted ? h('span', { class: 'badge badge-positive' }, 'Submitted') : h('span', { class: 'muted' }, `Waiting (${plural(a.people, 'person', 'people')} invited)`), a.submitted && a.submittedBy ? h('div', { class: 'muted' }, 'by ' + a.submittedBy) : null),
    h('td', { 'data-label': 'Due' }, a.dueDate ? fmtDate(a.dueDate) : ''),
    h('td', { 'data-label': 'Last activity' }, a.lastAnswerAt ? fmtDateTime(a.lastAnswerAt) : fmtDateTime(a.createdAt))));
  return h('div', null,
    h('div', { class: 'page-head' }, h('h1', null, 'Assessments'), h('p', { class: 'muted' }, 'Send a questionnaire to a client, then follow the answers as they come in.'),
      h('div', { class: 'row' }, h('a', { class: 'btn btn-gold', href: '#/new' }, 'New assessment'))),
    state.settings && !state.settings.email.configured ? errorBanner('Email is not set up yet, so invitations cannot be sent. You can still create assessments and copy each person\u2019s link. Set up SES under Settings.', 'warn') : null,
    h('div', { class: 'stat-cards' },
      h('div', { class: 'stat-card panel' }, h('div', { class: 'value' }, String(open.length)), h('div', { class: 'label' }, 'Open assessments')),
      h('div', { class: 'stat-card panel' }, h('div', { class: 'value' }, String(waiting)), h('div', { class: 'label' }, 'Waiting for a submission')),
      h('div', { class: 'stat-card panel' }, h('div', { class: 'value' }, String(assessments.length)), h('div', { class: 'label' }, 'Assessments in total'))),
    assessments.length
      ? h('div', { class: 'panel section-panel' }, h('div', { class: 'stack-table table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Client'), h('th', null, 'Status'), h('th', null, 'Responses'), h('th', null, 'Due'), h('th', null, 'Last activity'))), h('tbody', null, rows))))
      : h('div', { class: 'panel empty' }, 'No assessments yet. Create the first one.'));
}

export async function newAssessmentView() {
  const { templates } = await api('GET', '/api/admin/templates');
  const latest = templates.filter((t) => t.latest);
  if (!latest.length) return h('div', null, h('div', { class: 'page-head' }, h('h1', null, 'New assessment')), h('div', { class: 'panel empty' }, 'There are no questionnaires yet. ', h('a', { href: '#/builder' }, 'Build one'), ' or ', h('a', { href: '#/templates' }, 'import one'), ' first.'));
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('t');
  const tpl = h('select', { id: 'tpl' }, latest.map((t) => h('option', { value: t.id, selected: t.id === want }, `${t.title} (v${t.version}, ${plural(t.questions, 'question')})`)));
  const client = h('input', { type: 'text', id: 'client', autocomplete: 'off' });
  const title = h('input', { type: 'text', id: 'title', autocomplete: 'off', placeholder: 'Leave blank to use the questionnaire name' });
  const adate = dateField('adate', today());
  const due = dateField('due', '');
  const note = h('textarea', { id: 'note', maxlength: 2000, placeholder: 'Shown on the form and in the invitation. For example, what the assessment is for and who to contact.' });
  const message = h('textarea', { id: 'msg', maxlength: 1500, placeholder: 'Optional personal message added to the email' });
  const cc = h('input', { type: 'text', id: 'cc', autocomplete: 'off', placeholder: 'name@example.com, another@example.com' });
  const send = h('input', { type: 'checkbox', id: 'send', checked: !!state.settings.email.configured, disabled: !state.settings.email.configured });
  const needCode = h('input', { type: 'checkbox', id: 'needcode', checked: true });
  const out = h('div');
  const body = h('div', { class: 'stack' });
  let editor = null;

  async function loadPeople() {
    const t = await api('GET', '/api/admin/templates/' + tpl.value);
    editor = peopleEditor(t.definition.sections);
    peopleSlot.replaceChildren(editor.el);
  }
  const peopleSlot = h('div');
  tpl.addEventListener('change', loadPeople);

  const submit = h('button', { class: 'btn btn-gold', type: 'button', onclick: async () => {
    out.replaceChildren();
    try {
      if (!client.value.trim()) throw new Error('Client name is required');
      const a = adate.get(), d = due.get();
      if (a === null) throw new Error('Assessment date: ' + adate.error());
      if (d === null) throw new Error('Due date: ' + due.error());
      const people = editor.get();
      submit.disabled = true;
      const r = await api('POST', '/api/admin/assessments', { templateId: tpl.value, clientName: client.value, title: title.value, assessmentDate: a, dueDate: d, notes: note.value, message: message.value, ccEmails: cc.value, people, send: send.checked, requireCode: needCode.checked });
      const failed = r.people.filter((p) => !p.sent);
      if (!failed.length) { location.hash = '#/a/' + r.id; return; }
      body.replaceChildren(h('h2', null, 'Assessment created'), sendResults(r.people), h('a', { class: 'btn btn-accent', href: '#/a/' + r.id }, 'Open the assessment'));
    } catch (e) { out.replaceChildren(errorBanner(e.message)); submit.disabled = false; scrollTo({ top: 0, behavior: 'smooth' }); }
  } }, 'Create assessment');

  body.append(
    h('div', { class: 'panel section-panel' }, h('h2', null, 'The assessment'),
      h('div', { class: 'field' }, h('label', { for: 'tpl' }, 'Questionnaire'), tpl),
      h('div', { class: 'field-row' }, h('div', { class: 'field' }, h('label', { for: 'client' }, 'Client name'), client), h('div', { class: 'field' }, h('label', { for: 'title' }, 'Title (optional)'), title)),
      h('div', { class: 'field-row' }, h('div', { class: 'field' }, h('label', { for: 'adate' }, 'Assessment date'), adate.el), h('div', { class: 'field' }, h('label', { for: 'due' }, 'Please answer by (optional)'), due.el)),
      h('div', { class: 'field' }, h('label', { for: 'note' }, 'Note to the client (optional)'), note),
      h('div', { class: 'checkbox-field' }, needCode, h('label', { for: 'needcode' }, 'Confirm each person with a code emailed to them when they open their link (recommended)'))),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Who answers'),
      h('p', { class: 'muted' }, 'Each person gets their own link and their own answers. You can add more people later, and limit a person to the sections they know about.'),
      peopleSlot),
    h('div', { class: 'panel section-panel' }, h('h2', null, 'Invitation email'),
      state.settings.email.configured ? null : errorBanner('Email is not set up, so nothing will be sent. After you create the assessment you will get each link to copy.', 'warn'),
      h('div', { class: 'field' }, h('label', { for: 'msg' }, 'Message (optional)'), message),
      h('div', { class: 'field' }, h('label', { for: 'cc' }, 'Send a summary to (optional)'), cc, h('p', { class: 'hint' }, 'They get one summary email when invitations are sent, naming who was invited. It has no personal links, and they are not added as a respondent.')),
      h('div', { class: 'checkbox-field' }, send, h('label', { for: 'send' }, 'Email the invitations now'))),
    out, h('div', { class: 'row' }, submit, h('a', { class: 'btn btn-outline', href: '#/' }, 'Cancel')));

  await loadPeople();
  return h('div', null, h('div', { class: 'page-head' }, h('div', { class: 'breadcrumb' }, h('a', { href: '#/' }, 'Assessments')), h('h1', null, 'New assessment')), body);
}
