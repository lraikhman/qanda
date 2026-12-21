import { applyBrand, h, api, ApiError, fmtDate, fmtDateTime, themeSelect, errorBanner, plural, turnstile, getRespondentSession, setRespondentSession, clearRespondentSession } from './lib.js';
import { QAModal } from './modal.js';

// /admin/preview shows a questionnaire exactly as a client sees it, from a definition the admin page put in localStorage. Nothing is saved or sent.
const PREVIEW = location.pathname === '/admin/preview';
const token = location.pathname.split('/')[2] || '';
const base = `/api/r/${encodeURIComponent(token)}`;
const app = document.getElementById('app');
const saveEl = document.getElementById('saveState');
document.getElementById('themeSlot').append(themeSelect());

let data = null;            // what the server sent
let view = 'overview';      // 'overview' | section id | 'submit'
const answers = {};         // qid -> {answer, evidence}
const timers = new Map();   // qid -> evidence debounce
const pending = new Map();  // qid -> unsent evidence text
const chain = new Map();    // qid -> promise chain, so saves for one question stay in order
let inflight = 0;
const busy = new Set();     // qids with a save in flight, so a poll never overwrites what this person just typed
let poll = null;

const sections = () => data.template.sections;
const allQ = () => sections().flatMap((s) => s.questions);
const answeredIn = (s) => s.questions.filter((q) => answers[q.id]?.answer).length;
const totalAnswered = () => allQ().filter((q) => answers[q.id]?.answer).length;

function setSave(text, err = false) { saveEl.textContent = text; saveEl.classList.toggle('err', err); }

function expired() { clearRespondentSession(base); location.reload(); }

