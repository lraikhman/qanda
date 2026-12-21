import type { Env } from '../env';
import { HttpError, getCookie, isHttps, json, now, readJson, setCookie } from '../http';
import { safeEqual } from '../crypto';
import { fetchPhoto, finishLogin, loadSso, startLogin } from '../auth/oidc';
import { checkOrigin, clearCookie, createSession, endSession } from '../auth/session';
import { logEvent } from '../data';
import { breakglassAvailable, breakglassLogin, ensureInitialBreakglass } from '../breakglass';
import { publicTurnstile, requireTurnstile } from '../turnstile';
import { tlsGroup } from '../posture';

const STATE_COOKIE = 'qa_oidc';

function toLogin(msg: string): Response {
  return new Response(null, { status: 302, headers: { location: '/admin/login?error=' + encodeURIComponent(msg), 'cache-control': 'no-store' } });
}

export async function handleAuth(req: Request, env: Env, ec: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const secure = isHttps(req);

  if (url.pathname === '/auth/status' && req.method === 'GET') {
    await ensureInitialBreakglass(env); // no-op unless INITIAL_BREAKGLASS_PASSWORD is set and there is no account yet
    return json({
      ssoConfigured: !!(await loadSso(env)),
      breakglassAvailable: await breakglassAvailable(env),
      turnstileSiteKey: await publicTurnstile(env, 'admin'),
    });
  }

  // Microsoft sign-in starts here. With the bot check on it must be a POST that carries the Turnstile token; with it off a plain GET still works.
  if (url.pathname === '/auth/login' && (req.method === 'GET' || req.method === 'POST')) {
    const cfg = await loadSso(env);
    if (req.method === 'GET') {
      if (await publicTurnstile(env, 'admin')) return toLogin('Use the sign-in button on this page.');
      if (!cfg) return toLogin('Microsoft sign-in has not been set up yet. Sign in with the break-glass account to set it up.');
    } else {
      checkOrigin(req);
      const b = await readJson(req, 4096);
      await requireTurnstile(env, req, 'admin', b.turnstile);
      if (!cfg) throw new HttpError(400, 'Microsoft sign-in has not been set up yet.');
    }
    const { url: dest, state } = await startLogin(env, req, cfg!);
    const cookie = setCookie(STATE_COOKIE, state, { maxAge: 600, secure, path: '/auth' });
    if (req.method === 'POST') return json({ url: dest }, 200, { 'set-cookie': cookie });
    return new Response(null, { status: 302, headers: { location: dest, 'set-cookie': cookie, 'cache-control': 'no-store' } });
  }

  if (url.pathname === '/auth/breakglass' && req.method === 'POST') {
    checkOrigin(req);
    const b = await readJson(req, 2048);
    await ensureInitialBreakglass(env);
    const { cookie, enrol } = await breakglassLogin(env, req, ec, b.username, b.password, b.code);
    return json({ ok: true, enrol }, 200, { 'set-cookie': cookie });
  }

  if (url.pathname === '/auth/callback' && req.method === 'GET') {
    const clearState = setCookie(STATE_COOKIE, '', { maxAge: 0, secure, path: '/auth' });
    const fail = (m: string) => { const r = toLogin(m); r.headers.append('set-cookie', clearState); return r; };
    const err = url.searchParams.get('error');
    if (err) return fail(err === 'access_denied' ? 'Sign-in was cancelled.' : 'Microsoft returned an error: ' + (url.searchParams.get('error_description') || err).slice(0, 200));
    const code = url.searchParams.get('code'), state = url.searchParams.get('state');
    if (!code || !state) return fail('Sign-in response was incomplete.');
    const bound = getCookie(req, STATE_COOKIE);
    if (!bound || !(await safeEqual(bound, state))) return fail('Sign-in could not be matched to this browser. Start again.');
    const cfg = await loadSso(env);
    if (!cfg) return fail('Microsoft sign-in is not set up.');
    let who;
    try { who = await finishLogin(env, req, cfg, code, state); }
    catch (e) { return fail(e instanceof HttpError ? e.message : 'Sign-in failed.'); }
    const user = await env.DB.prepare('SELECT id, email, name, oid, active FROM admin_users WHERE email = ? AND breakglass = 0').bind(who.email).first<{ id: string; email: string; name: string; oid: string | null; active: number }>();
    if (!user || !user.active) {
      await logEvent(env, who.email, null, 'signin.refused', 'not on the allowed list');
      return fail(`${who.email} is not on the list of people allowed in. Ask an admin to add you.`);
    }
    if (user.oid && user.oid !== who.oid) {
      await logEvent(env, who.email, null, 'signin.refused', 'account id does not match');
      return fail('This Microsoft account does not match the one registered for that email address.');
    }
    await env.DB.prepare('UPDATE admin_users SET oid = COALESCE(oid, ?), name = CASE WHEN name = \'\' THEN ? ELSE name END, last_login_at = ? WHERE id = ?').bind(who.oid, who.name, now(), user.id).run();
    const photo = await fetchPhoto(env, who.accessToken); // only for people who are allowed in
    if (photo !== undefined) await env.DB.prepare('UPDATE admin_users SET photo = ? WHERE id = ?').bind(photo, user.id).run();
    const cookie = await createSession(env, req, user.id, 'sso');
    await logEvent(env, user.email, null, 'signin', 'microsoft, tls ' + tlsGroup(req));
    const res = new Response(null, { status: 302, headers: { location: '/admin', 'cache-control': 'no-store' } });
    res.headers.append('set-cookie', cookie);
    res.headers.append('set-cookie', clearState);
    return res;
  }

  if (url.pathname === '/auth/logout' && req.method === 'POST') {
    checkOrigin(req);
    await endSession(env, req);
    return json({ ok: true }, 200, { 'set-cookie': clearCookie(req) });
  }

  throw new HttpError(404, 'Not found');
}
