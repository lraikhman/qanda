# Q&A

Send a questionnaire to a client by email, let them (and their colleagues) fill it in online, and see all the answers in one place.

You sign in with your Microsoft work account, build or import a questionnaire, and send it to the people who should answer it. Each person gets their own private link, confirmed by a 6-digit code sent to their email. Their answers save as they type. When they finish, you get an email. You can then add your own findings and print a report or download the answers as a spreadsheet.

It runs on Cloudflare, so there is no server of your own to look after.

## What you need before you start

| You need | Why | Cost |
| --- | --- | --- |
| A **Cloudflare account** | Hosts the app and its database | The free plan is enough to start |
| **Node.js 22 or newer** on your computer | Runs the setup | Free |
| A **Microsoft 365 / Entra** account that can register an app | Lets your team sign in | Included with Microsoft 365 |
| An **Amazon Web Services (AWS)** account with **SES** (Simple Email Service) | Sends the invitation emails | A few cents per thousand emails |
| A **domain name** in your Cloudflare account (optional) | Gives you an address like `questions.yourcompany.com` instead of a long Cloudflare one | Whatever the domain costs |

You do not need to be a developer, but you will type a few commands into a terminal.

## Quickest way: the Deploy to Cloudflare button

If you would rather click than type commands, use this button. It copies the app into your own GitHub or GitLab account, creates the database, applies the database setup and publishes the app, all from Cloudflare's web page.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lraikhman/qanda)

Cloudflare shows a setup page with these boxes:

- **ENCRYPTION_KEY**: a long random string (32 or more characters) that protects the passwords you later store in the app. Make one with `openssl rand -base64 32`, or use a password manager's generator. **Keep a copy.** If you lose it, you will need to re-enter those settings.
- **INITIAL_BREAKGLASS_PASSWORD**: the password for your first sign-in, 16 or more letters or digits. Make one the same way, with `openssl rand -hex 16`. Keep a copy.
- **INITIAL_BREAKGLASS_USERNAME** (optional): the username for that first sign-in. The default is `break-glass`.

When it finishes, open the address Cloudflare shows you and go to **Step 2: Your first sign-in** below, using the username and password you chose. You can delete the two break-glass secrets afterwards in the Cloudflare dashboard (Workers, your app, Settings, Variables and Secrets); they only matter on the first visit.