function save(qid, patch) {
  if (PREVIEW) { setSave('Preview only: nothing is saved'); return Promise.resolve(); }
  inflight++; busy.add(qid);
  setSave('Saving…');
  const run = () => api('PUT', `${base}/answer`, { questionId: qid, ...patch });
  const p = (chain.get(qid) || Promise.resolve()).then(run, run).then(
    () => { inflight--; busy.delete(qid); if (!inflight) setSave('Saved ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })); },
    (e) => { inflight--; busy.delete(qid); if (e.status === 401) return expired(); setSave(e.status === 409 ? 'Locked' : 'Not saved. Will retry on your next change.', true); if (e.status === 409) location.reload(); },
  );
  chain.set(qid, p);
  return p;
}

function flushEvidence(keepalive = false) {
  if (PREVIEW) { for (const t of timers.values()) clearTimeout(t); timers.clear(); pending.clear(); return; }
  for (const [qid, text] of pending) {
    clearTimeout(timers.get(qid)); timers.delete(qid); pending.delete(qid);
    if (keepalive) fetch(`${base}/answer`, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json', 'x-qa-session': getRespondentSession(base) }, body: JSON.stringify({ questionId: qid, evidence: text }) }).catch(() => {});
    else save(qid, { evidence: text });
  }
}
addEventListener('pagehide', () => flushEvidence(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushEvidence(true); });

// ---------------------------------------------------------------- views
function questionCard(q, label) {
  const a = answers[q.id] || { answer: null, evidence: '' };
  const labelId = 'ql-' + q.id.replace(/\W/g, '_');
  const group = h('div', { class: 'chips', role: 'radiogroup', 'aria-labelledby': labelId });
  const clear = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', hidden: !a.answer, onclick: () => setAnswer(q.id, null) }, 'Clear');
  for (const o of data.template.answerScale) {
    const input = h('input', { type: 'radio', name: 'q-' + q.id, value: o.value, checked: a.answer === o.value, disabled: data.locked });
    input.addEventListener('change', () => setAnswer(q.id, o.value));
    group.append(h('label', { class: 'chip' }, input, o.label));
  }
  group.append(clear);
  const ta = h('textarea', { rows: 2, maxlength: 4000, placeholder: 'Evidence or comments (optional): what you have in place, where it is documented, who owns it', 'aria-label': `Evidence for question ${q.id}`, value: a.evidence || '', disabled: data.locked });
  ta.addEventListener('input', () => {
    answers[q.id] = { ...(answers[q.id] || { answer: null }), evidence: ta.value };
    pending.set(q.id, ta.value);
    clearTimeout(timers.get(q.id));
    timers.set(q.id, setTimeout(() => flushEvidence(), 800));
  });
  ta.addEventListener('blur', () => { if (pending.has(q.id)) flushEvidence(); });
  return h('div', { class: 'q' + (data.locked ? ' is-locked' : ''), id: 'q-' + q.id },
    h('div', { class: 'q-head' }, h('span', { class: 'q-num' }, q.id), h('span', { class: 'q-text', id: labelId }, q.text)), group, ta,
    h('div', { class: 'q-by hint', 'aria-live': 'polite' }, byText(a)));
}

const byText = (a) => (data.team.helpers.length && a && a.by && a.by !== data.me.name ? `Last edited by ${a.by}` : '');

function setAnswer(qid, value) {
  if (data.locked) return;
  answers[qid] = { ...(answers[qid] || { evidence: '' }), answer: value };
  save(qid, { answer: value });
  paintChrome();
  const card = document.getElementById('q-' + qid);
  const clear = card && card.querySelector('.btn-ghost');
  if (clear) clear.hidden = !value;
  if (!value && card) card.querySelectorAll('input[type=radio]').forEach((r) => { r.checked = false; });
}

function overviewView() {
  const n = allQ().length;
  return h('div', { class: 'inner' },
    h('h1', null, data.title),
    h('p', { class: 'muted' }, `For ${data.client}`),
    data.locked ? errorBanner(data.closed ? 'This assessment is closed, so your answers can no longer be changed.' : data.completedBy ? `${data.completedBy} has already submitted this questionnaire, so no more answers are needed. What is saved is shown below, read-only.` : `Submitted ${fmtDateTime(data.respondent.submittedAt)}. Thank you. Your answers are shown below read-only. If you need to change something, ask ${data.assessor || 'the assessor'} to reopen it.`, 'ok') : null,
    h('div', { class: 'panel section-panel' },
      h('h2', null, `Hi ${data.me.name.trim().replace(/^[^,]+,\s*/, '').split(/\s+/)[0]}`),
      data.template.description ? h('p', null, data.template.description) : null,
      data.notes ? h('div', { class: 'status-banner status-banner-info' }, data.notes) : null,
      h('p', null, `There ${n === 1 ? 'is' : 'are'} ${plural(n, 'question')} in ${plural(sections().length, 'section')}. `,
        data.template.responseHelp ? `Answer options: ${data.template.responseHelp} ` : '',
        data.due ? `Please finish by ${fmtDate(data.due)}. ` : ''),
      h('p', { class: 'muted' }, data.me.canSubmit
        ? 'Your answers save automatically as you go, so you can close this page and come back using the same link. You can invite colleagues to answer alongside you from the Team step: they get their own link and you all work on the same answers. Nothing is final until you press Submit on the last step.'
        : `${data.team.owner} invited you to help. Your answers save automatically and ${data.team.owner} sees them straight away, as you see theirs. Only ${data.team.owner} can submit at the end.`),
      h('button', { class: 'btn btn-accent', type: 'button', onclick: () => go(sections()[0].id) }, data.locked ? 'View answers' : answeredAnything() ? 'Continue' : 'Start')),
    footerNote());
}
const answeredAnything = () => totalAnswered() > 0;
const footerNote = () => (data.template.footer ? h('p', { class: 'hint' }, data.template.footer) : null);

function sectionView(s, i) {
  const secs = sections();
  const prev = i > 0 ? secs[i - 1].id : 'overview';
  const next = i < secs.length - 1 ? secs[i + 1].id : 'submit';
  return h('div', { class: 'inner' },
    h('p', { class: 'muted nowrap' }, `Section ${i + 1} of ${secs.length}`),
    h('h1', null, s.title),
    s.note ? h('div', { class: 'status-banner status-banner-info' }, s.note) : null,
    s.questions.map((q) => questionCard(q)),
    h('div', { class: 'pager' },
      h('button', { class: 'btn btn-outline', type: 'button', onclick: () => go(prev) }, 'Back'),
      h('button', { class: 'btn btn-accent', type: 'button', onclick: () => go(next) }, i < secs.length - 1 ? 'Next section' : 'Review and submit')));
}

function teamView() {
  const t = data.team, canManage = data.me.canInvite && !data.locked;
  const name = h('input', { type: 'text', id: 'hn', maxlength: 100, autocomplete: 'off', placeholder: 'Their name' });
  const mail = h('input', { type: 'email', id: 'he', maxlength: 254, autocomplete: 'off', placeholder: 'name@company.com' });
  const out = h('div');
  const add = h('button', { class: 'btn btn-accent', type: 'button', onclick: async () => {
    out.replaceChildren(); add.disabled = true;
    try {
      const x = await api('POST', `${base}/invite`, { name: name.value, email: mail.value });
      t.helpers.push({ id: x.id, name: x.name, email: x.email, invitedAt: x.invitedAt, openedAt: null, you: false });
      startPolling(); paintView();
      await QAModal.alert('Invitation sent', `${x.name} has been emailed their own link. Whatever either of you saves is shared.`);
    } catch (e) { out.replaceChildren(errorBanner(e.message)); add.disabled = false; }
  } }, 'Send invitation');
  const people = [h('tr', null, h('td', null, h('strong', null, t.owner), data.me.kind === 'respondent' ? h('span', { class: 'muted' }, ' (you)') : null), h('td', { 'data-label': 'Role' }, 'Owner, submits the answers'), h('td', null, ''))];
  for (const x of t.helpers) {
    const acts = [];
    if (canManage) {
      acts.push(h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async () => {
        try { await api('POST', `${base}/helpers/${x.id}/resend`, {}); await QAModal.alert('Sent again', `${x.name} has been emailed a fresh link. Their old link no longer works.`); } catch (e) { await QAModal.alert('Could not send', e.message); }
      } }, 'Email link again'));
      acts.push(h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async () => {
        if (!(await QAModal.confirm(`Remove ${x.name}?`, 'Their link stops working straight away. Answers they already saved are kept.', { confirmLabel: 'Remove', danger: true }))) return;
        try { await api('DELETE', `${base}/helpers/${x.id}`); t.helpers = t.helpers.filter((y) => y.id !== x.id); paintView(); } catch (e) { await QAModal.alert('Could not remove', e.message); }
      } }, 'Remove'));
    }
    people.push(h('tr', null, h('td', null, h('strong', null, x.name), x.you ? h('span', { class: 'muted' }, ' (you)') : null, x.email ? h('div', { class: 'muted' }, x.email) : null),
      h('td', { 'data-label': 'Role' }, x.openedAt === undefined ? 'Colleague' : x.openedAt ? 'Colleague, has opened it' : 'Colleague, not opened yet'), h('td', { class: 'row' }, acts)));
  }
  return h('div', { class: 'inner' },
    h('h1', null, 'Team'),
    h('p', { class: 'muted' }, data.me.canInvite ? 'Anyone you invite gets their own link and works on these same answers. Each of you confirms who you are with a code emailed to you. Only you can submit.' : `You and the others below are working on ${data.team.owner}'s answers. Only ${data.team.owner} can submit.`),
    h('div', { class: 'panel section-panel' }, h('div', { class: 'stack-table table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Person'), h('th', null, 'Role'), h('th', null, ''))), h('tbody', null, people)))),
    canManage ? h('div', { class: 'panel section-panel' }, h('h2', null, 'Invite a colleague'),
      h('div', { class: 'field-row' }, h('div', { class: 'field' }, h('label', { for: 'hn' }, 'Name'), name), h('div', { class: 'field' }, h('label', { for: 'he' }, 'Email'), mail)),
      out, add) : null);
}

