import { h, api, avatarMenu, wireNav, errorBanner, applyBrand } from './lib.js';
import { state } from './state.js';
import { assessmentsView, newAssessmentView } from './views/assessments.js';
import { assessmentView } from './views/assessment.js';
import { settingsView } from './views/settings.js';
import { enrolView } from './views/enrol.js';
import { templateView } from './views/template-view.js';
import { builderView } from './views/builder.js';
import { templatesView } from './views/templates.js';

const view = document.getElementById('view');
wireNav(document.getElementById('navToggle'), document.getElementById('navPanel'));
const signOut = async () => { try { await api('POST', '/auth/logout'); } finally { location.href = '/admin/login'; } };

async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
  const [a, b, c] = parts;
  document.querySelectorAll('#nav a').forEach((l) => l.classList.toggle('active', l.dataset.nav === ((a === 'templates' || a === 'builder' || a === 'q') ? 'templates' : a === 'settings' ? 'settings' : 'assessments')));
  view.replaceChildren(h('p', { class: 'empty' }, 'Loading…'));
  try {
    let node;
    if (!a) node = await assessmentsView();
    else if (a === 'new') node = await newAssessmentView();
    else if (a === 'a' && b) node = await assessmentView(b, c || 'people');
    else if (a === 'q' && b) node = await templateView(b);
    else if (a === 'builder') node = await builderView(new URLSearchParams(location.hash.split('?')[1] || '').get('t'));
    else if (a === 'templates') node = await templatesView();
    else if (a === 'settings') node = await settingsView(b || (state.me.breakglass ? 'sso' : 'email'));
    else node = h('p', { class: 'empty' }, 'Page not found.');
    const bg = state.me.breakglass ? errorBanner('You are signed in with the break-glass account. This session ends after one hour. Fix what needed fixing (usually Settings > Microsoft sign-in), then sign out and use Microsoft again. This use has been logged and the admins have been emailed.', 'warn') : null;
    view.replaceChildren(...[bg].filter(Boolean), node);
    scrollTo({ top: 0 });
  } catch (e) {
    view.replaceChildren(errorBanner(e.message || 'Something went wrong'));
  }
}

/** First break-glass sign-in: nothing else works until the authenticator is registered. */
function enrolOnly() {
  document.getElementById('navPanel').hidden = true; document.getElementById('navToggle').hidden = true;
  document.getElementById('avatarSlot').replaceChildren(h('button', { class: 'nav-btn', type: 'button', onclick: signOut }, 'Sign out'));
  view.replaceChildren(h('div', { class: 'page-head' }, h('h1', null, 'Welcome'), h('p', { class: 'muted' }, 'You are signed in to the break-glass account with its password. Before anything else, register an authenticator app. From now on it is needed every time.')),
    enrolView({ firstTime: true, onDone: () => { location.href = '/admin#/settings/sso'; location.reload(); } }));
}

applyBrand();
(async function init() {
  let s;
  try { s = await api('GET', '/api/admin/settings'); }
  catch (e) { if (e.code === 'enrol') return enrolOnly(); throw e; }
  state.me = s.me; state.settings = s;
  document.getElementById('avatarSlot').replaceChildren(avatarMenu(s.me, { onSignOut: signOut }));
  addEventListener('hashchange', route);
  route();
})().catch((e) => { view.replaceChildren(errorBanner(e.message)); });
