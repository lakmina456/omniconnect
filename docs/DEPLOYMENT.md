# Deployment guide (Supabase + Vercel)

Do the steps **in this order**. Several values from one step are needed in the next. Keep a scratch note with: `PROJECT_REF`, `SUPABASE_URL`, `PUBLISHABLE_KEY`, `APP_ORIGIN`, `META_APP_ID`.

> Everything here is your **own** infrastructure. Never reuse another project's Supabase ref, keys or repository.

## 0. Prerequisites

* Node.js 22+, a GitHub account, a Vercel account, a Supabase account, a Facebook account (for the Meta developer app).
* Locally: `npm ci`, then `npm run check` should pass (typecheck, build, tests, Deno typecheck, secret scan).

## 1. GitHub

```bash
git init -b main && git add -A && git commit -m "OmniConnect assessment"
gh repo create omniconnect --private --source=. --push   # or create it in the browser and push
```

Before the first push run `bash scripts/secret-scan.sh` (CI also runs it). Share a **private** repo with `info@creativexlab.online`'s reviewer account if the brief allows, or make it public.

## 2. Supabase project

1. https://supabase.com/dashboard -> **New project**. Choose a strong database password and a nearby region.
2. Note **Project Settings -> API**: the Project URL (`SUPABASE_URL`) and the **publishable (anon) key**. Never use the `service_role` key anywhere except Supabase's own function runtime (it is injected automatically).
3. Link the CLI and apply the schema (creates tables, RLS, functions, the private storage bucket and realtime):

```bash
npx supabase login
npx supabase link --project-ref <PROJECT_REF>
npx supabase db push
```

4. **Authentication -> Providers -> Email**: enabled. For reviewers, either disable "Confirm email" or create a pre-confirmed reviewer user (Authentication -> Users -> Add user).
5. **Authentication -> URL Configuration**: *Site URL* = your Vercel URL (step 4); add `https://<your-vercel-domain>/**` to *Redirect URLs* (and `http://localhost:5173/**` for local dev).
6. **Authentication -> Providers -> Facebook**: enable it and paste the Meta **App ID** and **App Secret** (step 3 of the Meta guide). Copy the callback URL shown there (`https://<PROJECT_REF>.supabase.co/auth/v1/callback`) into the Meta app's *Valid OAuth Redirect URIs* (see `META-SETUP-GUIDE.md`).

## 3. Vercel (frontend)

1. Vercel -> **Add New Project** -> import the GitHub repo. Framework preset: Vite (also set by `vercel.json`).
2. **Environment Variables** (Production and Preview):

| Name | Value |
|---|---|
| `VITE_SUPABASE_URL` | Project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | publishable/anon key |
| `VITE_META_APP_ID` | Meta App ID (public) |
| `VITE_META_WHATSAPP_CONFIG_ID` | Embedded Signup configuration id (after Meta guide step 8) |
| `VITE_META_GRAPH_VERSION` | `v26.0` (or the version you tested with) |
| `VITE_CONTACT_EMAIL` | contact address shown in the privacy policy |

These are **public** values. Do not add any secret here.

3. Deploy. Note the production URL: this is `APP_ORIGIN` (e.g. `https://omniconnect-yourname.vercel.app`). Open it in an incognito window; the sign-in page should load, and `/privacy`, `/terms`, `/data-deletion` should load too.
4. Go back to Supabase **Authentication -> URL Configuration** and set the Site URL to this URL.

## 4. Edge Function secrets and deployment

```bash
cp supabase/.env.example supabase/.env      # supabase/.env is git-ignored
openssl rand -base64 32                     # paste as TOKEN_ENCRYPTION_KEY
```

Fill `supabase/.env`:

* `APP_ORIGIN` = the Vercel URL (no trailing slash, no path)
* `TOKEN_ENCRYPTION_KEY` = the random value above. **Back it up**: losing it makes stored tokens unreadable (users would reconnect).
* `META_APP_ID`, `META_APP_SECRET` (Meta app -> Settings -> Basic)
* `META_VERIFY_TOKEN` = any random string you invent (`openssl rand -hex 24`)
* `META_GRAPH_VERSION` = `v26.0`
* `META_SANDBOX_ACCESS_TOKEN`, `META_SANDBOX_PHONE_NUMBER_ID`, `META_SANDBOX_WABA_ID` from the WhatsApp **API Setup** page
* optional YouTube: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`

Then:

```bash
npx supabase secrets set --env-file supabase/.env
npx supabase functions deploy social meta-webhook meta-data-deletion
```

`verify_jwt = false` is set in `supabase/config.toml` on purpose (see the comments there): `social` validates the user JWT itself, and the two Meta callbacks are authenticated by cryptographic signatures.

Function URLs (needed in Meta):

* Webhook: `https://<PROJECT_REF>.supabase.co/functions/v1/meta-webhook`
* Data deletion: `https://<PROJECT_REF>.supabase.co/functions/v1/meta-data-deletion?type=delete`
* Deauthorize: `https://<PROJECT_REF>.supabase.co/functions/v1/meta-data-deletion?type=deauthorize`

Quick checks:

```bash
# should print the challenge (123) when the verify token matches, 403 otherwise
curl -s "https://<PROJECT_REF>.supabase.co/functions/v1/meta-webhook?hub.mode=subscribe&hub.verify_token=<META_VERIFY_TOKEN>&hub.challenge=123"
# unsigned POST must be rejected with 401
curl -s -o /dev/null -w "%{http_code}\n" -X POST -d '{}' "https://<PROJECT_REF>.supabase.co/functions/v1/meta-webhook"
```

## 5. Meta app configuration

Follow `docs/META-SETUP-GUIDE.md` (you have no Meta developer account yet, so it starts from zero). It needs the three URLs above and your Vercel URL.

## 6. First end-to-end run

1. Open the Vercel URL in an incognito window, register, confirm, **create a workspace** (you become its administrator).
2. **Connected accounts -> Connect Facebook** -> choose a test Page -> confirm it in the selection dialog -> send a message to the Page from another Facebook account -> it appears within seconds -> reply.
3. **Connect Instagram** with an Instagram professional account linked to that Page; send a DM or comment; reply.
4. **Connect WhatsApp via Meta** (Embedded Signup) or **Use Meta sandbox test number**; send a WhatsApp message to the test number from a registered recipient; reply within 24 hours.
5. Record the 2-3 minute video (`docs/SUBMISSION.md`).

## 7. Updating

* Frontend: push to `main`; Vercel redeploys.
* Database: add a new file in `supabase/migrations/` and `npx supabase db push`. Never edit an applied migration.
* Functions: `npx supabase functions deploy <name>` after changes. Re-run `npm run check` first.

## 8. Troubleshooting

| Symptom | Likely cause |
|---|---|
| "Server setup required: X" in a function error | secret `X` not set: `supabase secrets set` then redeploy |
| Meta dialog: "Invalid Scopes" | app lacks that product/use case; remove the scope or add the product (code only requests valid names) |
| Meta dialog: "URL blocked / redirect_uri not whitelisted" | add `<APP_ORIGIN>/oauth/callback` exactly to Valid OAuth Redirect URIs |
| Back on `/oauth/callback` with "not started from this browser tab" | the flow was opened in a different tab/browser; start again from Connected accounts |
| Webhook verify fails in Meta | `META_VERIFY_TOKEN` differs from the value typed in the dashboard, or the function is not deployed |
| Messages never arrive | Page not subscribed (reconnect it), webhook fields not subscribed on the right object, or app in Dev mode and sender is not an app admin/tester |
| Instagram DMs missing | in the Instagram app: Settings -> Messages and story replies -> Connected tools -> **Allow access to messages** |
| Reply rejected: "24-hour customer service window is closed" | expected Meta rule; reply on the source platform or use an approved template (out of scope) |
| Reply shows "delivery is uncertain" | the platform timed out; check the channel, then an administrator picks *delivered / not delivered* |
