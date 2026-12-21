import { getBrand, getLogo } from './brand';
import type { Env, RawEnv } from './env';
import { withD1Session } from './db';
import { HttpError, errorResponse } from './http';
import { checkOrigin, getAdmin, requireAdmin } from './auth/session';
import { purgeExpired } from './auth/oidc';
import { handleAuth } from './routes/auth';
import { handleAdminApi } from './routes/admin';
import { handleRespond } from './routes/respond';

const CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

/** Known crawlers, AI scrapers and SEO bots get a 403 for everything except robots.txt. The user agent can be faked, so this is a courtesy filter. The real protection is that every page needs a link or a sign-in. */
const BOT_UA = /(GPTBot|ChatGPT[-_ ]?User|OAI[-_ ]?SearchBot|ClaudeBot|Claude[-_ ]?Web|Claude[-_ ]?User|Claude[-_ ]?SearchBot|anthropic[-_ ]?ai|CCBot|Google[-_ ]?Extended|GoogleOther|PerplexityBot|Perplexity[-_ ]?User|Bytespider|Amazonbot|Applebot|Applebot[-_ ]?Extended|FacebookBot|meta[-_ ]?externalagent|meta[-_ ]?externalfetcher|cohere[-_ ]?ai|cohere[-_ ]?training[-_ ]?data[-_ ]?crawler|Diffbot|ImagesiftBot|omgili|omgilibot|PetalBot|YouBot|Timpibot|Kangaroo[ ]?Bot|AI2Bot|Ai2Bot[-_ ]?Dolma|DuckAssistBot|MistralAI[-_ ]?User|Webzio|Scrapy|AhrefsBot|SemrushBot|MJ12bot|DotBot|Googlebot|bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|SeznamBot)/i;

function harden(res: Response, { html = false }: { html?: boolean } = {}): Response {
  const r = new Response(res.body, res);
  r.headers.set('Content-Security-Policy', CSP);
  r.headers.set('X-Content-Type-Options', 'nosniff');
  r.headers.set('Referrer-Policy', 'no-referrer');
  r.headers.set('X-Frame-Options', 'DENY');
  r.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  r.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  r.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (html) r.headers.set('Cache-Control', 'no-store');
  // Scripts and styles are revalidated every time (cheap: they carry an ETag), so a deploy never leaves a browser running new CSS with old JS.
  else if (/javascript|text\/css/.test(r.headers.get('content-type') || '')) r.headers.set('Cache-Control', 'no-cache');
  return r;
}

async function page(env: Env, req: Request, file: string): Promise<Response> {
  const asset = await env.ASSETS.fetch(new Request(new URL(file, req.url), { method: 'GET' }));
  return harden(asset, { html: true });
}

async function brandLogo(env: Env, req: Request): Promise<Response> {
  const logo = await getLogo(env);
  if (!logo) return env.ASSETS.fetch(new Request(new URL('/img/default-logo.png', req.url), { method: 'GET' }));
  return new Response(logo.bytes, { headers: { 'content-type': logo.type, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' } });
}

async function route(req: Request, env: Env, ec: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path.startsWith('/api/r/')) return handleRespond(req, env, ec);

  if (path.startsWith('/api/admin/')) {
    checkOrigin(req);
    return handleAdminApi(req, env, ec, await requireAdmin(env, req));
  }
  if (path.startsWith('/api/')) throw new HttpError(404, 'Not found');
  if (path.startsWith('/auth/')) return handleAuth(req, env, ec);

  if (path.startsWith('/r/')) return page(env, req, '/respond.html');

  if (path === '/admin/login') return page(env, req, '/login.html');
  if (path === '/admin' || path.startsWith('/admin/')) {
    if (!(await getAdmin(env, req))) return new Response(null, { status: 302, headers: { location: '/admin/login', 'cache-control': 'no-store' } });
    return page(env, req, path === '/admin/report' ? '/report.html' : path === '/admin/preview' ? '/respond.html' : '/admin.html');
  }
  if (path === '/brand/logo') return brandLogo(env, req);
  if (path === '/brand.json') return new Response(JSON.stringify(await getBrand(env)), { headers: { 'content-type': 'application/json', 'cache-control': 'no-cache' } });
  if (path === '/') return new Response(null, { status: 302, headers: { location: '/admin' } });
  if (path === '/admin.html' || path === '/report.html' || path === '/respond.html' || path === '/login.html') throw new HttpError(404, 'Not found');

  const asset = await env.ASSETS.fetch(req);
  return harden(asset);
}

export default {
  async fetch(req: Request, raw: RawEnv, ec: ExecutionContext): Promise<Response> {
    const ua = req.headers.get('user-agent') || '';
    if (BOT_UA.test(ua) && new URL(req.url).pathname !== '/robots.txt') {
      return harden(new Response('Automated access is not permitted.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }));
    }
    const { env, finish } = withD1Session(raw, req);
    try {
      const res = await route(req, env, ec);
      return finish(res.headers.has('content-security-policy') ? res : harden(res));
    } catch (e) {
      if (e instanceof HttpError && req.method === 'GET' && !new URL(req.url).pathname.startsWith('/api/') && (e.status === 404)) {
        return finish(harden(new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })));
      }
      return finish(harden(errorResponse(e)));
    }
  },
  async scheduled(_c: ScheduledController, raw: RawEnv): Promise<void> {
    const s = raw.DB.withSession('first-primary');
    await purgeExpired({ ...raw, DB: s, AUTHDB: s });
  },
} satisfies ExportedHandler<RawEnv>;