let tsToken = null, tsWidget = null, submitBtn = null;

const incomplete = () => allQ().some((q) => !answers[q.id]?.answer);

function submitView() {
  const box = h('div', { class: 'ts-box' });
  submitBtn = h('button', { class: 'btn btn-gold', type: 'button', onclick: submit, disabled: !!data.turnstileSiteKey || incomplete() }, 'Submit answers');
  tsToken = null; tsWidget = null;
  if (data.turnstileSiteKey && !data.locked) {
    setTimeout(() => turnstile(box, data.turnstileSiteKey, { onToken: (t) => { tsToken = t; submitBtn.disabled = incomplete(); }, onExpire: () => { tsToken = null; submitBtn.disabled = true; } })
      .then((w) => { tsWidget = w; }).catch((e) => box.replaceChildren(errorBanner(e.message))), 0);
  }
  const missing = sections().map((s) => ({ s, n: s.questions.length - answeredIn(s) })).filter((x) => x.n);
  const total = allQ().length, done = totalAnswered();
  const rows = sections().map((s) => h('tr', null,
    h('td', null, h('a', { href: '#' + s.id, onclick: (e) => { e.preventDefault(); go(s.id); } }, s.title)),
    h('td', { 'data-label': 'Answered' }, `${answeredIn(s)} of ${s.questions.length}`)));
  return h('div', { class: 'inner' },
    h('h1', null, 'Review and submit'),
    h('p', { class: 'muted' }, `${done} of ${total} answered.`),
    data.locked ? null : (missing.length
      ? h('div', { class: 'status-banner status-banner-warn' }, `You cannot submit yet: ${plural(total - done, 'question')} still ${total - done === 1 ? 'has' : 'have'} no answer. Every question needs an answer. If you do not know, choose Unknown, or N/A if it does not apply, so the assessor can tell it was considered.`)
      : h('div', { class: 'status-banner status-banner-ok' }, 'Every question has an answer.')),
    h('div', { class: 'panel section-panel' }, h('div', { class: 'stack-table table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Section'), h('th', null, 'Answered'))), h('tbody', null, rows)))),
    data.locked || !data.me.canSubmit ? null : box,
    !data.locked && !data.me.canSubmit ? errorBanner(`Only ${data.team.owner} can submit. Let them know you are finished.`, 'info') : null,
    data.locked || !data.me.canSubmit ? null : h('div', { class: 'row' },
      h('button', { class: 'btn btn-outline', type: 'button', onclick: () => go(sections().at(-1).id) }, 'Back'),
      submitBtn),
    footerNote());
}