Limits of this route: you get a `workers.dev` address (add your own domain later in the Cloudflare dashboard under the app's Settings, Domains and Routes), the database is created wherever Cloudflare picks rather than in Oceania, and read copies of the database are not switched on. The command-line setup below does all three for you.

## Step 1 (command-line route): Get the app and run setup

Open a terminal in the folder with this app and run:

```bash
npm install
npm run setup
```

Setup asks you a few questions and does the rest. It will:

1. Ask you to sign in to Cloudflare in your browser.
2. Create the database (kept in Australia and New Zealand where Cloudflare allows) and the web app.
3. Offer to switch on read copies of the database for speed. This needs a Cloudflare API token with the "D1 Edit" permission, which you paste in and which is never saved. You can skip it and switch it on later in the Cloudflare dashboard.
4. Ask whether you want your own domain, and set that up if you do.
5. Ask for a **username** for the emergency "break-glass" account (the suggestion is fine).
6. Show you, **once**, three things: the **secret key**, the **break-glass username** and the **break-glass password**.

**Save those three things in your password manager before you press Enter.** The screen is cleared afterwards and they cannot be shown again. The secret key protects the passwords you later store in the app. If you lose it, you will need to re-enter those settings.

To see what setup would do without changing anything, run `npm run setup -- --plan`.

## Step 2: Your first sign-in

The break-glass account is your way in until Microsoft sign-in is set up. It is also your way back in if Microsoft sign-in ever breaks.

1. Open your app's address and choose **Break-glass sign-in**.
2. Enter the username and password from setup. Leave the code box empty.
3. The app now asks you to register an **authenticator app** (Microsoft Authenticator or Google Authenticator). Scan the picture with your phone and type in the 6-digit code it shows.
4. The app then shows **10 recovery keys, once**. Each works one time if you lose your phone. Save them in your password manager and tick the box to continue.

Do this straight after setup. Until the authenticator is registered, the password on its own opens the account.

From now on, break-glass sign-in needs the username, the password and a code from your phone (or one recovery key). Five wrong tries lock it for 15 minutes, a session lasts one hour, and every use is recorded and emailed to your admins.

## Step 3: Set up Microsoft sign-in

In the app, go to **Settings > Microsoft sign-in**. The page lists what to copy, but in short:

1. In the Microsoft Entra admin centre, go to **App registrations > New registration**. Choose "single tenant" and paste the **redirect address** shown on the Settings page.
2. Create a **client secret** for that app.
3. Back in Q&A, paste the **tenant ID**, the **client ID** and the **secret value**, and save.
4. Choose **Test sign-in**. You will go to Microsoft and come back.

Then go to **Settings > Admins** and add yourself and anyone else on your team. **Only people on this list can get in**, even with a valid Microsoft account. After that, sign out of break-glass and use Microsoft from now on.

## Step 4: Set up email

Go to **Settings > Email (SES)** and enter your AWS region, an access key that is allowed to send email, and a sender address that you have verified in SES. Choose **Send test email** to check it worked. New AWS accounts start in a "sandbox" where SES only sends to addresses you have verified; ask AWS to lift that limit before you invite real clients.

Optional extras:

- **Settings > General** lets you set your organisation's name and logo. They appear in the header, on the client pages and in every email.
- **Settings > Bot check** adds Cloudflare Turnstile, a free check that stops automated submissions.

## Step 5: Send your first questionnaire

1. Go to **Questionnaires > New questionnaire** and type in your sections and questions. Use **Preview as client** to see exactly what the client will see. You can also import a questionnaire file.
2. Go to **Assessments > New assessment**. Pick the questionnaire, enter the client's name, and add the people who should answer it. You can limit each person to certain sections.
3. Optionally add people to the **summary list**. They receive one email telling them who was invited, but no personal links.
4. Choose **Create assessment**. Each person gets an email with their own link.

Every question needs an answer before **Submit** works (Unknown and N/A count as answers). **Only one submission is needed**, however many people you invite: as soon as one person submits, the others see that it is done and can no longer change anything. To let people work on it again, use **Reopen for changes** on the person who submitted.

When someone opens their link, they confirm with a 6-digit code emailed to them. They can invite colleagues to help (each gets their own link and code, and everyone works on the same set of answers). Only the person invited can press Submit.

You (and anyone you tick under **Also email when someone submits** on the assessment's Details tab) get an email when each person submits.

## Seeing the results

Open the assessment to see every person's answers side by side. You can add your own findings, then print the report (use your browser's **Save as PDF**) or download the answers as a spreadsheet (CSV) or a data file (JSON).

## Updating a button deployment

The Deploy to Cloudflare button gives you your own copy of the app in your GitHub or GitLab account. It does not update by itself when a new version is published, so you pull the new version into your copy. Your questionnaires, answers and settings live in the database and are kept.

1. Open a terminal in your copy of the repository (clone it first if you have not: `git clone <your copy's address>`).
2. Add the original project as a second source, once. Replace the address with the project's repository:

```bash
git remote add upstream https://github.com/lraikhman/qanda.git
```

3. Fetch and merge the new version (use `main` if that is your branch's name):

```bash
git fetch upstream
git merge upstream/main
```

4. Send it to your copy:

```bash
git push
```

Cloudflare sees the push, applies any new database changes, and publishes the new version, usually within a minute or two. You can watch it under your app's **Deployments** tab in the Cloudflare dashboard.

Check `CHANGELOG.MD` first to see what changed. If you edited files in your copy, git may ask you to sort out a conflict when merging. If you only used the button and never edited anything, the merge is automatic.

## Updating to a newer version

Get the latest files, then run:

```bash
npm install
npm run deploy
```

This updates the database first and then the app. Your questionnaires, answers and settings are kept.

## If something goes wrong

- **Nobody can sign in with Microsoft:** use the break-glass sign-in, then fix the settings.
- **Lost your phone or authenticator:** use a recovery key in place of the code. Then go to **Settings > Security** to register a new authenticator.
- **Lost the break-glass password:** run `npm run setup -- --new-breakglass` to make a new account. The old one stops working.
- **Emails are not arriving:** check **Settings > Email** and use **Send test email**. If SES is still in sandbox mode, it only sends to verified addresses.
- **"Something went wrong" after an update:** run `npm run deploy`. It brings the database up to date.

## Privacy and safety in short

- Questionnaire links are long random secrets. Only a scrambled version is stored, so even the app cannot show a link again. Sending a new email makes a new link and cancels the old one.
- Passwords and keys you enter in Settings are encrypted in the database and are never shown again.
- The findings section is for you only. Clients never receive it.
- Search engines, AI crawlers and known scrapers are told to keep out, and known ones are blocked.

## For developers

How the code is organised, how to run it on your own computer, and how to run the tests are in [docs/DEVELOPING.md](docs/DEVELOPING.md). A history of changes is in [CHANGELOG.MD](CHANGELOG.MD).

## Licence

MIT. See [LICENSE.MD](LICENSE.MD).
