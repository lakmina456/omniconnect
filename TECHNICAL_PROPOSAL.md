# OmniConnect: Technical Proposal

**Role:** Full-Stack Software Engineer (3-month contract), Creativex Technology
**Reference:** CXT-HR-TA-2026-01
**Live URL:** `https://omniconnect-lakmina.vercel.app` | **Repository:** [https://github.com/lakmina456/omniconnect](https://github.com/lakmina456/omniconnect)
**Stack of this prototype:** React 19 + TypeScript + Vite, Supabase (Auth, PostgreSQL with RLS, Edge Functions on Deno), Vercel hosting.

This document answers the six topics in Section 5 of the brief. Section 7 states plainly what is verified by automated tests in the repository and what can only be verified against a live Meta app.

---

## 1. System Architecture & Data Flow

### 1.1 Components and trust boundaries

```mermaid
flowchart LR
  subgraph Browser["Browser (untrusted)"]
    SPA["React + TypeScript SPA<br/>(Vercel static hosting)"]
    FBSDK["Facebook JS SDK<br/>(Embedded Signup popup)"]
  end

  subgraph Supabase["Supabase project"]
    AUTH["Supabase Auth<br/>email/password + Facebook"]
    PG[("PostgreSQL<br/>RLS on every table")]
    RT["Realtime<br/>(RLS-filtered change feed)"]
    ST[("Storage<br/>private message-media bucket")]
    subgraph EF["Edge Functions (Deno, service_role)"]
      SOC["social<br/>OAuth start/finish, confirm, send, sync"]
      WH["meta-webhook<br/>GET challenge, POST events"]
      DEL["meta-data-deletion<br/>deauthorize + deletion callbacks"]
    end
  end

  subgraph Meta["Meta platforms"]
    OAUTH["Facebook Login / OAuth dialog"]
    GRAPH["Graph API<br/>Messenger, Instagram, WhatsApp Cloud API"]
  end

  SPA -->|"JWT (publishable key)"| AUTH
  SPA -->|"SELECT only, RLS-filtered"| PG
  SPA -->|"audited writes via app_action() RPC"| PG
  PG --> RT --> SPA
  SPA -->|"signed upload URL"| ST
  SPA -->|"Bearer JWT: connect / reply / sync"| SOC
  SPA --- FBSDK --> OAUTH
  SOC -->|"code exchange, tokens, sends"| GRAPH
  GRAPH -->|"x-hub-signature-256"| WH
  GRAPH -->|"signed_request"| DEL
  SOC & WH & DEL -->|"service_role"| PG
  WH --> ST
```

**Trust rule.** The browser holds only a user JWT and the public (publishable) key. Everything privileged happens in Edge Functions: provider token exchange, token storage and use, webhook verification and message sending. A browser session cannot read `channel_credentials`, `oauth_states`, `pending_connections`, `send_operations`, `webhook_events` or `deletion_requests` at all (no grants, no policies, tested in `tests/database.test.ts`).

### 1.2 Data flows

**Inbound (customer to inbox).**
`Meta -> POST /meta-webhook -> verify HMAC (raw body) -> insert webhook_events (dedupe) -> parse -> find connected_accounts by (platform, external_id) -> ingest_message() RPC -> messages + conversations + notifications -> Realtime -> browser`.
Media is downloaded from Meta CDN hosts only (allow-list, 30 MB cap, no redirects) into the private bucket.

**Outbound (agent reply).**
`Browser confirm dialog -> social/sendReply (JWT, role, 24h window checks) -> send_operations claim (operation_id + one-active-send lock) -> decrypt token -> Graph API POST -> mark sent / failed / uncertain -> record message`.

**Tenancy.** Every business table carries `workspace_id`. Composite foreign keys `(id, workspace_id)` make a cross-tenant reference structurally impossible, and RLS filters every read by `workspace_members`.

### 1.3 Separation of the two kinds of login

| | User application login | Business channel OAuth |
|---|---|---|
| Purpose | Identify a person in OmniConnect | Authorize OmniConnect to act on a Page / IG account / WhatsApp number |
| Mechanism | Supabase Auth (email/password, "Continue with Facebook") | Edge Function code exchange, per workspace, administrator only |
| Result | JWT session | Encrypted token in `channel_credentials` |
| Data model | `auth.users`, `workspace_members` | `connected_accounts`, `channel_credentials` |

Signing in with Facebook gives **no** access to anyone's Pages. Pages only become reachable after a workspace administrator completes the separate connect flow.

---

## 2. Direct Login Sequence Flows

All three flows are implemented in `supabase/functions/_shared/connect.ts`. In every one, the browser never sees a provider token.

### 2.1 Facebook Page OAuth

```mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant SPA as React SPA
  participant EF as Edge Function "social"
  participant DB as PostgreSQL
  participant FB as Meta OAuth + Graph

  Admin->>SPA: click "Connect Facebook"
  SPA->>SPA: nonce = 32 random bytes (kept in sessionStorage)
  SPA->>EF: startOAuth {platform, SHA256(nonce)} + JWT
  EF->>EF: member() = admin of this workspace?
  EF->>DB: insert oauth_states {SHA256(state), user, workspace, nonce_hash, expires +10 min}
  EF-->>SPA: dialog URL (scope list, state, redirect_uri)
  SPA->>FB: redirect to facebook.com/dialog/oauth
  Admin->>FB: log in, choose Pages, grant permissions
  FB-->>SPA: redirect /oauth/callback?code=...&state=...
  SPA->>EF: finishOAuth {state, code, nonce} + JWT
  EF->>DB: DELETE oauth_states WHERE hash = SHA256(state) AND not expired RETURNING (single use)
  EF->>EF: same user? same workspace? SHA256(nonce) = nonce_hash? (browser binding)
  EF->>FB: code -> short-lived user token
  EF->>FB: fb_exchange_token -> LONG-LIVED user token (about 60 days)
  EF->>FB: GET /me/accounts (Page tokens derived from a long-lived token do not expire)
  EF->>DB: insert pending_connections (display names + AES-GCM encrypted Page tokens)
  EF-->>SPA: candidates [{id, name}]
  Admin->>SPA: tick the Pages to connect
  SPA->>EF: confirmConnection {pendingId, selectedIds}
  EF->>FB: POST /{page}/subscribed_apps (messages, messaging_postbacks, feed)
  EF->>DB: upsert connected_accounts + channel_credentials (ciphertext, AAD = account id)
  EF-->>SPA: connected N
  EF->>FB: (on demand) GET conversations + feed for history backfill
```

**Scopes:** `pages_show_list, pages_read_engagement, pages_manage_metadata, pages_manage_posts, pages_manage_engagement, pages_messaging, pages_read_user_content`. `pages_manage_metadata` is what `POST /{page}/subscribed_apps` requires; without it the Page cannot be subscribed to the webhook (Meta returns 403).
*Note:* the brief lists `pages_manage_messages`. That name does not exist in Meta's permissions reference; the Messenger permission is `pages_messaging`, which is what the code requests (an invalid scope would make the whole dialog fail).

**Token refresh lifecycle.** User token: long-lived, about 60 days, only used during connection. Page tokens: non-expiring unless the user changes their Facebook password, removes the app, or loses the Page role. Any Graph error code 190 or HTTP 401 is mapped to `ProviderError(kind='auth')`, sets `connected_accounts.status='error'` with a human message, and the UI shows "Reconnect this account". Webhook deauthorize callbacks disconnect accounts immediately.

**Failure and recovery.**

| Failure | Behaviour |
|---|---|
| User cancels the dialog (`error=access_denied`) | Return page shows "Authorization was cancelled" with a link back |
| State replayed, expired or reused | `DELETE ... RETURNING` finds no row: "Authorization expired or was already used" |
| State started in another browser or session (login-CSRF) | Nonce hash / user / workspace mismatch: rejected after the state is already consumed |
| No Pages authorized | Clear message; nothing stored |
| Selection abandoned | `pending_connections` expire after 10 minutes and hold only ciphertext |
| Double-click on confirm | `DELETE ... RETURNING` makes the pending row single-use |

### 2.2 Instagram Professional discovery

```mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant EF as Edge Function "social"
  participant FB as Graph API
  participant DB as PostgreSQL

  Note over Admin,EF: Same OAuth + state + nonce steps as 2.1, with Instagram scopes
  Note over EF: scopes: pages_show_list, pages_read_engagement, pages_manage_metadata,<br/>instagram_basic, instagram_manage_comments, instagram_manage_messages
  EF->>FB: GET /me/accounts?fields=id,name,access_token,instagram_business_account{id,username}
  EF->>EF: keep only Pages that have instagram_business_account
  alt none found
    EF-->>Admin: "Link your Instagram professional account to a Page and try again"
  else one or more
    EF->>DB: pending_connections (encrypted Page tokens)
    Admin->>EF: confirm selected IG accounts
    EF->>FB: POST /{page}/subscribed_apps
    EF->>DB: connected_accounts (platform=instagram, external_id=IG id, parent=Page id) + encrypted token
  end
  Note over EF,FB: DMs are SENT via POST /{page-id}/messages (Facebook Login),<br/>comment replies via POST /{comment-id}/replies
```

An Instagram account is connected through the Page's token, so a revoked Page role surfaces the same way as in 2.1.

### 2.3 WhatsApp Embedded Signup (v4) with sandbox fallback

```mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant SPA as React SPA + FB JS SDK
  participant WA as Embedded Signup popup
  participant EF as Edge Function "social"
  participant G as Graph API
  participant DB as PostgreSQL

  Admin->>SPA: click "Connect WhatsApp via Meta"
  SPA->>WA: FB.login({config_id, response_type:'code', override_default_response_type:true, extras:{setup:{}}})
  Admin->>WA: sign in, pick/create WABA + phone number, verify
  WA-->>SPA: window message WA_EMBEDDED_SIGNUP {waba_id, phone_number_id} (origin must end with facebook.com)
  WA-->>SPA: FB.login callback {authResponse.code}  (valid 5 minutes)
  SPA->>EF: connectWhatsApp {code, wabaId, phoneNumberId} + JWT
  EF->>EF: validate shape (numeric ids), admin role
  EF->>G: GET /oauth/access_token (code) -> business token
  EF->>G: GET /{waba}/phone_numbers  (token must own the WABA and the number)
  EF->>EF: reject if phone_number_id is not in that list (never trust browser ids)
  EF->>G: POST /{waba}/subscribed_apps
  EF->>G: POST /{phone}/register {pin} (random 6-digit 2SV PIN; already-registered is non-fatal)
  EF->>DB: connected_accounts(whatsapp) + channel_credentials (encrypted token + PIN)
  EF-->>SPA: connected

  rect rgb(245,245,245)
  Note over Admin,EF: Sandbox fallback (before Tech Provider verification)
  Admin->>SPA: click "Use Meta sandbox test number" (admin only)
  SPA->>EF: connectWhatsAppSandbox
  EF->>EF: read META_SANDBOX_* from Edge Function secrets (nothing pasted in browser)
  EF->>G: GET /{phone}?fields=id,display_phone_number (validates)
  EF->>DB: connected_accounts(is_sandbox=true, labelled "Meta sandbox") + encrypted token
  end
```

**Why a sandbox path exists.** Full Embedded Signup for customers requires Meta Business/Tech Provider verification (Section 5). Until then, the Meta-provided test number lets inbound and outbound messaging be demonstrated end to end. It is visibly labelled in the UI ("Sandbox test number") and never mixed up with production accounts.

**Token lifecycle.** Embedded Signup returns a business integration token; whether it expires depends on the Facebook Login for Business configuration chosen (the "60 day expiration token" template vs a system-user token). Production plan: use a configuration with expiring tokens and re-authorization reminders, or a system-user token managed per client; any auth error flags the account for reconnection exactly as in 2.1.

**Failure recovery.** Cancel, error and abandoned-step events from the popup are surfaced with the step name; if the code arrives but the session-info message does not within 20 s the UI says so and stops; an invalid phone/WABA pair is rejected server-side.

---

## 3. PostgreSQL Schema, RLS & Secret Isolation

### 3.1 Table relationships

```mermaid
erDiagram
  workspaces ||--o{ workspace_members : has
  workspaces ||--o{ connected_accounts : owns
  connected_accounts ||--|| channel_credentials : "encrypted token"
  connected_accounts ||--o{ conversations : receives
  conversations ||--o{ messages : contains
  conversations ||--o{ conversation_notes : has
  conversations ||--o{ send_operations : "reply attempts"
  workspaces ||--o{ saved_replies : has
  workspaces ||--o{ notifications : has
  workspaces ||--o{ audit_logs : has
  workspaces ||--o{ oauth_states : "pending OAuth"
  workspaces ||--o{ pending_connections : "unconfirmed assets"
  webhook_events }o--|| connected_accounts : "delivery log (by provider)"

  messages {
    uuid id PK
    uuid account_id FK
    text external_message_id "UNIQUE with account_id"
    text direction
    timestamptz sent_at
  }
  send_operations {
    uuid operation_id PK "idempotency key"
    uuid conversation_id FK
    text status "sending|sent|failed|uncertain"
  }
  webhook_events {
    text provider
    text event_key "SHA-256(raw body), UNIQUE with provider"
    text status
  }
```

Integrity rules worth calling out:

* `UNIQUE (account_id, external_message_id)` on `messages`: a provider retry can never create a duplicate row.
* `UNIQUE (workspace_id, platform, external_id)` on `connected_accounts`.
* Composite FKs `(account_id, workspace_id)` and `(conversation_id, workspace_id)` block cross-tenant links.
* Partial unique index `one_active_send ON send_operations (conversation_id) WHERE status IN ('sending','uncertain')`: the send lock.
* `ingest_message()` takes a per-thread advisory lock and is the only writer of inbound data.

### 3.2 Roles and RLS policy matrix

Browser sessions (`authenticated`) have `SELECT` only, on nine tables. Every write is either an audited `app_action()` call (SECURITY DEFINER, validates role, writes an `audit_logs` row) or an Edge Function using `service_role`.

| Data / action | Admin | Marketing | Support Agent | Analyst |
|---|:---:|:---:|:---:|:---:|
| Read all conversations and messages in workspace | yes | yes | **only conversations assigned to them** | yes (read-only) |
| Read connected accounts (no secrets) | yes | yes | yes | yes |
| Read notifications | yes | yes | no | yes |
| Read audit log | yes | no | no | no |
| Reply to a conversation | yes | yes | assigned only | no |
| Update status / priority, add notes | yes | yes | assigned only | no |
| Assign conversations | yes | yes | no | no |
| Manage saved replies | yes | yes | no | no |
| Connect / disconnect channels | yes | no | no | no |
| Sync history | yes | yes | no | no |
| Manage members, workspace details | yes | no | no | no |
| Release an `uncertain` send lock | yes | no | no | no |
| Read `channel_credentials` and other secret tables | **never** | **never** | **never** | **never** |

Policy logic, abridged:

```sql
create policy conversations_read on public.conversations for select to authenticated using (
  public.member_role(workspace_id) in ('admin','marketing','analyst')
  or (public.member_role(workspace_id) = 'agent' and assigned_to = auth.uid())
);
-- messages / notes inherit conversation visibility; the sub-select is itself filtered by RLS
create policy messages_read on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = messages.conversation_id));
```

Storage follows the same rule: the `message-media` bucket is private, objects live at `<workspace>/<conversation>/<file>`, and the read policy requires the caller to be able to see that conversation.

### 3.3 Secret storage design

1. **Where.** Tokens live only in `channel_credentials.secret_ciphertext`, in a table with RLS enabled, **no policies and no grants** to `anon`/`authenticated`.
2. **How.** AES-256-GCM, random 96-bit IV per write, format `v1.<iv>.<ciphertext+tag>`. The **account id is bound as additional authenticated data**, so a ciphertext copied to another row does not decrypt.
3. **Key.** `TOKEN_ENCRYPTION_KEY` (32 random bytes) exists only as an Edge Function secret: a database dump or SQL-injection read of the table yields nothing usable. `key_version` supports rotation (decrypt with old, re-encrypt with new).
4. **Short-lived staging.** Unconfirmed Page tokens are held in `pending_connections` (also ciphertext, 10 minute expiry).
5. **No browser exposure.** Tokens are never returned by any API; `VITE_`* contains only the Supabase URL/publishable key and public Meta ids. A CI secret scan (`scripts/secret-scan.sh`) fails the build on secret-like names in `VITE_*`, secrets referenced from `src/`, committed key material, unofficial WhatsApp libraries, or tokens written to web storage.
6. **Alternative.** Supabase Vault (`vault.create_secret`) is a drop-in replacement for the cipher layer on plans where it is available; in the Firebase production stack the equivalent is Secret Manager (Section 6).

---

## 4. Webhook Security, Idempotency & Reply Safety

### 4.1 Verification and processing

```mermaid
sequenceDiagram
  autonumber
  participant M as Meta
  participant W as meta-webhook
  participant DB as PostgreSQL

  M->>W: GET ?hub.mode=subscribe&hub.verify_token&hub.challenge
  W->>W: constant-time compare of verify token
  W-->>M: echo challenge (403 otherwise)

  M->>W: POST raw JSON + X-Hub-Signature-256
  W->>W: body = await req.text()   (RAW, never re-serialized)
  W->>W: HMAC-SHA256(app secret, raw) via crypto.subtle.verify (constant time)
  alt invalid / missing / malformed signature
    W-->>M: 401 (nothing parsed, nothing stored)
  else valid
    W->>DB: insert webhook_events (provider, SHA-256(raw))
    alt unique violation and already processed
      W-->>M: 200 (replay ignored)
    else new or previously failed
      W->>W: parseWebhook() -> normalised events
      loop each event x each workspace that connected the account
        W->>DB: ingest_message() (UNIQUE account_id + external_message_id)
      end
      W->>DB: mark webhook_events processed
      W-->>M: 200 EVENT_RECEIVED
    end
  end
  Note over W,M: any processing error => 500 => Meta retries => idempotent ingestion makes the retry safe
```

### 4.2 Duplicate-event prevention (three independent layers)

1. **Delivery level:** `webhook_events UNIQUE (provider, SHA-256(raw body))`: an identical retried delivery is dropped.
2. **Message level:** `messages UNIQUE (account_id, external_message_id)`: even a re-batched or overlapping delivery cannot create a second row; `ingest_message()` returns `changed=false` and touches no counters.
3. **Behaviour level:** unread counters, notifications and `answered` state only change when a row was newly inserted; assignment, priority and status are never overwritten by ingestion. Backfilled history never raises unread counts.

Media: an already-complete duplicate (all attachments saved or deliberately blocked) skips the download; an incomplete one is retried. Hosts are allow-listed (`fbcdn.net`, `fbsbx.com`, `cdninstagram.com`, `whatsapp.net`, `facebook.com`), HTTPS only, redirects refused, 30 MB streaming cap.

### 4.3 Outbound safety: 24-hour window, idempotency, ambiguity

```mermaid
stateDiagram-v2
  [*] --> Checked: user confirms in dialog (new operation_id)
  Checked --> Rejected: no permission / account not connected / 24h window closed / uncertain lock
  Checked --> Replayed: operation_id already SENT -> return stored result, no send
  Checked --> Sending: INSERT send_operations (unique index = lock)
  Sending --> Sent: provider returns message id
  Sending --> Failed: provider rejected (4xx) - definitely not delivered
  Sending --> Uncertain: timeout or 5xx after dispatch
  Uncertain --> Sent: admin: "it was delivered"
  Uncertain --> Failed: admin: "it was not delivered"
  Sent --> [*]
  Failed --> [*]
```

* **24-hour window** is enforced **on the server** (`replyWindow(last_inbound_at)`), not only in the UI; the boundary is unit-tested to the millisecond.
* **Explicit confirmation:** the composer opens a confirm dialog showing the exact text, recipient and channel before any send.
* `operation_id` is generated when the dialog opens and reused only when no HTTP response arrived (browser timeout/offline). The server then either returns the stored result (`replayed`), or reports that the attempt is unresolved. A new id is generated after any definite server answer.
* **5xx / timeout handling:** these are *ambiguous* because Meta may have delivered the message. The operation becomes `uncertain`, the conversation is locked (`uncertain_reply`), the UI explains why, and **nothing is resent automatically**. Only an administrator can resolve it after checking the source platform, through an audited action (`releaseSendLock`).
* **Recording order:** once Meta confirms a message id, the operation is marked `sent` *first*; bookkeeping failures afterwards cannot cause a resend.
* **One active send per conversation** is guaranteed by the partial unique index, so two agents cannot double-send.

---

## 5. Meta App Review & Production Readiness Plan

### 5.1 Permissions and justification

| Permission | Channel | Why it is needed (App Review text) |
|---|---|---|
| `pages_show_list` | Facebook, Instagram | List the Pages the admin manages so they can choose which to connect |
| `pages_manage_metadata` | Facebook, Instagram | Subscribe the connected Page (and its linked Instagram account) to the app webhook via `POST /{page-id}/subscribed_apps` |
| `pages_read_engagement`, `pages_read_user_content` | Facebook | Read Page post comments and the people who wrote them to show them in the inbox |
| `pages_manage_engagement` | Facebook | Reply to comments from the inbox |
| `pages_manage_posts` | Facebook | Required by Meta for comment reads/moderation on Page content in this use case (request only if Review confirms it is needed) |
| `pages_messaging` | Facebook, Instagram | Receive and answer Messenger / Instagram DMs (the brief's `pages_manage_messages` is called `pages_messaging` in Meta's reference) |
| `instagram_basic` | Instagram | Read the professional account profile (username, id) |
| `instagram_manage_comments` | Instagram | Read and reply to comments |
| `instagram_manage_messages` | Instagram | Read and answer Instagram DMs |
| `whatsapp_business_management` | WhatsApp | Read WABA / phone-number details, subscribe webhooks |
| `whatsapp_business_messaging` | WhatsApp | Send and receive WhatsApp messages |

Request only what the screencasts demonstrate; Meta rejects unused permissions. Advanced Access is needed to serve accounts that are not app admins/testers.

### 5.2 Step-by-step to production

1. **Development mode (day 0):** create the Meta app (Business type), add Facebook Login, Instagram and WhatsApp products. Add admins/testers; use a test Page, an Instagram professional account linked to it, and the WhatsApp sandbox number. Everything in this prototype runs here.
2. **Basic settings:** app icon, category, **Privacy Policy URL** (`/privacy`), **Terms URL** (`/terms`), **Data Deletion Request URL** (callback below), Deauthorize callback, valid OAuth redirect URI (`<APP_ORIGIN>/oauth/callback`), allowed domains for the JS SDK.
3. **Business Verification** (Meta Business Suite -> Security Center): legal business name, address, registration documents, domain verification of the app domain, phone/email verification. Typically days to a few weeks; start it first because everything else waits on it.
4. **Access Verification / Tech Provider enrollment** (needed because Creativex connects *other businesses'* WhatsApp numbers): complete the Tech Provider onboarding, accept the WhatsApp Business Terms, and have the app owned by the verified Business portfolio.
5. **Embedded Signup:** create a *WhatsApp Embedded Signup* Facebook Login for Business configuration, set `VITE_META_WHATSAPP_CONFIG_ID`, add the production domain to Allowed Domains and OAuth redirect URIs, subscribe to the `account_update` webhook, and keep the onboarding calls of Section 2.3 (token exchange, `subscribed_apps`, `register`). Test with app roles, then with a real customer WABA.
6. **App Review submission:** for each permission supply a use-case description, step-by-step reviewer instructions, test credentials, and a **screencast** of the full flow: login, selecting Page/IG/WABA, reading a message, replying, and the permission being used. Provide a test user and test Page so the reviewer can reproduce.
7. **Go live:** switch the app to Live mode only after approvals; re-run the end-to-end checklist against real assets; enable monitoring on webhook failures and token errors.

### 5.3 Data Deletion & Privacy requirements (implemented)

* **Data Deletion Request Callback:** `POST <supabase>/functions/v1/meta-data-deletion?type=delete`. It verifies `signed_request` (HMAC-SHA256 with the app secret), erases every connected account authorized by that Meta user (cascading to credentials, conversations, messages, notes, notifications), records a `deletion_requests` row, and returns exactly the JSON Meta requires: `{ "url": "<APP_ORIGIN>/data-deletion?code=…", "confirmation_code": "…" }`. The status page reads `GET …?code=`.
* **Deauthorize Callback:** `?type=deauthorize` removes stored tokens and marks the accounts disconnected immediately.
* **Privacy Policy** (`/privacy`) states what is collected, why, how long, where it is processed, how to delete it, and names the sub-processors (Meta, Google, Supabase, Vercel). **Terms** (`/terms`) cover acceptable use and Meta's messaging policies, including the 24-hour window.
* **Production hygiene:** rotate the app secret and `TOKEN_ENCRYPTION_KEY` before go-live, restrict the Supabase service-role key to functions, and verify HTTPS-only redirect URIs ("Enforce HTTPS", "Strict Mode").

---

## 6. 3-Month Production Integration Proposal (Firebase Stack)

Creativex's OmniConnect production stack: **React 19, TypeScript, Firebase Auth, Cloud Firestore, Cloud Functions v2 (Node.js 22), Google Cloud Secret Manager.** The Supabase prototype is a *reference implementation of the security model*, not code to be deployed beside it. The port keeps the contracts (flows, state machines, tests) and swaps the substrate.

### 6.1 Mapping

| Prototype (Supabase) | Production (Firebase / GCP) | Notes |
|---|---|---|
| Supabase Auth | Firebase Auth (email/password, Facebook) | Same UI; `signInWithPopup` / redirect |
| `workspace_members` + RLS | `workspaces/{wid}/members/{uid}` + **Firestore Security Rules** (`isMember`, `hasRole`) | Role in member doc; optional custom claim as a cache, never as the only source |
| Row-level `SELECT` policies | Rules with `get()` membership checks; agent rule `resource.data.assignedTo == request.auth.uid` | Rules unit-tested with `@firebase/rules-unit-testing` |
| `app_action()` RPC | Callable Cloud Functions v2 (`https.onCall`) with role checks + `auditLogs` | Browser writes only through callables; rules deny direct writes |
| `channel_credentials` ciphertext | **Secret Manager**: one secret per account (`omni-{wid}-{accountId}`), versions for rotation; function service account has `secretAccessor` | Firestore never holds a token; collection `channelCredentials` is `allow read, write: if false` metadata only |
| `oauth_states` | `oauthStates/{sha256(state)}` + Firestore TTL policy; consumed in a transaction | Same nonce binding |
| `messages UNIQUE(account, external id)` | Message document id = `sha256(accountId + externalMessageId)` written with `create()` | `ALREADY_EXISTS` = duplicate; idempotent by construction |
| `webhook_events` | `webhookEvents/{sha256(raw)}` with `create()` | Dedupe + audit trail, TTL 30 days |
| `send_operations` + unique index | `sendOperations/{opId}` and a `conversations/{cid}.activeSend` guard updated in a **transaction** | Same state machine `sending / sent / failed / uncertain` |
| Edge Functions (Deno) | Cloud Functions v2 (Node 22): `onRequest` for webhook (raw body via `req.rawBody`), `onCall` for the rest | `defineSecret()` binds `META_APP_SECRET`, `META_VERIFY_TOKEN` |
| Realtime | Firestore `onSnapshot` under the same rules | |
| `message-media` bucket | Cloud Storage with rules keyed to membership | Signed upload URLs |

### 6.2 Twelve-week plan

| Weeks | Deliverable | Exit criteria |
|---|---|---|
| 1 | Audit of the current OmniConnect repo, environment, Firebase project(s) (dev/stage/prod), threat model; port the prototype's tests into **contract tests** (webhook fixtures, state machines) | Written risk list; Emulator Suite runs in CI |
| 2-3 | Auth + tenancy: members model, Security Rules, rules unit tests, audited callables | Cross-tenant and role tests green |
| 3-4 | Meta app setup in a verified Business; **start App Review and Business Verification early** (they run in parallel with development) | Submissions filed |
| 4-5 | Facebook + Instagram connect flows: OAuth state + nonce, long-lived exchange, confirm-pages step, Secret Manager storage | End-to-end on test assets |
| 5-6 | WhatsApp Embedded Signup + sandbox; webhook function: raw-body HMAC, `webhookEvents`, Pub/Sub/Cloud Tasks processing with retries and a dead-letter topic | Replay and duplicate tests green |
| 6-7 | Send path: idempotency, one-active-send guard, 24 h window, `uncertain` + admin reconciliation; history backfill; YouTube comments | Chaos tests (timeouts, 5xx) never double-send |
| 8 | Hardening: App Check, rate limiting, quota guards, input validation, structured logging, alerts on webhook failure rate, token-error rate, unknown-outcome sends | Dashboards + alert policies live |
| 9 | CI/CD: GitHub Actions (lint, `tsc`, Vitest, emulator suite, rules tests, secret scan), preview channels, deploy via Workload Identity Federation (no long-lived keys), staged rollout | PR gate enforced |
| 10 | Security review and load test; data-retention + deletion callback verified end to end; accessibility/UX pass on connect flows | Findings triaged to zero high |
| 11 | App Review responses/screencasts; migration/cutover rehearsal against staging; runbook | Dry run signed off |
| 12 | Production cutover, monitoring, handover documentation, knowledge transfer | Live; docs and runbooks delivered |

### 6.3 Risks and mitigations

| Risk | Mitigation |
|---|---|
| Meta review or Business Verification is slower than 12 weeks allow | Start in week 3; keep sandbox/test-asset demo paths; design the release so channels can be enabled one at a time |
| Webhook bursts or slow media downloads exceed response budget | Acknowledge fast, process through Pub/Sub/Cloud Tasks, idempotent consumers, dead-letter queue |
| Token invalidation in the field | Auth errors flip the account to `error`, in-app reconnect banner, alert on spikes |
| Firestore lacks unique constraints | Deterministic document ids + `create()` + transactions (designed in 6.1) |
| Cost growth in Firestore reads | Pagination, denormalised conversation summary, listener scoping |
| Scope creep | Weekly demo, contract tests as the definition of done, explicit backlog for TikTok/templates |

### 6.4 Testing and CI/CD

* **Unit:** Vitest for pure modules (signature, crypto, parsers, window logic), already structured this way in the prototype.
* **Integration:** Firebase Emulator Suite (Auth, Firestore, Functions, Storage) driving webhook fixtures and rules tests.
* **Pipeline:** GitHub Actions: install, secret scan, lint, typecheck, unit, emulator suite, build, preview deploy on PR, protected-branch production deploy with approval.

---

## 7. Verification Status (what is proven, and what is not)

**Verified automatically in this repository** (`npm run check`: type-check + production build + 80+ tests + Deno type-check of every Edge Function):

* PostgreSQL schema, RLS and the `app_action` / `ingest_message` functions are executed in PGlite (a real PostgreSQL engine) as the `anon` and `authenticated` roles: cross-tenant isolation, agent scoping, analyst read-only, secret tables unreadable (even by an admin), direct writes denied, duplicate ingestion is a no-op, `UNIQUE (account_id, external_message_id)`, one active send, idempotency key, admin-only audited lock release. A deliberate weakening of the policies was confirmed to fail these tests.
* AES-GCM round-trip, AAD binding, tamper detection; raw-body HMAC signature (modified body, wrong secret, malformed header); constant-time comparison; `signed_request` parsing; 24-hour window boundary; media host allow-list; webhook payload parsing for Messenger, Instagram, Facebook comments, WhatsApp text/media/status; history mapping; OAuth dialog URL and scope validity; Embedded Signup result validation and message-origin check.

**Requires a live Meta app and cannot be proven by local tests** (verified manually and recorded in the screen recording):

* The Meta consent dialogs and Embedded Signup popup behaviour, Meta's actual delivery of webhooks, Graph response shapes on real assets, and delivery of replies to real recipients.
* App Review approval and Business Verification outcomes.

**Checked on the deployed app with the Meta app in its current (standard access) state:** "Continue with Facebook" sign-in; Connect Facebook through consent, Page selection, confirmation, `subscribed_apps` and an encrypted stored account; the Instagram flow's "no linked professional account" path; the Embedded Signup popup opening with the configured `config_id`. Two problems found this way were fixed: the Business-type app rejected a sign-in request that asked only for `email`/`public_profile` (sign-in now also asks for `pages_show_list`), and the Page webhook subscription needed `pages_manage_metadata`.

Where a behaviour depends on Meta's current documentation (Graph version, Embedded Signup v4, Instagram send endpoint, data-deletion contract) it was checked against Meta's published documentation while building; the Graph version is a setting (`META_GRAPH_VERSION`).

**Known limitations (deliberately out of scope):** approved WhatsApp message templates for messages outside the 24-hour window; Facebook `HUMAN_AGENT` extended window; TikTok; historical backfill beyond the most recent items; distributed YouTube quota scheduling.