async function submit() {
  if (PREVIEW) { await QAModal.alert('Preview only', 'Nothing is submitted from a preview.'); return; }
  flushEvidence();
  const left = allQ().length - totalAnswered();
  const ok = await QAModal.confirm('Submit your answers?',
    (left ? `${plural(left, 'question')} ${left === 1 ? 'has' : 'have'} no answer yet.\n\n` : '') + 'After you submit, your answers are locked. If you need to change something later, the assessor can reopen it.',
    { confirmLabel: 'Submit' });
  if (!ok) return;
  await Promise.all([...chain.values()]);
  try {
    await api('POST', `${base}/submit`, { turnstile: tsToken });
    await load();
    go('overview');
  } catch (e) {
    tsToken = null; if (tsWidget) { tsWidget.reset(); if (submitBtn) submitBtn.disabled = true; }
    await QAModal.alert('Could not submit', e.message);
  }
}

// ---------------------------------------------------------------- chrome
const needsSignOut = () => !!getRespondentSession(base);
const root = { shell: null, rail: null, summary: null, canvas: null };

function railNav() {
  const items = [h('button', { class: 'sec-link', type: 'button', 'aria-current': view === 'overview' ? 'true' : null, onclick: () => go('overview') }, 'Overview')];
  for (const s of sections()) {
    const a = answeredIn(s), n = s.questions.length;
    items.push(h('button', { class: 'sec-link' + (a === n ? ' done' : ''), type: 'button', 'aria-current': view === s.id ? 'true' : null, onclick: () => go(s.id) },
      h('span', null, s.title), h('span', { class: 'count' }, a === n ? 'Done' : `${a}/${n}`)));
  }
  if (!PREVIEW) items.push(h('button', { class: 'sec-link', type: 'button', 'aria-current': view === 'team' ? 'true' : null, onclick: () => go('team') }, h('span', null, 'Team'), h('span', { class: 'count' }, String(1 + data.team.helpers.length))));
  items.push(h('button', { class: 'sec-link', type: 'button', 'aria-current': view === 'submit' ? 'true' : null, onclick: () => go('submit') }, 'Review and submit'));
  return items;
}

