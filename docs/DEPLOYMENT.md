# Deployment guide (Supabase + Vercel) — beginner version

This guide puts OmniConnect online.

**Do the steps in this exact order.** Later steps need values from earlier ones.

---

## Important rules

1. Use **your own** GitHub repo, Supabase project, and Vercel project. Never copy another project’s keys or URLs.
2. Keep a notepad with these values as you create them:

| Name | What it is | Example |
|---|---|---|
| `PROJECT_REF` | Short Supabase project id | `abcd1234` |
| `SUPABASE_URL` | Full Supabase API URL | `https://abcd1234.supabase.co` |
| `PUBLISHABLE_KEY` | Supabase anon / publishable key | long public key |
| `APP_ORIGIN` | Your live Vercel website | `https://omniconnect-you.vercel.app` |
| `META_APP_ID` | Meta App ID (from Meta guide) | `1234567890` |

3. Secrets stay on the server (Supabase). Public values can go in Vercel.

---

## Step 0 — Prerequisites

**Goal:** Make sure your computer and accounts are ready.

You need:

- Node.js **22+**
- A GitHub account
- A Vercel account
- A Supabase account
- A Facebook account (for the Meta developer app later)

On your computer, in the project folder, run:

```bash
npm ci
npm run check
```

`npm run check` should pass (typecheck, build, tests, Deno typecheck, secret scan).

Done when: accounts exist and `npm run check` passes.

---

## Step 1 — Put the code on GitHub

**Goal:** Create a GitHub repository for the project.

### Option A — using GitHub CLI

```bash
git init -b main
git add -A
git commit -m "OmniConnect assessment"
bash scripts/secret-scan.sh
gh repo create omniconnect --private --source=. --push
```

### Option B — using the browser

1. Create a new private repository on GitHub
2. Push your local code to it

### Before first push

Always run:

```bash
bash scripts/secret-scan.sh
```

This checks that no secrets are about to be uploaded.

### Sharing

- Keep the repo **private**, and invite the reviewer if the brief allows  
  or
- Make it public if required

Done when: your code is on GitHub and the secret scan is clean.

---

## Step 2 — Create the Supabase project (backend + database)

**Goal:** Create the database, auth, and API backend.

### 2.1 Create project

