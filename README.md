# OmniConnect

Multi-tenant social inbox and customer engagement platform: one workspace for Facebook Page messages and comments, Instagram DMs and comments, WhatsApp Business messages and YouTube comments.

Built as the technical assessment for Creativex Technology (CXT-HR-TA-2026-01).

| | |
|---|---|
| Frontend | React 19, TypeScript, Vite (hosted on Vercel) |
| Backend | Supabase: Auth, PostgreSQL with Row-Level Security, Realtime, Storage, Edge Functions (Deno) |
| Channels | Facebook Pages + Messenger, Instagram Professional, WhatsApp Cloud API (Embedded Signup + sandbox), YouTube |
| Docs | [`TECHNICAL_PROPOSAL.md`](TECHNICAL_PROPOSAL.md) · [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) · [`docs/META-SETUP-GUIDE.md`](docs/META-SETUP-GUIDE.md) · [`docs/SUBMISSION.md`](docs/SUBMISSION.md) |

**Live app:** `<VERCEL URL>`  **Reviewer login:** see `docs/SUBMISSION.md`

## What it does

* **Sign in** with email/password, **Continue with Facebook** or Google. Signing in never grants access to anyone's Pages.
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

The **demo workspace** on the sign-in page uses clearly labelled synthetic data and never contacts a provider. Real channels need your own Supabase project and Meta app: follow [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) then [`docs/META-SETUP-GUIDE.md`](docs/META-SETUP-GUIDE.md).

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
docs/                        deployment, Meta setup, submission pack
TECHNICAL_PROPOSAL.md        the six required sections + verification status
```

## Environment variables

Frontend (`.env.example`): only public values: Supabase URL and publishable key, Meta App ID, Embedded Signup configuration id, Graph version, contact email.
Edge Functions (`supabase/.env.example`): `APP_ORIGIN`, `TOKEN_ENCRYPTION_KEY`, `META_APP_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_GRAPH_VERSION`, optional `META_LOGIN_CONFIG_ID`, `META_SANDBOX_*`, `GOOGLE_*`. **Never commit `supabase/.env`.**

## Testing

`npm test` runs the database tests against a real PostgreSQL engine (PGlite) as `anon` / `authenticated` roles, plus unit tests for crypto, signatures, parsers, windows and URLs. `npm run check:edge` type-checks every Edge Function with Deno. Live Meta behaviour (dialogs, real webhooks, delivery to real people) is verified manually; see section 7 of the proposal for exactly what is and is not covered.

## Known limits

Approved WhatsApp templates (outside the 24 h window), Facebook `HUMAN_AGENT` tag, TikTok, deep historical backfill (only the latest items are imported) and a distributed YouTube quota scheduler are not implemented.