function summaryPanel() {
  const total = allQ().length, done = totalAnswered();
  const fill = h('div', { class: 'bar-fill' });
  fill.style.width = (total ? Math.round((done / total) * 100) : 0) + '%';
  return [
    h('h2', { class: 'summary-title' }, 'Your progress'),
    h('div', { class: 'stat-card' }, h('div', { class: 'value' }, `${done}/${total}`), h('div', { class: 'label' }, 'questions answered')),
    h('div', { class: 'bar-track' }, fill),
    h('p', { class: 'hint' }, data.locked ? 'Submitted.' : 'Answers save as you go.'),
    data.locked ? null : h('button', { class: 'btn btn-gold', type: 'button', onclick: () => go('submit') }, data.me.canSubmit ? 'Review and submit' : 'Review'),
    data.team.helpers.length ? h('p', { class: 'hint' }, `Working on it: ${[data.team.owner, ...data.team.helpers.map((x) => x.name)].join(', ')}.`) : null,
    needsSignOut() ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { clearRespondentSession(base); location.reload(); } }, 'Sign out of this device') : null,
  ];
}

function mobileNav() {
  const s = h('select', { class: 'mobile-secnav', 'aria-label': 'Jump to section' },
    h('option', { value: 'overview', selected: view === 'overview' }, 'Overview'),
    sections().map((x) => h('option', { value: x.id, selected: view === x.id }, `${x.title} (${answeredIn(x)}/${x.questions.length})`)),
    PREVIEW ? null : h('option', { value: 'team', selected: view === 'team' }, 'Team'),
    h('option', { value: 'submit', selected: view === 'submit' }, 'Review and submit'));
  s.addEventListener('change', () => go(s.value));
  return s;
}

function paintChrome() {
  if (!root.rail) return;
  root.rail.replaceChildren(h('h2', { class: 'rail-title' }, 'Sections'), ...railNav());
  root.summary.replaceChildren(...summaryPanel().filter(Boolean));
}

function paintView() {
  const secs = sections();
  const i = secs.findIndex((s) => s.id === view);
  const content = view === 'overview' ? overviewView() : view === 'submit' ? submitView() : view === 'team' ? teamView() : i >= 0 ? sectionView(secs[i], i) : overviewView();
  root.canvas.replaceChildren(h('div', { class: 'inner' }, mobileNav()), content);
  paintChrome();
  scrollTo({ top: 0 });
}

function go(v) {
  flushEvidence();
  view = v;
  history.replaceState(null, '', '#' + v);
  paintView();
}

function shell() {
  const collapsed = (k) => { try { return localStorage.getItem('qa-' + k) === '1'; } catch { return false; } };
  root.rail = h('aside', { class: 'app-rail', 'aria-label': 'Sections' });
  root.summary = h('aside', { class: 'app-summary', 'aria-label': 'Progress' });
  root.canvas = h('main', { class: 'app-canvas' });
  const sh = h('div', { class: 'app-shell' + (collapsed('rail') ? ' rail-collapsed' : '') + (collapsed('summary') ? ' summary-collapsed' : '') }, root.rail, root.canvas, root.summary);
  const tab = (id, key, cls, openIcon, closedIcon, label) => {
    const b = h('button', { class: 'rail-toggle-tab', id, type: 'button', 'aria-label': label });
    const paint = () => { b.textContent = sh.classList.contains(cls) ? closedIcon : openIcon; };
    b.addEventListener('click', () => { sh.classList.toggle(cls); try { localStorage.setItem('qa-' + key, sh.classList.contains(cls) ? '1' : '0'); } catch { /* ignore */ } paint(); });
    paint(); return b;
  };
  sh.append(tab('rail-toggle-tab', 'rail', 'rail-collapsed', '\u2039', '\u203a', 'Show or hide sections'), tab('summary-toggle-tab', 'summary', 'summary-collapsed', '\u203a', '\u2039', 'Show or hide progress'));
  root.shell = sh;
  app.replaceChildren(sh);
}

