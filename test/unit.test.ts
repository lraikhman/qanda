import { describe, expect, it } from 'vitest';
import { b64url, decrypt, encrypt, fromB64url, keyBytes, safeEqual, sha256hex } from '../src/crypto';
import { validateTemplate, questionIds, clientSections } from '../src/template';
import { verifyIdToken, JwtError } from '../src/jwt';
import { cell, responsesCsv } from '../src/export';
import { invitation, first } from '../src/mail/templates';
import { matchTotp, base32Decode, base32Encode, hotp } from '../src/totp';
import { checkPassword, TOTP_AAD, normCode } from '../src/breakglass';
import { makeBreakglass } from '../tools/breakglass.mjs';
import { sampleTemplate } from './sample-template.mjs';
const builtin = sampleTemplate();
import type { Env } from '../src/env';

const env = { ENCRYPTION_KEY: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))) } as Env;

describe('encryption key forms', () => {
  it('takes base64 of 32 bytes as is', async () => {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    expect([...(await keyBytes(btoa(String.fromCharCode(...raw))))]).toEqual([...raw]);
  });
  it('hashes any long random string down to 32 bytes, the same way each time', async () => {
    const a = await keyBytes('  a-long-random-string-typed-in-at-deploy-time  ');
    expect(a.length).toBe(32);
    expect([...a]).toEqual([...(await keyBytes('a-long-random-string-typed-in-at-deploy-time'))]);
  });
  it('refuses a short key', async () => { await expect(keyBytes('short')).rejects.toThrow(/at least 32/); });
});

describe('crypto', () => {
  it('round-trips and binds the value to its name', async () => {
    const c = await encrypt(env, 'secret value', 'sso.client_secret');
    expect(c.startsWith('v1.')).toBe(true);
    expect(c).not.toContain('secret value');
    expect(await decrypt(env, c, 'sso.client_secret')).toBe('secret value');
    await expect(decrypt(env, c, 'email.secret_access_key')).rejects.toThrow();
  });
  it('base64url and compare', async () => {
    const b = crypto.getRandomValues(new Uint8Array(33));
    expect([...fromB64url(b64url(b))]).toEqual([...b]);
    expect(await safeEqual('abc', 'abc')).toBe(true);
    expect(await safeEqual('abc', 'abd')).toBe(false);
    expect(await sha256hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('template', () => {
  it('accepts a questionnaire: 80 questions, findings kept apart', () => {
    const t = validateTemplate(builtin);
    expect(questionIds(t, null).length).toBe(80);
    expect(t.sections.at(-1)!.kind).toBe('findings');
    expect(clientSections(t, null).some((s) => s.kind === 'findings')).toBe(false);
    expect(clientSections(t, ['s1']).length).toBe(1);
  });
  it('rejects duplicates and bad ids', () => {
    const t = structuredClone(builtin) as any;
    t.sections[1].questions[0].id = t.sections[0].questions[0].id;
    expect(() => validateTemplate(t)).toThrow(/repeated/);
    const u = structuredClone(builtin) as any;
    u.sections[0].id = 'has space';
    expect(() => validateTemplate(u)).toThrow();
    expect(() => validateTemplate({})).toThrow();
  });
});

async function makeJwt(claims: Record<string, unknown>, opts: { alg?: string; kid?: string } = {}) {
  const kp = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1' });
  const body = enc(claims);
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(`${head}.${body}`)));
  return { token: `${head}.${body}.${sig}`, keys: [{ kty: 'RSA', kid: 'k1', n: jwk.n!, e: jwk.e! }] };
}

describe('id token', () => {
  const base = { iss: 'https://login.example/t/v2.0', aud: 'client', exp: Math.floor(Date.now() / 1000) + 600, nonce: 'n1', email: 'a@b.com' };
  const want = { issuer: base.iss, audience: 'client', nonce: 'n1' };
  it('accepts a good token', async () => {
    const { token, keys } = await makeJwt(base);
    expect((await verifyIdToken(token, { ...want, keys })).email).toBe('a@b.com');
  });
  it.each([
    ['wrong issuer', { iss: 'https://evil/v2.0' }],
    ['wrong audience', { aud: 'other' }],
    ['expired', { exp: Math.floor(Date.now() / 1000) - 3600 }],
    ['wrong nonce', { nonce: 'zzz' }],
  ])('refuses %s', async (_n, patch) => {
    const { token, keys } = await makeJwt({ ...base, ...patch });
    await expect(verifyIdToken(token, { ...want, keys })).rejects.toThrow(JwtError);
  });
  it('refuses another key, a non-RS256 algorithm and a tampered payload', async () => {
    const a = await makeJwt(base), b = await makeJwt(base);
    await expect(verifyIdToken(a.token, { ...want, keys: b.keys })).rejects.toThrow('bad signature');
    const none = await makeJwt(base, { alg: 'none' });
    await expect(verifyIdToken(none.token, { ...want, keys: none.keys })).rejects.toThrow('algorithm');
    const [h, , s] = a.token.split('.');
    const forged = `${h}.${b64url(new TextEncoder().encode(JSON.stringify({ ...base, email: 'root@b.com' })))}.${s}`;
    await expect(verifyIdToken(forged, { ...want, keys: a.keys })).rejects.toThrow('bad signature');
  });
});

describe('csv and email', () => {
  it('neutralises spreadsheet formulas and quotes', () => {
    expect(cell('=1+1')).toBe(`"'=1+1"`);
    expect(cell('say "hi"')).toBe('"say ""hi"""');
    expect(cell(null)).toBe('""');
  });
  it('one row per question per person', () => {
    const t = validateTemplate(builtin);
    const csv = responsesCsv({ client: 'X', title: 'T', date: null }, t, { respondents: [{ id: 'r1', name: 'A', email: 'a@x.com', status: 'submitted', submittedAt: null }], answers: { '1.1': { r1: { answer: 'yes', evidence: '=cmd', updatedAt: 'now' } } } });
    expect(csv.split('\r\n').length).toBe(80 + 2);
    expect(csv).toContain(`"'=cmd"`);
    expect(csv).toContain('"Yes"');
  });
  it('escapes names in the invitation', () => {
    const m = invitation({ name: '<b>x</b>', assessor: 'A', title: 'T', client: 'C & D', url: 'https://x/r/abc', due: '2026-12-31' });
    expect(m.html).not.toContain('<b>x</b>');
    expect(m.html).toContain('C &amp; D');
    expect(m.text).toContain('31/12/2026');
  });
});

describe('totp (RFC 6238)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  it('matches the RFC test vectors', async () => {
    const k = base32Decode(secret);
    expect(await hotp(k, Math.floor(59 / 30))).toBe('287082');
    expect(await hotp(k, Math.floor(1111111109 / 30))).toBe('081804');
    expect(await hotp(k, Math.floor(2000000000 / 30))).toBe('279037');
  });
  it('accepts one step of drift, reports the step, and refuses anything else', async () => {
    const t = 1111111109_000;
    expect(await matchTotp(secret, '081804', t)).toBe(Math.floor(1111111109 / 30));
    expect(await matchTotp(secret, '081804', t + 30_000)).toBe(Math.floor(1111111109 / 30)); // one step late
    expect(await matchTotp(secret, '081804', t + 90_000)).toBeNull();
    expect(await matchTotp(secret, '12345', t)).toBeNull();
    expect(await matchTotp(secret, 'abcdef', t)).toBeNull();
  });
});

