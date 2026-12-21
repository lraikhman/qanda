# Q&A

Questionnaire tool on Cloudflare Workers + D1. docs/DEVELOPING.md has the developer overview and setup (README.MD is the plain-English setup guide); this is what to know before changing it.

## Commands

```
npm run typecheck   # tsc, then tools/check-public.mjs (syntax of every browser module, native dialogs, inline styles in HTML)
npm test            # vitest: crypto, template validation, ID-token checks, CSV, email escaping
npm run e2e         # tools/run-e2e.sh: real local Worker + mock Microsoft/SES (test/mock-services.mjs). Port 8787/8799. Wipes .wrangler/e2e-state
npm run dev         # needs .dev.vars (npm run setup -- --local)
```
`npm run e2e` needs `tools/breakglass.mjs` (it pre-creates the break-glass account). Run all three before saying a change is done. Add new e2e checks to `test/e2e.mjs` in the matching block.

## Stack and layout

TypeScript Worker, no framework (`src/index.ts` routes, `src/routes/{auth,admin,respond}.ts`). D1 only (`migrations/`, never edit a shipped one). Browser code is plain ES modules in `public/`, no build step.

- `src/auth/`: OIDC code flow with PKCE (`oidc.ts`), session cookies stored hashed and re-validated on every request (`session.ts`). `src/jwt.ts` verifies RS256 ID tokens (issuer, audience, nonce, expiry, tid).
- Settings (Microsoft, SES, public URL) live in D1 `settings`; secrets (`SECRET_KEYS` in `src/settings.ts`) are AES-GCM encrypted with `ENCRYPTION_KEY` and write-only through the API. Never read them from `env`.
- `OIDC_AUTHORITY_BASE` and `SES_ENDPOINT` env vars exist only so the e2e can point at mocks.
- `src/template.ts` validates template JSON; templates are versioned, assessments pin a version.

## Rules that are easy to break

- **D1 goes through `env.DB` / `env.AUTHDB`** (Sessions API, `src/db.ts`), never the raw binding. Security decisions (session valid, link revoked, break-glass) use `AUTHDB` (primary); content uses `DB`. Bookmark: cookie `qa_bm` for admin, `x-d1-bookmark` header for respondents (no cookies there).
- **Break-glass** (`src/breakglass.ts`, made only by `tools/breakglass.mjs`): username + password (+ TOTP or single-use recovery key once enrolled), 5 misses lock 15 min, 1-hour session, audited and emailed, hidden from the Admins list. The authenticator is registered **in the UI** at first sign-in via a 15-minute `enrol` session that may only call `/api/admin/breakglass/enrol/*` (`handleAdminApi` blocks everything else with code `enrol`); the secret is pending until a code from it is confirmed. Replacing it from a break-glass session re-asks the password. Keep `PBKDF2_ITERATIONS` equal to the tool's `ITERATIONS` (Workers max 100000). It is deliberately NOT behind Turnstile.
- **Turnstile** keys are in Settings; enabling needs a passing token with those keys. The secret is in `SECRET_KEYS`.
- **No setup token.** There is no bootstrap route, env var or session kind; the first admin is added from the break-glass session. Don't add a way in that skips the password.
- **Only people on `admin_users` get in**, even with a valid Microsoft sign-in. The Entra object id is pinned on first sign-in.
- **Respondent tokens are bearer secrets**: only `sha256(token)` is stored, so a link cannot be re-shown. Resend/"new link" rotate it. Respondent routes (`/api/r/*`) use no cookies and no Origin check on purpose; everything under `/api/admin/*` requires a session and a matching Origin.
- **Avatar**: `avatarMenu()` in `public/lib.js` is the only account/theme/sign-out UI. Break-glass is always "BA". The photo is `admin_users.photo` (data URL from Graph at SSO sign-in; best effort, needs `User.Read`) and is validated as `data:image/(png|jpeg);base64` before use.
- **Findings (a `kind: 'findings'` section) must never be sent to a respondent**: `clientSections()` filters them; keep using it.
- The Worker runs first for every request (`run_worker_first`, `html_handling: none`), so new HTML pages need a mapping in `src/index.ts`.
- Strict CSP (`script-src 'self'; style-src 'self'`): no inline `<script>`, `<style>` or `style=` attributes. Set widths with `el.style.width = ...` in JS. `check-public.mjs` fails on inline ones.
- Email HTML (`src/mail/templates.ts`) uses literal hex values (the brand palette) because email clients ignore CSS variables; that is the one place colour literals are allowed.

## Style (app/admin set)

Colours come only from `public/tokens.css` (dark navy/teal, light mode by re-declaring tokens; `theme.js` sets `data-theme` before paint and defaults to Auto: follows the visitor's system setting live, with a Light/Dark override in the picker). Components are in `public/app.css`. Gold means the single commit action on a form; teal for secondary or in-progress actions; outline is the default; danger only for destructive ones. Text on gold and teal fills is dark (`--qa-field-text`, `--qa-on-accent`). All confirmations and popups use `QAModal` (`public/modal.js`), never `alert/confirm/prompt`. Dates are native date fields (`dateField` in `lib.js`: the browser's own picker, in the visitor's regional format), stored ISO. Inserting text always uses `h()` / `textContent`, never `innerHTML`. Check any new screen in both themes and at 375-420px width.
