# OmniConnect

Multi-tenant social inbox and customer engagement platform: one workspace for Facebook Page messages and comments, Instagram DMs and comments, WhatsApp Business messages and YouTube comments.

Built as the technical assessment for Creativex Technology (CXT-HR-TA-2026-01).

| | |
|---|---|
| Frontend | React 19, TypeScript, Vite (hosted on Vercel) |
| Backend | Supabase: Auth, PostgreSQL with Row-Level Security, Realtime, Storage, Edge Functions (Deno) |
| Channels | Facebook Pages + Messenger, Instagram Professional, WhatsApp Cloud API (Embedded Signup + sandbox), YouTube |
| Docs | [`TECHNICAL_PROPOSAL.md`](TECHNICAL_PROPOSAL.md) (architecture, OAuth/webhook design, security, App Review plan, Firebase port plan) |

**Live app:** https://omniconnect-lakmina.vercel.app  
**Repository:** https://github.com/lakmina456/omniconnect  
**Reviewer login:** a confirmed workspace-administrator account; the credentials are sent with the submission email (never stored in this public repository). You can also create your own account on the sign-in page, or open the labelled demo workspace without signing in.  
**Flow:** Connected accounts → Connect Facebook / Instagram / WhatsApp  
**Note:** the Meta permissions are at standard access (no App Review yet), so only people with a role on the Meta app can authorize Facebook / Instagram / WhatsApp. Add a reviewer's Facebook account as an app Tester if they should run the connect flows themselves. The screen recording (link in the submission email) shows the flows with test assets.

## What it does

* **Sign in** with email/password or **Continue with Facebook**. Signing in only asks for `email`, `public_profile` and the read-only `pages_show_list` (a Business-type Meta app refuses a login without at least one business permission); it never connects a Page.
* **Workspaces** isolate each customer. Roles: Admin, Marketing, Support Agent, Analyst.
* **Direct channel login buttons** (administrators): Connect Facebook, Connect Instagram, Connect WhatsApp via Meta (Embedded Signup) and a labelled Meta sandbox number. Facebook/Instagram show the discovered assets and require an explicit confirmation.
* **Unified inbox** with realtime updates, assignment, notes, saved replies, status and priority.
* **Safe replies:** confirmation dialog, server-enforced 24-hour window, idempotent `operation_id`, one send at a time per conversation, ambiguous (timeout/5xx) sends marked `uncertain` and never resent automatically.
* **Compliance:** privacy policy, terms, data-deletion and deauthorize callbacks for Meta App Review.

## Security highlights

* RLS on every table; the browser can only `SELECT`, and only rows its role may see. Secret tables (`channel_credentials`, `oauth_states`, `pending_connections`, `send_operations`, `webhook_events`, `deletion_requests`) have no grants and no policies.
* Provider tokens are AES-256-GCM encrypted (account id bound as AAD) with a key that exists only in Edge Function secrets. No token is ever returned to or stored in the browser.
* OAuth `state`: 256-bit, hashed at rest, single-use, 10 minutes, bound to user, workspace and browser tab (nonce).
* Webhooks: raw-body `X-Hub-Signature-256` HMAC (constant-time), delivery dedupe by body hash, `UNIQUE (account_id, external_message_id)` on messages.
* Composite foreign keys make cross-tenant references impossible. CI secret scan blocks secrets, `VITE_*` leaks, unofficial WhatsApp libraries and tokens in web storage.

Details and diagrams: [`TECHNICAL_PROPOSAL.md`](TECHNICAL_PROPOSAL.md).

## Quick start (local)

```bash
npm ci
cp .env.example .env.local        # fill VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY (+ Meta public ids)
npm run dev                       # http://127.0.0.1:5173
npm run check                     # typecheck + build + tests + Deno typecheck of the Edge Functions
```

The **demo workspace** on the sign-in page uses clearly labelled synthetic data and never contacts a provider. Real channels need your own Supabase project and Meta app: see **Deploying your own copy** below.

## Deploying your own copy