function previewData() {
  let def = null;
  try { def = JSON.parse(localStorage.getItem('qa-preview') || 'null'); } catch { /* none */ }
  if (!def || !Array.isArray(def.sections)) return null;
  const secs = def.sections.filter((s) => s.kind !== 'findings');
  return {
    title: def.title || 'Untitled questionnaire', client: 'Example client', locked: false, closed: false, notes: 'This is a preview. Nothing you enter here is saved or sent.', due: null,
    me: { name: 'Preview', canSubmit: true, canInvite: false }, team: { owner: 'Preview', helpers: [] }, respondent: {}, turnstileSiteKey: null, answers: {},
    template: { ...def, sections: secs },
  };
}

async function load() {
  data = PREVIEW ? previewData() : await api('GET', base);
  if (PREVIEW && !data) { app.replaceChildren(h('div', { class: 'login-wrap' }, h('div', { class: 'panel login-card' }, h('h1', null, 'Nothing to preview'), h('p', { class: 'muted' }, 'Open a preview from the questionnaire builder or its view page.')))); data = { needsCode: true }; return; }
  if (data.needsCode) return;
  for (const k of Object.keys(answers)) delete answers[k];
  Object.assign(answers, data.answers);
  document.title = PREVIEW ? `Preview: ${data.title}` : `${data.title}: ${data.client}`;
}

// ---------------------------------------------------------------- emailed code
function gateView(onDone) {
  let sentTo = null, timer = null;
  const out = h('div');
  const card = h('div', { class: 'panel login-card' });
  const topbarSave = document.getElementById('saveState'); if (topbarSave) topbarSave.textContent = '';

  function paintAsk() {
    clearInterval(timer);
    const send = h('button', { class: 'btn btn-gold', type: 'button', onclick: () => request(send) }, 'Email me a code');
    card.replaceChildren(h('h1', null, data.title), h('p', { class: 'muted' }, `For ${data.client}`),
      h('p', null, `Hi ${data.name.trim().replace(/^[^,]+,\s*/, "").split(/\s+/)[0]}. To make sure this is you, we will email a 6-digit code to `, h('strong', null, data.to), '.'), out, send);
  }

  async function request(btn) {
    out.replaceChildren(); if (btn) btn.disabled = true;
    try { const r = await api('POST', `${base}/code`, {}); sentTo = r.to; paintEnter(r.minutes); }
    catch (e) { out.replaceChildren(errorBanner(e.message)); if (btn) btn.disabled = false; }
  }

  function paintEnter(minutes) {
    const input = h('input', { type: 'text', id: 'otp', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, pattern: '[0-9 ]*', 'aria-label': '6-digit code', class: 'otp-input', placeholder: '000 000' });
    const go = h('button', { class: 'btn btn-gold', type: 'button', onclick: verify }, 'Continue');
    const again = h('button', { class: 'btn btn-outline', type: 'button', disabled: true, onclick: async () => { await request(null); } }, 'Email a new code');
    let wait = 45;
    const tick = () => { again.disabled = wait > 0; again.textContent = wait > 0 ? `Email a new code (${wait}s)` : 'Email a new code'; wait = Math.max(0, wait - 1); };
    clearInterval(timer); tick(); timer = setInterval(tick, 1000);
    async function verify() {
      out.replaceChildren(); go.disabled = true;
      try {
        const r = await api('POST', `${base}/verify`, { code: input.value });
        setRespondentSession(base, r.session, r.expiresInHours);
        clearInterval(timer); onDone();
      } catch (e) { out.replaceChildren(errorBanner(e.message)); go.disabled = false; input.select(); }
    }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') verify(); });
    card.replaceChildren(h('h1', null, 'Enter your code'),
      h('p', { class: 'muted' }, `We emailed a code to ${sentTo}. It works for ${minutes} minutes. Check your spam folder if it does not arrive.`),
      h('div', { class: 'field' }, h('label', { for: 'otp' }, '6-digit code'), input), out,
      h('div', { class: 'row' }, go, again));
    input.focus();
  }

  paintAsk();
  return h('div', { class: 'login-wrap' }, card);
}