describe('break-glass credentials made by setup are readable by the Worker', () => {
  it('the password hash lines up, the username is checked, and nothing secret is in the SQL', async () => {
    const b = makeBreakglass({ username: ' Leo.Admin ' });
    expect(b.username).toBe('leo.admin');
    const pw = /pbkdf2\$[^']+/.exec(b.sql)![0];
    expect(await checkPassword(pw, b.password)).toBe(true);
    expect(await checkPassword(pw, b.password.toLowerCase().replace(/-/g, ' '))).toBe(true); // typed from paper
    expect(await checkPassword(pw, 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA')).toBe(false);
    expect(b.sql).toContain("'leo.admin'");
    expect(b.sql).not.toContain(b.password);
    expect(b.sql).not.toMatch(/v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/); // no encrypted authenticator: it is registered in the UI
    expect(makeBreakglass({ username: 'SysAdmin@qanda.local' }).username).toBe('sysadmin@qanda.local');
    expect(() => makeBreakglass({ username: 'x' })).toThrow();
    expect(() => makeBreakglass({ username: "a'; drop table x;--" })).toThrow();
  });
});

describe('authenticator secrets made in the UI', () => {
  it('base32 round trips and is what authenticator apps expect', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const enc = base32Encode(bytes);
    expect(enc).toMatch(/^[A-Z2-7]{32}$/);
    expect(Buffer.from(base32Decode(enc))).toEqual(Buffer.from(bytes));
    expect(base32Encode(new TextEncoder().encode('12345678901234567890'))).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });
});

describe('greeting', () => {
  it('uses the first name only', () => {
    expect(first('Alice Network')).toBe('Alice');
    expect(first('  Bob  ')).toBe('Bob');
    expect(first('Network, Alice')).toBe('Alice');
    expect(first('Madonna')).toBe('Madonna');
    expect(invitation({ name: 'Alice Network', assessor: 'Ada', title: 'T', client: 'C', url: 'https://x/r/y' }).html).toContain('Hi Alice,');
  });
});
