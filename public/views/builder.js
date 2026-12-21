// Questionnaire builder: make or edit a template in the UI. Saving never changes an existing version: it adds a new one, and
// assessments that already started keep the version they began with. Question ids stay the same when a question is edited or moved,
// so answers already collected still line up.
import { h, api, errorBanner, openPreview } from '../lib.js';
import { QAModal } from '../modal.js';

const slugify = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const valueOf = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
const blank = () => ({
  schema: 1, slug: '', title: '', description: '', responseHelp: '', outcomeLabel: 'Assessment outcome / exclusions', footer: '',
  answerScale: [{ value: 'yes', label: 'Yes' }, { value: 'partial', label: 'Partial' }, { value: 'no', label: 'No' }, { value: 'unknown', label: 'Unknown' }, { value: 'na', label: 'N/A' }],
  sections: [{ id: 's1', title: '', kind: 'questions', questions: [{ id: '1.1', text: '' }] }],
});

export async function builderView(templateId) {
  let def, version = 0, existing = [];
  const list = (await api('GET', '/api/admin/templates')).templates;
  existing = list.map((t) => t.slug);
  if (templateId) { const r = await api('GET', '/api/admin/templates/' + encodeURIComponent(templateId)); def = r.definition; version = r.version; }
  else def = blank();
  const isNew = !templateId;
  const out = h('div');
  const body = h('div', { class: 'stack' });

  const usedQ = () => new Set(def.sections.flatMap((s) => s.questions.map((q) => q.id)));
  const usedS = () => new Set(def.sections.map((s) => s.id));
  const nextQ = (si) => { const u = usedQ(); let k = def.sections[si].questions.length + 1; for (;;) { const id = `${si + 1}.${k}`; if (!u.has(id)) return id; k++; } };
  const nextS = () => { const u = usedS(); let k = def.sections.length + 1; for (;;) { if (!u.has('s' + k)) return 's' + k; k++; } };
  const move = (arr, i, d) => { const j = i + d; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; paint(); };
  const bind = (el, obj, key) => { el.addEventListener('input', () => { obj[key] = el.value; }); return el; };
  const lab = (text, el, hint) => h('div', { class: 'field' }, h('label', null, text), el, hint ? h('p', { class: 'hint' }, hint) : null);
  const ib = (label, onclick, extra = '') => h('button', { class: 'btn btn-outline btn-sm ' + extra, type: 'button', onclick, 'aria-label': label, title: label }, label === 'Move up' ? '↑' : label === 'Move down' ? '↓' : label);

  function paint() {
    const title = bind(h('input', { type: 'text', value: def.title, placeholder: 'Security Questionnaire' }), def, 'title');
    const slug = h('input', { type: 'text', value: def.slug, placeholder: 'security-questionnaire', readonly: !isNew });
    slug.addEventListener('input', () => { def.slug = slug.value; });
    if (isNew) title.addEventListener('input', () => { if (!slug.dataset.edited) { def.slug = slugify(def.title); slug.value = def.slug; } });
    slug.addEventListener('keydown', () => { slug.dataset.edited = '1'; });

    const scale = h('div', { class: 'builder-list' }, def.answerScale.map((o, i) => {
      const lbl = h('input', { type: 'text', value: o.label, maxlength: 30, 'aria-label': 'Answer label' });
      lbl.addEventListener('input', () => { o.label = lbl.value; if (!o.locked) o.value = valueOf(lbl.value); });
      return h('div', { class: 'builder-row' }, lbl,
        ib('Move up', () => move(def.answerScale, i, -1)), ib('Move down', () => move(def.answerScale, i, 1)),
        ib('Remove', () => { if (def.answerScale.length > 1) { def.answerScale.splice(i, 1); paint(); } }, 'btn-danger-outline'));
    }));
    // values already used by collected answers must not change
    def.answerScale.forEach((o) => { if (!isNew && o.value) o.locked = true; });

    const sections = def.sections.map((s, si) => {
      const st = bind(h('input', { type: 'text', value: s.title, placeholder: 'Section title' }), s, 'title');
      const note = bind(h('textarea', { rows: 2, placeholder: 'Optional intro shown under the section title' }, s.note || ''), s, 'note');
      const kind = h('select', { 'aria-label': 'Section type', onchange: (e) => { s.kind = e.target.value; if (s.kind === 'findings') { s.questions = []; s.columns = s.columns || ['Area', 'Finding', 'Risk', 'Recommendation']; } else if (!s.questions.length) s.questions = [{ id: nextQ(si), text: '' }]; paint(); } },
        h('option', { value: 'questions', selected: s.kind === 'questions' }, 'Questions for the client'),
        h('option', { value: 'findings', selected: s.kind === 'findings' }, 'Findings table (assessor only, never shown to the client)'));
      let inner;
      if (s.kind === 'findings') {
        const cols = h('input', { type: 'text', value: (s.columns || []).join(', '), placeholder: 'Area, Finding, Risk, Recommendation' });
        cols.addEventListener('input', () => { s.columns = cols.value.split(',').map((c) => c.trim()).filter(Boolean).slice(0, 8); });
        inner = lab('Table columns, separated by commas', cols);
      } else {
        inner = h('div', { class: 'builder-list' }, s.questions.map((q, qi) => {
          const t = bind(h('textarea', { rows: 2, 'aria-label': 'Question ' + q.id, placeholder: 'Question text' }, q.text), q, 'text');
          return h('div', { class: 'builder-q' }, h('span', { class: 'builder-id' }, q.id), t,
            h('div', { class: 'builder-btns' }, ib('Move up', () => move(s.questions, qi, -1)), ib('Move down', () => move(s.questions, qi, 1)),
              ib('Remove', () => { s.questions.splice(qi, 1); paint(); }, 'btn-danger-outline')));
        }).concat([h('div', { class: 'row' }, h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { s.questions.push({ id: nextQ(si), text: '' }); paint(); } }, 'Add question'))]));
      }
      return h('div', { class: 'panel section-panel builder-section' },
        h('div', { class: 'row between' }, h('h2', null, `Section ${si + 1}`),
          h('div', { class: 'row' }, ib('Move up', () => move(def.sections, si, -1)), ib('Move down', () => move(def.sections, si, 1)),
            ib('Remove section', async () => { if (await QAModal.confirm('Remove this section?', 'Its questions are removed from the new version. Earlier versions are not changed.', { confirmLabel: 'Remove', danger: true })) { def.sections.splice(si, 1); paint(); } }, 'btn-danger-outline'))),
        lab('Title', st), lab('Intro (optional)', note), lab('Type', kind), inner);
    });

    body.replaceChildren(
      h('div', { class: 'panel section-panel' }, h('h2', null, 'Details'),
        lab('Title', title), lab('Short name (used in the file name and to tell versions apart)', slug, isNew ? 'Lower-case letters, digits and hyphens. It cannot be changed afterwards.' : null),
        lab('Description', bind(h('textarea', { rows: 3 }, def.description), def, 'description')),
        lab('Help text above the answers', bind(h('input', { type: 'text', value: def.responseHelp, placeholder: 'Yes / Partial / No. Add evidence where you can.' }), def, 'responseHelp')),
        lab('Label for the assessor\'s overall outcome box', bind(h('input', { type: 'text', value: def.outcomeLabel }), def, 'outcomeLabel')),
        lab('Footer shown in the report', bind(h('input', { type: 'text', value: def.footer }), def, 'footer'))),
      h('div', { class: 'panel section-panel' }, h('h2', null, 'Answer choices'), h('p', { class: 'muted' }, 'The options the client picks from for every question.'), scale,
        h('div', { class: 'row' }, h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { if (def.answerScale.length < 8) { def.answerScale.push({ value: '', label: '' }); paint(); } } }, 'Add choice'))),
      ...sections,
      h('div', { class: 'row' }, h('button', { class: 'btn btn-outline', type: 'button', onclick: () => { def.sections.push({ id: nextS(), title: '', kind: 'questions', questions: [] }); def.sections[def.sections.length - 1].questions.push({ id: nextQ(def.sections.length - 1), text: '' }); paint(); } }, 'Add section')));
  }
  paint();

  function cleaned() {
    const clean = JSON.parse(JSON.stringify(def));
    clean.answerScale = clean.answerScale.filter((o) => o.label.trim()).map((o) => ({ value: o.value || valueOf(o.label), label: o.label.trim() }));
    clean.sections = clean.sections.filter((s) => s.title.trim() || s.questions.length).map((s) => {
      delete s.locked; if (s.kind === 'questions') s.questions = s.questions.filter((q) => q.text.trim()); if (!(s.note || '').trim()) delete s.note; if (s.kind === 'findings') delete s.questions;
      return s;
    });
    return clean;
  }

  async function save() {
    out.replaceChildren();
    const clean = cleaned();
    if (!clean.title.trim()) return out.replaceChildren(errorBanner('Give the questionnaire a title.'));
    if (isNew && existing.includes(clean.slug)) return out.replaceChildren(errorBanner('A questionnaire with that short name already exists. Edit it instead, or change the short name.'));
    if (clean.sections.some((s) => !s.title.trim())) return out.replaceChildren(errorBanner('Every section needs a title.'));
    try {
      const r = await api('POST', '/api/admin/templates', { definition: clean });
      await QAModal.alert('Saved', `Saved as version ${r.version}. New assessments use it; ones already started keep the version they began with.`);
      location.hash = '#/templates';
    } catch (e) { out.replaceChildren(errorBanner(e.message)); }
  }

  return h('div', null,
    h('div', { class: 'page-head' }, h('h1', null, isNew ? 'New questionnaire' : 'Edit questionnaire'),
      h('p', { class: 'muted' }, isNew ? 'Build the questions here instead of importing a file.' : `Editing version ${version}. Saving adds version ${version + 1}. Assessments already started keep the version they began with.`)),
    body, out,
    h('div', { class: 'row builder-save' }, h('button', { class: 'btn btn-gold', type: 'button', onclick: save }, isNew ? 'Save questionnaire' : `Save as version ${version + 1}`),
      h('button', { class: 'btn btn-outline', type: 'button', onclick: () => { const c = cleaned(); if (!c.sections.some((x) => x.kind !== 'findings' && x.questions.length)) return out.replaceChildren(errorBanner('Add at least one question to preview.')); out.replaceChildren(); openPreview({ ...c, title: c.title || 'Untitled questionnaire' }); } }, 'Preview as client'),
      h('a', { class: 'btn btn-outline', href: '#/templates' }, 'Cancel')));
}
