// Turn a questionnaire .docx into a template JSON the app can import.
//   node tools/docx-to-template.mjs <input.docx> <output.json> [--slug security-questionnaire] [--title "Security Questionnaire"]
// Reads: a heading paragraph "N. Title", optional note paragraphs, then a table whose header row starts with "#"
// (rows are number + question) or "Finding / evidence" (the findings table, filled in by the assessor, not the client).
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const [input, output, ...rest] = process.argv.slice(2);
if (!input || !output) { console.error('usage: node tools/docx-to-template.mjs <input.docx> <output.json> [--slug s] [--title t]'); process.exit(1); }
const opt = (n, d) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : d; };

function readZipEntry(buf, name) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const fname = buf.toString('utf8', p + 46, p + 46 + nlen);
    if (fname === name) {
      const lnlen = buf.readUInt16LE(local + 26), lxlen = buf.readUInt16LE(local + 28);
      const data = buf.subarray(local + 30 + lnlen + lxlen, local + 30 + lnlen + lxlen + csize);
      return method === 0 ? data : inflateRawSync(data);
    }
    p += 46 + nlen + xlen + clen;
  }
  throw new Error(name + ' not found');
}

const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const paraText = (x) => unesc([...x.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join('')).replace(/\s+/g, ' ').trim();

const xml = readZipEntry(readFileSync(input), 'word/document.xml').toString('utf8');
const items = [];
for (const m of xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g)) {
  if (m[0].startsWith('<w:tbl>')) {
    const rows = [...m[0].matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) =>
      [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => [...c[0].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => paraText(p[0])).filter(Boolean).join('\n')));
    items.push({ table: rows });
  } else {
    const t = paraText(m[0]);
    if (t) items.push({ p: t });
  }
}

const tpl = {
  schema: 1,
  slug: opt('--slug', 'security-questionnaire'),
  title: opt('--title', 'Security Questionnaire'),
  description: '', responseHelp: '',
  answerScale: [
    { value: 'yes', label: 'Yes' }, { value: 'partial', label: 'Partial' }, { value: 'no', label: 'No' },
    { value: 'unknown', label: 'Unknown' }, { value: 'na', label: 'N/A' },
  ],
  sections: [], outcomeLabel: 'Assessment outcome / exclusions', footer: '',
};
let cur = null;
for (const it of items) {
  if (it.p !== undefined) {
    const h = /^(\d+)\.\s+(\S.*)$/.exec(it.p);
    if (h && h[2].length < 80 && !/[?]$/.test(h[2])) { cur = { id: 's' + h[1], no: +h[1], title: h[2], note: '', kind: 'questions', questions: [] }; tpl.sections.push(cur); continue; }
    if (/^Purpose:/i.test(it.p)) { tpl.description = it.p.replace(/^Purpose:\s*/i, ''); continue; }
    if (/^Response options:/i.test(it.p)) { tpl.responseHelp = it.p.replace(/^Response options:\s*/i, ''); continue; }
    if (/^Assessment outcome/i.test(it.p)) continue;
    if (/^Questionnaire responses are not/i.test(it.p)) { tpl.footer = it.p; continue; }
    if (/^Client:/i.test(it.p) || /\|\s*Security Questionnaire$/i.test(it.p)) continue; // the per-assessment header: the app fills these in
    if (cur && !cur.questions.length && cur.kind === 'questions') cur.note = (cur.note ? cur.note + ' ' : '') + it.p;
    continue;
  }
  const [head, ...body] = it.table;
  if (!cur || !head) continue;
  if (head[0] === '#') {
    cur.questions = body.filter((r) => r[1]).map((r) => ({ id: `${cur.no}.${r[0]}`, text: r[1] }));
  } else if (/^Finding/i.test(head[0])) {
    cur.kind = 'findings'; cur.columns = head; cur.questions = [];
  }
}
for (const s of tpl.sections) { delete s.no; if (!s.note) delete s.note; }
const total = tpl.sections.reduce((n, s) => n + s.questions.length, 0);
writeFileSync(output, JSON.stringify(tpl, null, 2) + '\n');
console.log(`${tpl.sections.length} sections, ${total} questions -> ${output}`);
for (const s of tpl.sections) console.log(`  ${s.id} ${s.kind} ${s.questions.length}  ${s.title}${s.note ? '  [note]' : ''}`);
