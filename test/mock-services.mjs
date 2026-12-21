// Stand-ins for Microsoft sign-in and SES, for the local end-to-end run only. Port 8799.
import { createServer } from 'node:http';
import { generateKeyPairSync, createSign, createHash, randomBytes } from 'node:crypto';

const PORT = 8799, BASE = `http://localhost:${PORT}`;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'mock1', alg: 'RS256', use: 'sig' };
const b64 = (b) => Buffer.from(b).toString('base64url');
const codes = new Map();
const mails = [];
let user = { email: 'admin@example.test', oid: 'oid-admin', name: 'Ada Admin', tid: null, tamper: false };

function idToken(claims, tamper) {
  const head = b64(JSON.stringify({ alg: 'RS256', kid: 'mock1', typ: 'JWT' }));
  const body = b64(JSON.stringify(claims));
  const sign = createSign('RSA-SHA256'); sign.update(`${head}.${body}`);
  const sig = b64(sign.sign(privateKey));
  return tamper ? `${head}.${b64(JSON.stringify({ ...claims, email: 'root@example.test' }))}.${sig}` : `${head}.${body}.${sig}`;
}

const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => r(s)); });

createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  const send = (code, obj, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(obj)); };
  let m;
  if (url.pathname === '/__user' && req.method === 'POST') { user = { ...user, ...JSON.parse(await readBody(req)) }; return send(200, user); }
  if (url.pathname === '/__mails') return send(200, mails);
  if (url.pathname === '/__reset-mails') { mails.length = 0; return send(200, {}); }
  if ((m = /^\/([^/]+)\/discovery\/v2\.0\/keys$/.exec(url.pathname))) return send(200, { keys: [jwk] });
  if ((m = /^\/([^/]+)\/oauth2\/v2\.0\/authorize$/.exec(url.pathname))) {
    const q = url.searchParams;
    const code = randomBytes(12).toString('hex');
    codes.set(code, { tenant: m[1], clientId: q.get('client_id'), nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirect: q.get('redirect_uri'), user: { ...user } });
    const back = new URL(q.get('redirect_uri')); back.searchParams.set('code', code); back.searchParams.set('state', q.get('state'));
    res.writeHead(302, { location: back.toString() }); return res.end();
  }
  if ((m = /^\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(url.pathname)) && req.method === 'POST') {
    const f = new URLSearchParams(await readBody(req));
    const c = codes.get(f.get('code')); codes.delete(f.get('code'));
    if (!c || f.get('client_secret') !== 'test-secret' || f.get('client_id') !== c.clientId || f.get('redirect_uri') !== c.redirect) return send(400, { error: 'invalid_grant', error_description: 'bad code or secret' });
    if (createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== c.challenge) return send(400, { error: 'invalid_grant', error_description: 'pkce' });
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: `${BASE}/${m[1]}/v2.0`, aud: c.clientId, iat: now, nbf: now, exp: now + 3600, nonce: c.nonce, tid: c.user.tid || m[1], oid: c.user.oid, email: c.user.email, name: c.user.name };
    return send(200, { id_token: idToken(claims, c.user.tamper), access_token: 'graph-' + c.user.oid, token_type: 'Bearer' });
  }
  if (url.pathname === '/v1.0/me/photos/96x96/$value') {
    if (req.headers.authorization !== 'Bearer graph-' + user.oid) return send(401, { error: 'bad token' });
    if (!user.photo) return send(404, { error: 'no photo' });
    res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  }
  if (url.pathname === '/turnstile/siteverify' && req.method === 'POST') {
    const b = JSON.parse(await readBody(req));
    const good = b.secret === 'ts-secret' && typeof b.response === 'string' && b.response.startsWith('ok-');
    return send(200, good ? { success: true, hostname: 'example.com', 'error-codes': [] } : { success: false, 'error-codes': ['invalid-input-response'] });
  }
  if (url.pathname === '/v2/email/outbound-emails' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('AWS4-HMAC-SHA256') || !/\/ses\/aws4_request/.test(auth) || !req.headers['x-amz-date']) return send(403, { message: 'bad signature' });
    if (/reject@/.test(body.Destination.ToAddresses[0])) return send(400, { message: 'Email address is not verified.' });
    mails.push({ to: body.Destination.ToAddresses[0], cc: body.Destination.CcAddresses || [], from: body.FromEmailAddress, subject: body.Content.Simple.Subject.Data, text: body.Content.Simple.Body.Text.Data, html: body.Content.Simple.Body.Html.Data, auth, configSet: body.ConfigurationSetName });
    return send(200, { MessageId: 'mock-' + mails.length });
  }
  send(404, { error: 'not found ' + url.pathname });
}).listen(PORT, () => console.log('mock services on ' + PORT));