1. Open [https://supabase.com/dashboard](https://supabase.com/dashboard)
2. Click **New project**
3. Choose:
   - A strong database password (save it somewhere safe)
   - A nearby region
4. Wait until the project is ready

### 2.2 Copy API values

Go to **Project Settings → API** and copy:

| Value | Save as |
|---|---|
| Project URL | `SUPABASE_URL` |
| Publishable / anon key | `PUBLISHABLE_KEY` |
| Project reference (in URL) | `PROJECT_REF` |

### Safety rule

- Use the **publishable/anon** key in the frontend
- **Never** put the `service_role` key in Vercel, GitHub, or frontend code  
  Supabase injects it automatically inside Edge Functions

### 2.3 Link CLI and apply database schema

In your project folder:

```bash
npx supabase login
npx supabase link --project-ref <PROJECT_REF>
npx supabase db push
```

This creates tables, RLS policies, functions, private storage, and realtime settings.

### 2.4 Auth settings (Email)

1. Go to **Authentication → Providers → Email**
2. Make sure Email is enabled
3. For reviewers, choose one:
   - Disable **Confirm email**, or
   - Create a pre-confirmed reviewer user under **Authentication → Users → Add user**

### 2.5 Auth URL configuration (temporary first, then finalize later)

Go to **Authentication → URL Configuration**:

1. For now, you can leave Site URL blank/temporary until Vercel is ready
2. Later (after Step 3) set:
   - **Site URL** = your Vercel URL (`APP_ORIGIN`)
   - **Redirect URLs** add:
     - `https://<your-vercel-domain>/**`
     - `http://localhost:5173/**` (for local development)

### 2.6 Facebook provider (do this after Meta app exists)

When you have Meta App ID + App Secret (from `docs/META-SETUP-GUIDE.md`):

1. Go to **Authentication → Providers → Facebook**
2. Enable it
3. Paste App ID + App Secret
4. Copy the callback URL shown there:

```text
https://<PROJECT_REF>.supabase.co/auth/v1/callback
```

5. Add that URL into Meta’s **Valid OAuth Redirect URIs** (Meta guide Step 5)

Done when: Supabase project exists, schema is pushed, and email auth works.

---

## Step 3 — Deploy frontend on Vercel

**Goal:** Put the website online.

### 3.1 Create Vercel project

1. Open Vercel
2. Click **Add New Project**
3. Import your GitHub repository
4. Framework preset: **Vite** (also set by `vercel.json`)

### 3.2 Add environment variables

Add these for **Production** and **Preview**:

| Name | Value | Notes |
|---|---|---|
| `VITE_SUPABASE_URL` | your `SUPABASE_URL` | public |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | your publishable/anon key | public |
| `VITE_META_APP_ID` | Meta App ID | public |
| `VITE_META_WHATSAPP_CONFIG_ID` | from Meta guide Step 8 (Embedded Signup) | can add later |
| `VITE_META_GRAPH_VERSION` | `v26.0` | or the version you tested |
| `VITE_CONTACT_EMAIL` | email shown on privacy page | public |

### Safety rule

These are **public** values only.  
Do **not** add:

- `META_APP_SECRET`
- `service_role`
- `META_VERIFY_TOKEN`
- `TOKEN_ENCRYPTION_KEY`

### 3.3 Deploy and test

1. Deploy the project
2. Copy the production URL → this is `APP_ORIGIN`  
   Example: `https://omniconnect-yourname.vercel.app`
3. Open it in an **incognito** window
4. Check that these pages load:
   - Sign-in page
   - `/privacy`
   - `/terms`
   - `/data-deletion`

### 3.4 Finish Supabase URL config

Go back to Supabase → **Authentication → URL Configuration**:

- Set **Site URL** = `APP_ORIGIN`
- Confirm Redirect URLs include `https://<your-vercel-domain>/**`

Done when: live site opens in incognito and shows the sign-in page.

---

## Step 4 — Edge Function secrets and deploy

**Goal:** Deploy the backend functions OmniConnect needs for OAuth, webhooks, and data deletion.

### 4.1 Create local secrets file

```bash
cp supabase/.env.example supabase/.env
openssl rand -base64 32
```

Paste the random value as `TOKEN_ENCRYPTION_KEY`.

### 4.2 Fill `supabase/.env`

| Variable | What to put |
|---|---|
| `APP_ORIGIN` | Vercel URL, no trailing slash |
| `TOKEN_ENCRYPTION_KEY` | random value from above (**back it up**) |
| `META_APP_ID` | Meta App ID |
| `META_APP_SECRET` | Meta App Secret |
| `META_VERIFY_TOKEN` | invent any random string (`openssl rand -hex 24`) |
| `META_GRAPH_VERSION` | `v26.0` |
| `META_SANDBOX_ACCESS_TOKEN` | from WhatsApp API Setup (Meta guide) |
| `META_SANDBOX_PHONE_NUMBER_ID` | from WhatsApp API Setup |
| `META_SANDBOX_WABA_ID` | from WhatsApp API Setup |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | optional (YouTube) |

### Important about `TOKEN_ENCRYPTION_KEY`

If you lose this key, stored Meta tokens become unreadable and users must reconnect accounts. Keep a backup somewhere safe (not in git).

### 4.3 Upload secrets and deploy functions

```bash
npx supabase secrets set --env-file supabase/.env
npx supabase functions deploy social meta-webhook meta-data-deletion
```

### Why JWT verify is off in config

`verify_jwt = false` in `supabase/config.toml` is intentional:

- `social` checks the user JWT itself
- Meta webhook / data-deletion callbacks use cryptographic signatures instead

### 4.4 Function URLs (needed in Meta)

| Purpose | URL |
|---|---|
| Webhook | `https://<PROJECT_REF>.supabase.co/functions/v1/meta-webhook` |
| Data deletion | `https://<PROJECT_REF>.supabase.co/functions/v1/meta-data-deletion?type=delete` |
| Deauthorize | `https://<PROJECT_REF>.supabase.co/functions/v1/meta-data-deletion?type=deauthorize` |

### 4.5 Quick health checks

```bash
# Should print: 123
curl -s "https://<PROJECT_REF>.supabase.co/functions/v1/meta-webhook?hub.mode=subscribe&hub.verify_token=<META_VERIFY_TOKEN>&hub.challenge=123"

# Should print: 401
curl -s -o /dev/null -w "%{http_code}\n" -X POST -d '{}' "https://<PROJECT_REF>.supabase.co/functions/v1/meta-webhook"
```

Done when: all three functions are deployed and the webhook challenge returns `123`.

---

## Step 5 — Configure the Meta app

**Goal:** Connect Facebook / Instagram / WhatsApp to OmniConnect.

Follow the full beginner guide:

➡️ `docs/META-SETUP-GUIDE.md`

You will need:

- `APP_ORIGIN`
- `SUPABASE_URL`
- webhook + data-deletion URLs from Step 4

Done when: Meta app products, login redirects, and webhooks are configured.

---

## Step 6 — First end-to-end test

**Goal:** Prove the full product works before recording the submission video.

1. Open `APP_ORIGIN` in an **incognito** window
2. Register / sign in
3. Confirm email if required
4. **Create a workspace** (you become administrator)
5. Go to **Connected accounts → Connect Facebook**
   - Choose your test Page
   - Confirm in the selection dialog
   - Status should show Connected
6. From a second Facebook account, message the Page
   - Message appears in OmniConnect
   - Reply from OmniConnect → arrives in Messenger
7. **Connect Instagram** (professional account linked to that Page)
   - Send a DM or comment
   - Reply from OmniConnect
8. WhatsApp:
   - Use **Connect WhatsApp via Meta**, or
   - Use **Use Meta sandbox test number**
   - Send a WhatsApp message from a registered phone
   - Reply within 24 hours
9. Record the 2–3 minute demo video  
   See `docs/SUBMISSION.md`

Done when: Facebook, Instagram, and WhatsApp message flows all work.

---

## Step 7 — How to update later

| What changed | What to do |
|---|---|
| Frontend code | Push to `main` → Vercel redeploys automatically |
| Database schema | Add a **new** file in `supabase/migrations/`, then `npx supabase db push` |
| Edge Functions | `npx supabase functions deploy <name>` after changes |

Rules:

- Never edit an already-applied migration file
- Run `npm run check` before deploying important changes

---

## Step 8 — Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Function error: `Server setup required: X` | Secret `X` missing | Add it in `supabase/.env`, run `supabase secrets set`, redeploy |
| Meta dialog: Invalid Scopes | App missing that product/use case | Add the product in Meta, or remove invalid scope (code already uses valid names) |
| Meta dialog: URL blocked / redirect_uri not whitelisted | Callback URL missing | Add exactly `APP_ORIGIN/oauth/callback` to Valid OAuth Redirect URIs |
| `/oauth/callback` says flow not started from this browser tab | Started in a different tab/browser | Start again from Connected accounts in the same tab |
| Webhook verify fails in Meta | Token mismatch or function not deployed | Match `META_VERIFY_TOKEN`; deploy `meta-webhook` |
| Messages never arrive | Page not subscribed / wrong webhook object / sender has no role | Reconnect Page; check Page vs Instagram fields; add sender as Tester |
| Instagram DMs missing | Instagram message access disabled | Instagram app → Settings → Messages and story replies → Connected tools → Allow access to messages |
| Reply rejected: 24-hour window closed | Expected Meta rule | Reply on the source platform, or use approved templates (out of scope) |
| Reply shows “delivery is uncertain” | Platform timed out | Check channel; an administrator marks delivered / not delivered |

---

## Suggested full order (summary)

1. Prerequisites + `npm run check`
2. Push clean code to GitHub
3. Create Supabase project + `db push`
4. Deploy frontend on Vercel → get `APP_ORIGIN`
5. Set Supabase Site URL / Redirect URLs
6. Fill `supabase/.env` → set secrets → deploy Edge Functions
7. Complete Meta setup (`META-SETUP-GUIDE.md`)
8. End-to-end test all channels
9. Record demo and submit (`SUBMISSION.md`)

If something fails, use Step 8 first, then re-check the matching step above.
