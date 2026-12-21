import { QAModal } from '../modal.js';
import { h, api, errorBanner, fmtDate, plural, kebab } from '../lib.js';

export async function templatesView() {
  const { templates } = await api('GET', '/api/admin/templates');
  const out = h('div');
  const file = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden', id: 'tplfile' });
  file.addEventListener('change', async () => {
    out.replaceChildren();
    const f = file.files[0]; if (!f) return;
    try {
      const def = JSON.parse(await f.text());
      const r = await api('POST', '/api/admin/templates', { definition: def });
      out.replaceChildren(errorBanner(`Imported as version ${r.version}.`, 'ok'));
      setTimeout(() => location.reload(), 600);
    } catch (e) { out.replaceChildren(errorBanner(e instanceof SyntaxError ? 'That file is not valid JSON.' : e.message)); }
    file.value = '';
  });
  async function download(t) {
    const r = await api('GET', '/api/admin/templates/' + t.id);
    const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(r.definition, null, 2)], { type: 'application/json' })), download: `${t.slug}-v${t.version}.json` });
    document.body.append(a); a.click(); a.remove();
  }
  async function remove(t) {
    if (!(await QAModal.confirm(`Delete ${t.title} v${t.version}?`, 'This removes this version for good. It cannot be deleted while an assessment uses it.', { confirmLabel: 'Delete', danger: true }))) return;
    try { await api('DELETE', '/api/admin/templates/' + t.id); location.reload(); }
    catch (e) { await QAModal.alert('Could not delete', e.message); }
  }
  const rows = templates.map((t) => h('tr', null,
    h('td', null, h('a', { class: 'tpl-link', href: '#/q/' + t.id }, h('strong', null, t.title)), h('div', { class: 'muted' }, t.slug)),
    h('td', { 'data-label': 'Version' }, h('span', { class: 'row tight' }, h('span', null, 'v' + t.version), t.latest ? h('span', { class: 'badge badge-info', title: 'The newest version. New assessments use it.' }, 'Latest') : null)),
    h('td', { 'data-label': 'Size' }, `${plural(t.sections, 'section')}, ${plural(t.questions, 'question')}`),
    h('td', { 'data-label': 'Added' }, fmtDate(t.createdAt)),
    h('td', { class: 'actions-cell' }, h('div', { class: 'row' }, kebab([
      { label: 'View', onclick: () => { location.hash = '#/q/' + t.id; } },
      ...(t.latest ? [{ label: 'Use for a new assessment', onclick: () => { location.hash = '#/new?t=' + t.id; } }] : []),
      ...(t.latest ? [{ label: 'Edit (saves a new version)', onclick: () => { location.hash = '#/builder?t=' + t.id; } }] : []),
      { label: 'Download JSON', onclick: () => download(t) },
      'sep',
      { label: 'Delete this version', danger: true, onclick: () => remove(t) },
    ], 'Actions for ' + t.title)))));
  return h('div', null,
    h('div', { class: 'page-head' }, h('h1', null, 'Questionnaires'), h('p', { class: 'muted' }, 'Each questionnaire is a template. Importing one with the same slug makes a new version; existing assessments keep the version they started with.')),
    h('div', { class: 'row action-row' }, h('a', { class: 'btn btn-gold', href: '#/builder' }, 'New questionnaire'), h('button', { class: 'btn btn-outline', type: 'button', onclick: () => file.click() }, 'Import template (JSON)'), file),
    out,
    h('div', { class: 'panel section-panel' }, h('div', { class: 'stack-table table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Questionnaire'), h('th', null, 'Version'), h('th', null, 'Size'), h('th', null, 'Added'), h('th', null, ''))),
      h('tbody', null, rows)))));
}
