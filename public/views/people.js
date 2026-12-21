import { h, errorBanner, copyText } from '../lib.js';

/** Rows of name + email, each optionally limited to some sections. get() returns the people, or throws Error with a message to show. */
export function peopleEditor(sections, { minOne = true } = {}) {
  const list = h('div', { class: 'stack' });
  const rows = [];
  const secs = sections.filter((s) => s.kind === 'questions');
  function addRow() {
    const id = 'p' + Math.random().toString(36).slice(2, 7);
    const name = h('input', { type: 'text', id: id + 'n', autocomplete: 'off', placeholder: 'Name' });
    const mail = h('input', { type: 'email', id: id + 'e', autocomplete: 'off', placeholder: 'name@client.com' });
    const chosen = new Set(secs.map((s) => s.id));
    const box = h('div', { class: 'hidden', role: 'group', 'aria-label': 'Sections this person answers' });
    for (const s of secs) {
      const cb = h('input', { type: 'checkbox', id: id + s.id, checked: true });
      cb.addEventListener('change', () => { cb.checked ? chosen.add(s.id) : chosen.delete(s.id); });
      box.append(h('div', { class: 'checkbox-field' }, cb, h('label', { for: id + s.id }, s.title)));
    }
    const toggle = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => { box.classList.toggle('hidden'); toggle.textContent = box.classList.contains('hidden') ? 'Limit to some sections' : 'All sections (hide)'; } }, 'Limit to some sections');
    const rm = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-label': 'Remove this person', onclick: () => { rows.splice(rows.indexOf(row), 1); el.remove(); } }, 'Remove');
    const el = h('div', { class: 'panel section-panel' },
      h('div', { class: 'field-row' }, h('div', { class: 'field' }, h('label', { for: id + 'n' }, 'Name'), name), h('div', { class: 'field' }, h('label', { for: id + 'e' }, 'Email'), mail)),
      h('div', { class: 'row between' }, toggle, rm), box);
    const row = { name, mail, chosen, box };
    rows.push(row); list.append(el);
    return row;
  }
  addRow();
  const el = h('div', null, list, h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => addRow().name.focus() }, 'Add another person'));
  return {
    el,
    get() {
      const out = [];
      rows.forEach((r, i) => {
        const name = r.name.value.trim(), email = r.mail.value.trim();
        if (!name && !email) return;
        if (!name || !email) throw new Error(`Person ${i + 1} needs both a name and an email`);
        const sec = r.box.classList.contains('hidden') ? null : [...r.chosen];
        if (sec && !sec.length) throw new Error(`Pick at least one section for ${name}`);
        out.push({ name, email, sections: sec && sec.length === secs.length ? null : sec });
      });
      if (minOne && !out.length) throw new Error('Add at least one person');
      return out;
    },
  };
}

/** After creating or adding people: who got an email, and a copy box for any link that was not sent. */
export function sendResults(people) {
  return h('div', { class: 'stack' }, people.map((p) => {
    if (p.sent) return errorBanner(`Emailed ${p.name} (${p.email}).`, 'ok');
    const box = p.link ? h('div', { class: 'link-box' }, h('input', { type: 'text', readonly: true, value: p.link, 'aria-label': 'Link for ' + p.name }),
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: async (e) => { await copyText(p.link); e.target.textContent = 'Copied'; } }, 'Copy')) : null;
    return h('div', { class: 'status-banner ' + (p.error ? 'status-banner-warn' : 'status-banner-info') },
      h('strong', null, `${p.name} (${p.email}): `), p.error ? `not emailed. ${p.error}` : 'link made, not emailed.',
      p.link ? h('div', null, 'Send them this link yourself. It is shown only now:') : null, box);
  }));
}
