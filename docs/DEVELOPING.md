# Q&A: developer notes

Online questionnaires on a Cloudflare Worker + D1. An admin (signed in with Microsoft) creates an **assessment** from a questionnaire template, invites people by email (SES), and each person fills it in from their own personal link. Answers autosave. The admin sees every person's answers side by side, records findings, and prints or exports the result.

No questionnaire ships with the app. Build one in the admin (Questionnaires > New questionnaire), import a template JSON, or convert a Word document with `tools/docx-to-template.mjs`.

## How it works

| Who | Where | Auth |
| --- | --- | --- |
| Admins | `/admin` | Microsoft Entra sign-in, **and** the email must be on the Admins list |
| Clients | `/r/<token>` | The link is the credential (256-bit random, only its hash is stored) |

- Each invited person has their own link and their own answers, optionally limited to some sections. Resending an email makes a new link and kills the old one.
- Section 10 (findings and actions) is the assessor's table. Clients never receive it.
- Output: print/PDF report (`/admin/report?id=`, use the browser's Save as PDF), answers CSV, findings CSV, full JSON.
- **Microsoft sign-in, SES and the admin list are configured in the admin UI (Settings), not in `npm run setup`.** The client secret and SES secret are encrypted (AES-GCM) in D1 with `ENCRYPTION_KEY` and never returned by the API.

## Set up

Deploy to Cloudflare button: the build runs `npm run build` then `npm run deploy` (`tools/deploy.mjs`, migrations first, by binding name `DB`). Secrets come from `.dev.vars.example` and the `cloudflare.bindings` descriptions in `package.json`. `INITIAL_BREAKGLASS_PASSWORD` creates the break-glass account on first use (`ensureInitialBreakglass` in `src/breakglass.ts`) only when none exists.

`wrangler.jsonc` is a generic template: no database id, no domain. Your own values live in `private/wrangler.jsonc` (git-ignored). `npm run setup` creates it from the template the first time (paths adjusted with `../`) and fills in the database id and domain; setup, `npm run deploy`, `npm run migrate:remote` and break-glass changes then use it automatically. Local development and the tests always use the committed template. Commands refer to the database by its binding (`DB`), so it can be named anything.

```bash
npm install
npm run setup                 # interactive: asks a few questions, then does everything below
```

`npm run setup` (use `--plan` to preview, `--yes` for defaults):

1. Creates the D1 database in **Oceania** (`--location oc` hint) and keeps the Worker near Sydney (`placement` in `wrangler.jsonc`; answer no to remove it).
2. Turns on **D1 read replication**. Wrangler has no command for this, so it uses the Cloudflare API with a token you paste (permission *D1 Edit*; used once, never saved). If you skip it, switch it on in the dashboard (D1 > database > Settings). The Worker uses the **Sessions API** (`src/db.ts`) either way.
3. Applies migrations, deploys, creates the Worker secrets.
4. Creates the **break-glass admin account** (it asks for a username, default `break-glass`) and prints, **once**: the Worker secret key (`ENCRYPTION_KEY`) and the break-glass username and password. Save them in the password manager; the screen is cleared after you press Enter. Only a hash of the password goes in D1. Replace the account with `npm run setup -- --new-breakglass`.

**There is no setup token.** The break-glass account is how the first person gets in. At its first sign-in (username and password, code box blank) the app makes you register an authenticator app in the UI: scan a QR code with Microsoft Authenticator or Google Authenticator, confirm with a 6-digit code, and save your 10 single-use recovery keys (shown once). Until that is done the account can do nothing else. From then on sign-in needs the username, the password **and** an authenticator code (or one recovery key). To replace the authenticator and recovery keys, sign in with break-glass and use Settings > Security (it asks for the password again). Five wrong tries lock it for 15 minutes, a session lasts one hour, every use is logged and emailed to the admins, and it is exempt from the Turnstile bot check so a bad key can never lock everyone out. The window to worry about is between setup and the first sign-in: until the authenticator is registered the password alone opens it, so sign in straight after setup.

**Bot check:** Settings > Bot check takes a Cloudflare Turnstile site key and secret key (secret encrypted). It can only be switched on after a real check passes with those keys. It covers the Microsoft sign-in button and the client's Submit.

**Post-quantum:** see Settings > Security. Browser to Cloudflare uses hybrid X25519MLKEM768 when the browser offers it (Cloudflare default; the page shows what *your* connection used). At rest the app uses AES-256-GCM and SHA-256. Microsoft's RS256 tokens and AWS's transport are outside this app's control, and Cloudflare's post-quantum certificates are not available yet. Nothing here claims more than that.

**"Everything in Oceania"** is a best effort: D1 location is a hint (it runs in the nearest place it can), read replicas appear in every D1 region, the edge still terminates TLS wherever the visitor is, and cron runs anywhere.

Then open `<worker url>/admin/login`, choose "Break-glass sign-in", register the authenticator, and in Settings:

1. **Microsoft sign-in:** register an Entra app (single tenant), add the redirect URI shown on that page, paste tenant ID, client ID and secret.
2. **Admins:** add yourself (and anyone else). Only people on this list get in.
3. **Test sign-in**, then sign out of break-glass and use Microsoft from then on.
4. **Email (SES):** region, IAM access key (needs `ses:SendEmail`), a verified From address. Use "Send test email".

If Microsoft sign-in breaks later and nobody can get in, use the break-glass account again.

## Develop

```bash
npm run setup -- --local      # .dev.vars + local database
npm run dev                   # http://localhost:8787/admin/login > Break-glass sign-in (credentials printed by the setup command)
npm run typecheck && npm test
npm run e2e                   # real local Worker against mock Microsoft + SES (wipes .wrangler/e2e-state)
```

## Adding another questionnaire

Write a template JSON (the shape is checked in `src/template.ts`; `test/sample-template.mjs` is a small example) or convert a Word document with the same layout:

```bash
node tools/docx-to-template.mjs "My questionnaire.docx" my-questionnaire.json --slug my-questionnaire --title "My Questionnaire"
```

Then Admin, Questionnaires, **Import template (JSON)**. Importing the same slug again creates a new version; existing assessments keep the version they started with.

## What is not verified

- `npm run setup` against a real Cloudflare account (only `--plan` and `--local` were run). That includes the read-replication API call, the `--location oc` create and the `placement` setting, all taken from Cloudflare's docs but never run.
- Cloudflare Turnstile against the real service (the end-to-end run uses a mock siteverify). The CSP allows `challenges.cloudflare.com` for scripts and frames; confirm the widget renders.
- Read replicas and bookmarks on real D1: the local database issues no replicas, so only the code paths were tested.
- Scanning the terminal QR code with a phone (the text key can be typed instead).
- Real Microsoft Entra and real SES: the end-to-end run uses mocks that follow the documented protocols (PKCE code flow, RS256 ID token, SigV4-signed SES v2 call). Do the Settings walkthrough above once on the real services.
- Phone-width layout in a real browser: the responsive CSS follows the style rules in CLAUDE.md but was only checked at desktop width.
- Rate limiting on the sign-in endpoints. The respondent link is a 256-bit secret, so guessing is not practical, but add a Workers rate limit rule in Cloudflare if the Worker is exposed publicly.


## Custom domain, avatar and phone notes

- `npm run setup` asks for a custom domain (or pass `--domain=qanda.example.com.au`). It writes a Workers custom-domain route to `wrangler.jsonc`, turns `workers.dev` off, and saves the public URL. The domain's zone must be in the same Cloudflare account. Not verified against a real deploy. Add `https://<domain>/auth/callback` as the Entra redirect URI.
- Top right is a round avatar with a menu (appearance, sign out). Break-glass always shows "BA". Entra users show their initials, or their Microsoft profile photo, which is fetched at sign-in (Graph `/me/photos/96x96`, stored as a small data URL). That needs the delegated `User.Read` permission on the Entra app; without it the initials are shown.
- Phone width: the top bar no longer overflows at 390px and the avatar/menu items are 44px touch targets. Measured in a 390px frame, not on a real phone.

## Emailed code and colleagues

- Opening a link asks for a 6-digit code emailed to the invited address (10 minutes, single use, 5 wrong tries kills it, 45 s between codes, 6 per hour). A correct code gives a 12-hour bearer session sent as the `x-qa-session` header (respondent pages still use no cookies). Per assessment it can be switched off (`require_code`).
- A respondent can invite up to 10 colleagues from the Team step. Each gets their own link and their own emailed code, and all of them read and write the respondent's one set of answers (changes from others appear within about 12 seconds). Only the respondent can submit, invite or remove people. Admins see colleagues under the respondent.
- All emails share one layout with light and dark support (`prefers-color-scheme` plus Outlook `data-ogsc`/`data-ogsb` rules). Not yet seen in real Gmail, Outlook or Apple Mail.
