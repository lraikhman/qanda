import { esc } from '../http';

/*
 * Email clients ignore stylesheets and CSS variables, so every colour is a literal hex value (the one place the app allows that).
 *
 * Light and dark: the inline styles are the light theme. A <style> block in <head> re-colours the same elements by class:
 *   - @media (prefers-color-scheme: dark)  Apple Mail, iOS Mail, Gmail (Google accounts), Outlook for Mac/iOS/Android, Thunderbird
 *   - [data-ogsc] / [data-ogsb]            Outlook.com and the new Outlook, which tag dark mode that way
 * Clients that force their own dark mode (some Gmail and Outlook Windows builds) recolour on their own, so the header is
 * already dark navy with white text and the button is dark text on gold: both stay readable whichever way they invert.
 */
const NAVY = '#004675', DEEP = '#00304f', INK = '#0e283a', MUTED = '#4a6073', LINE = '#dde5ec', TEAL = '#00718a', GOLD = '#e8b84b', PAGE = '#eef3f8', SOFT = '#f4f8fb';
const FONT = "Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace";

const DARK_CSS = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (prefers-color-scheme:dark){
  .bg{background-color:#08141d !important}
  .card{background-color:#102534 !important;border-color:#23465e !important}
  .txt{color:#e8f0f6 !important}
  .mut{color:#9fb6c7 !important}
  .line{border-color:#23465e !important}
  .soft{background-color:#16354a !important;border-color:#2c5b78 !important}
  .lnk{color:#5fd0e6 !important}
  .codebox{background-color:#08141d !important;border-color:#2c5b78 !important;color:#ffd166 !important}
}
[data-ogsc] .txt{color:#e8f0f6 !important}
[data-ogsc] .mut{color:#9fb6c7 !important}
[data-ogsc] .lnk{color:#5fd0e6 !important}
[data-ogsc] .codebox{color:#ffd166 !important}
[data-ogsb] .bg{background-color:#08141d !important}
[data-ogsb] .card{background-color:#102534 !important}
[data-ogsb] .soft{background-color:#16354a !important}
[data-ogsb] .codebox{background-color:#08141d !important}
@media only screen and (max-width:520px){
  .pad{padding:20px 18px !important}
  .code{font-size:28px !important;letter-spacing:6px !important}
  .btn a{display:block !important}
}`;

import type { Brand } from '../brand';
interface Branding { base?: string; brand?: Pick<Brand, 'name' | 'product' | 'custom'> }
const DEF = { name: 'Your Company', product: 'Q&A', custom: false };
/** Greet by first name: "Alice Network" -> "Alice", "Network, Alice" -> "Alice". */
export const first = (name: string): string => { const t = name.trim(); const m = /^[^,]+,\s*(\S+)/.exec(t); return (m ? m[1]! : t.split(/\s+/)[0]) || t; };
const nm = (o: Branding) => (o.brand ?? DEF);

function shell(title: string, bodyHtml: string, o: Branding & { preheader?: string; label?: string } = {}): string {
  const b = nm(o);
  const logo = o.base
    ? `<img src="${esc(o.base)}/brand/logo" height="27" alt="${esc(b.name)}" style="display:block;border:0;outline:none;height:27px;${b.custom ? 'width:auto;max-width:200px;' : 'width:112px;'}color:#ffffff;font-size:18px;font-weight:700;">`
    : `<span style="font-size:20px;font-weight:700;color:#ffffff;">${esc(b.name)}</span>`;
  const pre = o.preheader ? `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${esc(o.preheader)}${'&nbsp;&zwnj;'.repeat(30)}</div>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${esc(title)}</title><style>${DARK_CSS}</style></head>
<body class="bg" style="margin:0;padding:0;background-color:${PAGE};font-family:${FONT};color:${INK};-webkit-text-size-adjust:100%;">${pre}
<table role="presentation" class="bg" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:${PAGE};"><tr><td align="center" style="padding:28px 12px;">
<table role="presentation" class="card" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid ${LINE};border-radius:12px;overflow:hidden;">
<tr><td style="background-color:${DEEP};background-image:linear-gradient(160deg,${DEEP},${NAVY});padding:20px 28px;border-bottom:3px solid ${GOLD};">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
<td align="left" valign="middle">${logo}</td>
<td align="right" valign="middle" style="font-family:${FONT};font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#b9d3e4;">${esc(o.label || 'Questionnaire')}</td>
</tr></table></td></tr>
<tr><td class="pad txt" style="padding:30px 28px 8px;font-family:${FONT};font-size:15px;line-height:1.6;color:${INK};">
<h1 class="txt" style="margin:0 0 18px;font-size:22px;line-height:1.3;font-weight:700;color:${INK};">${esc(title)}</h1>
${bodyHtml}</td></tr>
<tr><td class="pad line mut" style="padding:18px 28px 24px;border-top:1px solid ${LINE};font-family:${FONT};font-size:12px;line-height:1.5;color:${MUTED};">
Sent by ${esc(b.name)}. If you were not expecting this email you can ignore it.</td></tr>
</table></td></tr></table></body></html>`;
}

const p = (html: string) => `<p class="txt" style="margin:0 0 14px;color:${INK};">${html}</p>`;
const small = (html: string) => `<p class="mut" style="margin:0 0 14px;font-size:13px;color:${MUTED};">${html}</p>`;

const button = (url: string, label: string) =>
  `<table role="presentation" class="btn" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 18px;"><tr><td style="border-radius:8px;background-color:${GOLD};">
<a href="${esc(url)}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:700;color:${INK};text-decoration:none;border-radius:8px;">${esc(label)}</a></td></tr></table>
${small(`Or paste this link into your browser:<br><a class="lnk" href="${esc(url)}" style="color:${TEAL};word-break:break-all;">${esc(url)}</a>`)}`;

const note = (text: string) =>
  `<div class="soft txt" style="margin:0 0 16px;padding:12px 14px;background-color:${SOFT};border:1px solid ${LINE};border-left:4px solid ${TEAL};border-radius:6px;white-space:pre-wrap;color:${INK};">${esc(text)}</div>`;

const facts = (rows: [string, string][]) =>
  `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 16px;">${rows.map(([k, v]) =>
    `<tr><td class="mut" style="padding:3px 16px 3px 0;font-size:13px;color:${MUTED};vertical-align:top;">${esc(k)}</td><td class="txt" style="padding:3px 0;font-size:14px;font-weight:600;color:${INK};">${esc(v)}</td></tr>`).join('')}</table>`;

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export function invitation(p0: Branding & { name: string; assessor: string; title: string; client: string; url: string; due?: string | null; message?: string; reminder?: boolean; code?: boolean }) {
  const who = p0.assessor || nm(p0).name;
  const html = shell(p0.reminder ? `Reminder: ${p0.title}` : p0.title, [
    p(`Hi ${esc(first(p0.name))},`),
    p(`${esc(who)} has asked you to complete the <strong>${esc(p0.title)}</strong> for <strong>${esc(p0.client)}</strong>.`),
    p0.message ? note(p0.message) : '',
    p0.due ? p(`Please complete it by <strong>${esc(formatDate(p0.due))}</strong>.`) : '',
    button(p0.url, 'Open the questionnaire'),
    small(`Your answers save as you go, so you can close the page and come back using the same link.${p0.code === false ? '' : ' Each time you open it we email you a 6-digit code to confirm it is you.'}`),
    small('Need a hand? Once you are in you can invite colleagues to answer alongside you. They each get their own link, and everything you all enter is saved together.'),
  ].join(''), { base: p0.base, brand: p0.brand, preheader: `${who} has asked you to complete the ${p0.title} for ${p0.client}.` });
  const text = `Hi ${first(p0.name)},\n\n${who} has asked you to complete the ${p0.title} for ${p0.client}.\n\n${p0.message ? p0.message + '\n\n' : ''}${p0.due ? `Please complete it by ${formatDate(p0.due)}.\n\n` : ''}Open it here:\n${p0.url}\n\nYour answers save as you go, so you can come back using the same link.${p0.code === false ? '' : ' Each time you open it we email you a 6-digit code to confirm it is you.'}\n\nOnce you are in you can invite colleagues to answer alongside you. They each get their own link, and everything you all enter is saved together.\n`;
  return { subject: `${p0.reminder ? 'Reminder: ' : ''}${p0.title} for ${p0.client}`, html, text };
}

/** One note to the people who asked to be told (the Cc list): who was invited. No personal links, so nothing here opens anyone's answers. */
export function invitationSummary(p0: Branding & { by: string; title: string; client: string; people: { name: string; email: string }[]; due?: string | null; message?: string }) {
  const n = p0.people.length;
  const html = shell('Invitations sent', [
    p(`${esc(p0.by)} has invited ${n === 1 ? 'one person' : n + ' people'} to complete the <strong>${esc(p0.title)}</strong> for <strong>${esc(p0.client)}</strong>.`),
    facts([['Invited', p0.people.map((x) => `${x.name} (${x.email})`).join(', ')], ...(p0.due ? [['Due', formatDate(p0.due)] as [string, string]] : [])]),
    p0.message ? note(p0.message) : '',
    small('You are copied for information only. Each person has their own private link, which is not included here.'),
  ].join(''), { base: p0.base, brand: p0.brand, label: 'Copy', preheader: `${p0.by} invited ${p0.people.map((x) => x.name).join(', ')}.` });
  const text = `${p0.by} has invited ${p0.people.map((x) => `${x.name} (${x.email})`).join(', ')} to complete the ${p0.title} for ${p0.client}.\n${p0.due ? `Due: ${formatDate(p0.due)}\n` : ''}${p0.message ? `\n${p0.message}\n` : ''}\nYou are copied for information only. Each person has their own private link, which is not included here.\n`;
  return { subject: `Invitations sent: ${p0.title} for ${p0.client}`, html, text };
}

/** The one-time sign-in code. `minutes` is how long it works. */
export function loginCode(p0: Branding & { name: string; code: string; title: string; client: string; minutes: number }) {
  const spaced = `${p0.code.slice(0, 3)} ${p0.code.slice(3)}`;
  const html = shell('Your sign-in code', [
    p(`Hi ${esc(first(p0.name))}, here is your code for the <strong>${esc(p0.title)}</strong> (${esc(p0.client)}):`),
    `<div class="codebox code" style="margin:6px 0 18px;padding:16px 12px;text-align:center;background-color:${SOFT};border:1px solid ${LINE};border-radius:10px;font-family:${MONO};font-size:34px;font-weight:700;letter-spacing:10px;color:${NAVY};">${esc(spaced)}</div>`,
    small(`It works for ${p0.minutes} minutes and only once. Type it into the page you have open. If you did not just open the questionnaire link, do not share this code and you can ignore this email.`),
  ].join(''), { base: p0.base, brand: p0.brand, label: 'Sign-in code', preheader: `Your code is ${spaced}. It works for ${p0.minutes} minutes.` });
  const text = `Hi ${first(p0.name)},\n\nYour code for the ${p0.title} (${p0.client}) is:\n\n    ${spaced}\n\nIt works for ${p0.minutes} minutes and only once. Type it into the page you have open. If you did not just open the questionnaire link, do not share this code and you can ignore this email.\n`;
  return { subject: `${p0.code} is your sign-in code`, html, text };
}

/** A respondent invited a colleague to help answer their questionnaire. */
export function collaboratorInvite(p0: Branding & { name: string; by: string; title: string; client: string; url: string; due?: string | null; code?: boolean }) {
  const html = shell(`Help with the ${p0.title}`, [
    p(`Hi ${esc(first(p0.name))},`),
    p(`<strong>${esc(p0.by)}</strong> has invited you to help answer the <strong>${esc(p0.title)}</strong> for <strong>${esc(p0.client)}</strong>.`),
    p0.due ? p(`It is due by <strong>${esc(formatDate(p0.due))}</strong>.`) : '',
    button(p0.url, 'Open the questionnaire'),
    small(`You and ${esc(p0.by)} are working on the same set of answers. Whatever either of you saves is there for the other, so it is worth agreeing who takes which section.${p0.code === false ? '' : ' When you open the link we email you a 6-digit code to confirm it is you.'} Only ${esc(p0.by)} can submit it at the end.`),
  ].join(''), { base: p0.base, brand: p0.brand, label: 'Invitation', preheader: `${p0.by} has invited you to help answer the ${p0.title} for ${p0.client}.` });
  const text = `Hi ${first(p0.name)},\n\n${p0.by} has invited you to help answer the ${p0.title} for ${p0.client}.\n\n${p0.due ? `It is due by ${formatDate(p0.due)}.\n\n` : ''}Open it here:\n${p0.url}\n\nYou and ${p0.by} are working on the same set of answers. Whatever either of you saves is there for the other.${p0.code === false ? '' : ' When you open the link we email you a 6-digit code to confirm it is you.'} Only ${p0.by} can submit it at the end.\n`;
  return { subject: `${p0.by} invited you to help with the ${p0.title}`, html, text };
}

export function submitted(p0: Branding & { respondent: string; respondentEmail: string; title: string; client: string; url: string; helpers?: string[] }) {
  const html = shell('Questionnaire submitted', [
    facts([['From', `${p0.respondent} (${p0.respondentEmail})`], ['Questionnaire', p0.title], ['Client', p0.client], ...(p0.helpers?.length ? [['Helped by', p0.helpers.join(', ')] as [string, string]] : [])]),
    button(p0.url, 'Review the answers'),
  ].join(''), { base: p0.base, brand: p0.brand, label: 'Admin', preheader: `${p0.respondent} submitted the ${p0.title} for ${p0.client}.` });
  const text = `${p0.respondent} (${p0.respondentEmail}) submitted the ${p0.title} for ${p0.client}.\n${p0.helpers?.length ? `Helped by: ${p0.helpers.join(', ')}\n` : ''}\nReview: ${p0.url}\n`;
  return { subject: `Submitted: ${p0.title} for ${p0.client}`, html, text };
}

export function testMessage(by: string, o: Branding = {}) {
  const b = nm(o), app = `${b.name} ${b.product}`;
  const html = shell('Test email', [p(`This is a test from ${esc(app)}, requested by ${esc(by)}.`), p('If you can read it, and it looks right in both light and dark mode, SES is set up correctly.')].join(''), { ...o, label: 'Test', preheader: 'SES is working.' });
  return { subject: `${app} test email`, html, text: `This is a test from ${app}, requested by ${by}. If you can read it, SES is set up correctly.\n` };
}

export function breakglassUsed(p0: Branding & { at: string; ip: string; how: string; https: boolean }) {
  const html = shell('Break-glass sign-in used', [
    p(`The break-glass admin account was just used to sign in to ${esc(nm(p0).name)} ${esc(nm(p0).product)}, with ${esc(p0.how)}.`),
    facts([['Time (UTC)', p0.at], ['From', p0.ip]]),
    p(`If this was not one of you, sign in with Microsoft now, check the activity log, and rotate the account with <code style="font-family:${MONO};">npm run setup -- --new-breakglass</code>.`),
  ].join(''), { base: p0.base, brand: p0.brand, label: 'Security alert', preheader: 'The break-glass admin account was just used.' });
  const text = `The break-glass admin account was just used to sign in to ${nm(p0).name} ${nm(p0).product}, with ${p0.how}.\n\nTime: ${p0.at} (UTC)\nFrom: ${p0.ip}\n\nIf this was not one of you, sign in with Microsoft now, check the activity log, and rotate the account with: npm run setup -- --new-breakglass\n`;
  return { subject: 'Break-glass sign-in used', html, text };
}
