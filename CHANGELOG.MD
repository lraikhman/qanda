# Changelog

All notable changes to Q&A, newest first. Nothing has been tagged as a release yet, so entries are grouped by what was built, with the most recent work at the top. The format follows [Keep a Changelog](https://keepachangelog.com/).

## Unreleased

### Deploy to Cloudflare button
- The repository can be deployed with the Deploy to Cloudflare button: no terminal needed. Cloudflare asks for `ENCRYPTION_KEY` and `INITIAL_BREAKGLASS_PASSWORD` (and optionally `INITIAL_BREAKGLASS_USERNAME`), described in `package.json` and `.dev.vars.example`.
- If no break-glass account exists and `INITIAL_BREAKGLASS_PASSWORD` is set, the Worker creates it on first use. It never changes an existing account. The authenticator is still registered in the UI at first sign-in.
- `ENCRYPTION_KEY` may now be any random string of 32 or more characters as well as base64 of 32 bytes (existing keys keep working unchanged).
- Node 22 is now enough (was 26).

### Submissions
- A questionnaire cannot be submitted until every question has an answer (Unknown and N/A count). The client page disables Submit and says how many are left, and the server enforces it too.
- Only one submission is needed per assessment. Once any invited person submits, everyone else sees that it is done and can no longer change or submit. If two people press Submit at the same moment, only the first counts. Reopening the person who submitted lets the others work again.
- The assessment list shows "Submitted" and who submitted, or "Waiting", instead of "0 of 2". The assessment page marks the other invitees as "Not needed".

### Open-source preparation
- Removed every company-specific name from the code: styles, internal names, test data, the Worker and database names, and the custom domain.
- `wrangler.jsonc` is now a generic template with no database id or domain. Your own values live in the git-ignored `private/wrangler.jsonc`, which setup, deploy and migrate use automatically when it exists.
- `npm run deploy` and `npm run migrate:remote` are now plain, non-interactive commands (`tools/deploy.mjs`).
- No questionnaire ships with the app any more. The tests use a made-up sample.
- Added `LICENSE.MD` (MIT), this changelog, a plain-English `README.MD`, and developer notes in `docs/DEVELOPING.md`.

### Bots and crawlers
- Added `robots.txt` disallowing everything and naming about 50 search and AI crawlers, with a `Content-Signal` of no search, no AI training and no AI input.
- Every page and response says not to index, archive, snippet or use for AI.
- Known crawlers, AI scrapers and SEO bots get a 403 everywhere except `robots.txt`.

### Invitations
- Added a "Send a summary to" list on assessments. Each person on it gets one email per send naming who was invited, with no personal links. They never become respondents.
- Invitations go to each person alone, with nobody copied.
- Emails and the client page greet people by first name.
- You can add any number of extra admins to be emailed when someone submits. The creator is always emailed too.

### Questionnaires
- Added a questionnaire builder: create or edit a questionnaire in the admin. Saving always adds a new version, and assessments already started keep the version they began with.
- Added "Preview as client": the real client page, fully interactive, with nothing saved or sent. Available in the builder and on the questionnaire view page.
- Questionnaire titles open a read-only view. Row actions (Use, View, Edit, Download JSON, Delete) are in a ⋮ menu.
- Versions can be deleted unless an assessment uses them.

### Branding
- Settings > General now sets the organisation name, product name and logo (PNG or JPEG, up to 150 KB). They appear in the header, the sign-in and client pages, the printed report and every email. A neutral default is used until you set them.

### Break-glass account
- The break-glass account is now a username and password. You choose the username during setup (an email address is fine).
- The authenticator app and the 10 recovery keys are registered in the admin at first sign-in. Until then the session can do nothing else, and it expires after 15 minutes.
- Replacing the authenticator from Settings > Security asks for the password again.
- Removed the setup token completely. The first admin is added from the break-glass session.

### Changed
- Dates use the browser's own date picker in the visitor's regional format.
- Scripts and styles are re-checked with the server on every load, so a deploy never leaves a browser running mismatched files.
- `npm run deploy` now applies pending database migrations before deploying.
- `npm run setup -- --new-breakglass` brings the database up to date first.
- Spacing and alignment fixes on the recovery keys, sign-in settings and questionnaire list pages.
- Removed several hint texts from the Email settings and the Add admin form.

### Database migrations
- 0005: break-glass username and the first-sign-in enrolment; removes the setup token's session type.
- 0006: extra admins to notify on submit.
- 0007: the summary list on assessments.

## Earlier work

### Look and feel
- Round avatar menu top right with initials, a Microsoft profile photo when there is one, and "BA" for the break-glass account. It holds sign-out and the Auto, Light and Dark theme choice.
- Light theme and a dark theme, following the visitor's system setting by default.
- Phone-width layout fixes, including 44-pixel touch targets.
- A speech-bubble app icon and favicon set.

### Respondents
- Opening a link asks for a 6-digit code emailed to the invited address: 10 minutes, single use, 5 wrong tries kills it, 45 seconds between codes, 6 per hour. It can be switched off per assessment.
- A respondent can invite up to 10 colleagues. Each gets their own link and code, and they all work on one shared set of answers, which update within about 12 seconds. Only the respondent can submit, invite or remove people.
- All emails use one redesigned layout with light and dark mode support, including Outlook.

### Security and platform
- Cloudflare Turnstile bot check, configured in Settings. It can only be switched on after a real check passes with the keys, and it never covers the break-glass sign-in.
- Break-glass sign-in with an authenticator app (Microsoft or Google) and single-use recovery keys, a 15-minute lock after 5 wrong tries, 1-hour sessions, and an audit entry plus an email to the admins on every use.
- Post-quantum posture page in Settings > Security (hybrid key exchange to Cloudflare, AES-256-GCM at rest).
- D1 Sessions API with read replication support, and everything placed in Oceania where possible.
- Interactive `npm run setup`: creates the database, turns on replication, migrates, deploys, creates the secret key and the break-glass account, and can set up a custom domain.

### First version
- A Cloudflare Worker with a D1 database. Admins sign in with Microsoft Entra (set up in the admin UI, not in the setup command) and must be on an admin list.
- Assessments are made from a versioned questionnaire template and sent by email through Amazon SES, which is also configured in the admin UI. Each invited person has a personal link and answers that save automatically; they can be limited to some sections.
- Admins see every person's answers side by side, record findings, and export a printable report, CSV and JSON.
- Secrets (Microsoft client secret, SES secret, Turnstile secret) are encrypted in the database and never shown again.