1. **Supabase:** create a project, apply `supabase/migrations/` (`supabase db push`), deploy the three functions (`supabase functions deploy social meta-webhook meta-data-deletion`, all with `verify_jwt = false` as set in `supabase/config.toml`) and set the Edge Function secrets listed below. Enable the Email and Facebook auth providers; add your site URL to Auth → URL Configuration.
2. **Vercel:** import the repository, set the `VITE_*` variables from `.env.example`, deploy.
3. **Meta app (Business type)** with the Messenger, Instagram, WhatsApp and "Manage everything on your Page" use cases:
   * App domains: your Vercel domain **and** `<project-ref>.supabase.co` (the Supabase auth callback lives there).
   * Valid OAuth redirect URIs: `https://<app>/oauth/callback` and `https://<project-ref>.supabase.co/auth/v1/callback`; Allowed domains for the JS SDK: `https://<app>/`.
   * Permissions added: `email`, `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_metadata`, `pages_manage_posts`, `pages_manage_engagement`, `pages_messaging`, `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages`, `whatsapp_business_management`, `whatsapp_business_messaging`. A scope the app has not added makes the whole Meta dialog fail.
   * Webhooks: callback `https://<project-ref>.supabase.co/functions/v1/meta-webhook` with your `META_VERIFY_TOKEN`; Page fields `messages`, `messaging_postbacks`, `feed`; Instagram `messages`, `comments`; WhatsApp `messages`.
   * Privacy `/privacy`, Terms `/terms`, data deletion `https://<project-ref>.supabase.co/functions/v1/meta-data-deletion`.
   * Facebook Login for Business → Configurations → create from the *WhatsApp Embedded Signup* template; its numeric ID is `VITE_META_WHATSAPP_CONFIG_ID`.
   * Sandbox: `META_SANDBOX_PHONE_NUMBER_ID` / `META_SANDBOX_WABA_ID` from WhatsApp → API Setup, and `META_SANDBOX_ACCESS_TOKEN` from a **System User** token (Business settings → System users) with both WhatsApp permissions. The token on the API Setup page expires after 24 hours.

## Repository layout

```
src/                         React app (state.tsx = RLS-filtered reads, Accounts.tsx = connect flows,
                             metaSdk.ts = Embedded Signup, OAuthReturn.tsx, Legal.tsx)
supabase/migrations/         schema, RLS policies, app_action(), ingest_message(), storage policy
supabase/functions/
  social/                    authenticated API: connect, confirm, sync, send
  meta-webhook/              Meta GET challenge + signed POST events
  meta-data-deletion/        deauthorize + data deletion callbacks
  _shared/                   crypto, security, provider client, connect flows, ingest, send, backfill, parsers
tests/                       database (PGlite) + security + parsing tests
scripts/secret-scan.sh       CI guard against leaked secrets
.github/workflows/ci.yml     install, secret scan, typecheck, build, tests, Deno check
TECHNICAL_PROPOSAL.md        the six required sections + verification status
```

## Environment variables

Frontend (`.env.example`): only public values: Supabase URL and publishable key, Meta App ID, Embedded Signup configuration id, Graph version, contact email.
Edge Functions (`supabase/.env.example`): `APP_ORIGIN`, `TOKEN_ENCRYPTION_KEY`, `META_APP_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_GRAPH_VERSION`, optional `META_LOGIN_CONFIG_ID`, `META_SANDBOX_*`, `GOOGLE_*`. **Never commit `supabase/.env`.**

## Testing

`npm test` runs the database tests against a real PostgreSQL engine (PGlite) as `anon` / `authenticated` roles, plus unit tests for crypto, signatures, parsers, windows and URLs. `npm run check:edge` type-checks every Edge Function with Deno. Live Meta behaviour (dialogs, real webhooks, delivery to real people) is verified manually; see section 7 of the proposal for exactly what is and is not covered.

## Known limits

Approved WhatsApp templates (outside the 24 h window), Facebook `HUMAN_AGENT` tag, TikTok, deep historical backfill (only the latest items are imported) and a distributed YouTube quota scheduler are not implemented.