// ---------------------------------------------------------------- live updates from colleagues
function applyRemote(remote) {
  let changed = false;
  for (const [qid, r] of Object.entries(remote)) {
    const mine = answers[qid] || { answer: null, evidence: '' };
    if (pending.has(qid) || busy.has(qid)) continue;
    const answerDiffers = (mine.answer || null) !== (r.answer || null);
    const evidenceDiffers = (mine.evidence || '') !== (r.evidence || '');
    if (!answerDiffers && !evidenceDiffers && mine.by === r.by) continue;
    const card = document.getElementById('q-' + qid);
    const ta = card && card.querySelector('textarea');
    const typing = ta && document.activeElement === ta;
    answers[qid] = { ...r, evidence: typing ? mine.evidence : r.evidence, answer: r.answer };
    if (answerDiffers || (evidenceDiffers && !typing)) changed = true;
    if (card) {
      card.querySelectorAll('input[type=radio]').forEach((x) => { x.checked = x.value === r.answer; });
      const clear = card.querySelector('.btn-ghost'); if (clear) clear.hidden = !r.answer;
      if (ta && !typing) ta.value = r.evidence || '';
      const by = card.querySelector('.q-by'); if (by) by.textContent = byText(answers[qid]);
    }
  }
  if (changed) paintChrome();
}

async function pollOnce() {
  if (document.visibilityState !== 'visible' || !data || data.locked) return;
  try {
    const r = await api('GET', `${base}/answers`);
    if (r.locked) { location.reload(); return; }
    applyRemote(r.answers);
  } catch (e) { if (e.status === 401) expired(); /* offline: try again next time */ }
}
function startPolling() { if (PREVIEW) return; clearInterval(poll); if (data.team.helpers.length || !data.me.canInvite) poll = setInterval(pollOnce, 12000); }

async function start() {
  await load();
  if (PREVIEW && data.needsCode) return;
  if (data.needsCode) { app.replaceChildren(gateView(start)); return; }
  shell();
  if (PREVIEW) { document.body.prepend(h('div', { class: 'preview-bar' }, h('strong', null, 'Preview'), ' This is how a client sees it. Nothing is saved or sent.', h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { window.close(); history.length > 1 && history.back(); } }, 'Close preview'))); document.querySelector('.topbar').classList.add('has-preview'); }
  const h0 = decodeURIComponent(location.hash.slice(1));
  view = h0 === 'submit' || h0 === 'team' || sections().some((s) => s.id === h0) ? h0 : 'overview';
  paintView();
  setSave(PREVIEW ? 'Preview only' : data.locked ? '' : 'Answers save automatically');
  startPolling();
}

applyBrand();
(async function init() {
  if (PREVIEW) { try { await start(); } catch (e) { app.replaceChildren(errorBanner(e.message)); } return; }
  try { await start(); }
  catch (e) {
    app.replaceChildren(h('div', { class: 'login-wrap' }, h('div', { class: 'panel login-card' }, h('h1', null, 'Link not available'),
      h('p', { class: 'muted' }, e instanceof ApiError && e.status === 404 ? 'This link is not valid or has been withdrawn. Please ask the person who sent it for a new one.' : e.message))));
  }
})();
