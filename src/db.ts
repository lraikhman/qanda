import type { Env, RawEnv } from './env';
import { getCookie, isHttps, setCookie } from './http';

/** What the app uses from D1. Both a plain binding and a Sessions API session satisfy it. */
export interface Db {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

const BOOKMARK_RE = /^[A-Za-z0-9-]{20,160}$/;
export const BOOKMARK_COOKIE = 'qa_bm';
export const BOOKMARK_HEADER = 'x-d1-bookmark';

/**
 * D1 Sessions API, so that read replicas can answer reads without anyone seeing older data than they have already seen.
 *
 *  - `env.DB`      content reads and writes. Reads may go to a replica. The bookmark that comes back is handed to the browser
 *                  (a cookie for the admin, the x-d1-bookmark header for respondents, who have no cookies by design) and
 *                  sent back with the next request, so every read is at least as new as the last thing that person saw or wrote.
 *                  Writes, and every request that is not a GET, start on the primary.
 *  - `env.AUTHDB`  security decisions (is this session valid, is this person still allowed, is this link revoked). Always starts on
 *                  the primary, so a disabled admin or a withdrawn link is refused immediately, not after replica lag.
 */
export function withD1Session(raw: RawEnv, req: Request): { env: Env; finish: (res: Response) => Response } {
  const url = new URL(req.url);
  const respondent = url.pathname.startsWith('/api/r/');
  const mutating = req.method !== 'GET' && req.method !== 'HEAD';
  const sent = respondent ? req.headers.get(BOOKMARK_HEADER) : getCookie(req, BOOKMARK_COOKIE);
  const bookmark = sent && BOOKMARK_RE.test(sent) ? sent : null;
  const useDb = mutating || url.pathname.startsWith('/auth/') ? 'first-primary' : (bookmark ?? 'first-unconstrained');
  const db = raw.DB.withSession(useDb);
  const authdb = raw.DB.withSession('first-primary');
  const env: Env = { ...raw, DB: db, AUTHDB: authdb };
  const finish = (res: Response): Response => {
    const next = db.getBookmark() ?? authdb.getBookmark() ?? bookmark;
    if (!next) return res;
    const r = new Response(res.body, res);
    if (respondent) r.headers.set(BOOKMARK_HEADER, next);
    else r.headers.append('set-cookie', setCookie(BOOKMARK_COOKIE, next, { maxAge: 3600, secure: isHttps(req) }));
    return r;
  };
  return { env, finish };
}
