# Submission pack

**To:** info@creativexlab.online
**Subject:** `[Technical Assessment] Full-Stack Engineer – <Your Name>`
(the job post uses `[URGENT] Full-Stack Software Engineer – OmniConnect`; the assessment brief CXT-HR-TA-2026-01 says `[Technical Assessment] …`. Use the brief's subject, and optionally add "(URGENT)" after it.)
**Deadline:** 29 November 2026, 23:59 (brief also says 48–72 h from receipt: submit as early as you can)

## Pre-submission checklist (from the brief)

- [ ] Live URL opens in an **incognito** window and a reviewer can sign in (test credentials below)
- [ ] 2–3 minute screen recording showing Facebook, Instagram and WhatsApp login flows
- [ ] Repository (public or invited) with clean commits, `README.md`, `.env.example`, `supabase/migrations/`, `supabase/functions/`
- [ ] **Zero secrets**: `bash scripts/secret-scan.sh` clean; no `service_role`/App Secret/verify token anywhere in git history
- [ ] `TECHNICAL_PROPOSAL.md` covers all six sections; fill in the live URL and repo link at its top
- [ ] CV + GitHub profile link (the job post asks for these in addition to the brief)

Check git history for secrets before pushing (a secret removed in a later commit is still public):

```bash
git log -p --all | grep -n -E "EAA[A-Za-z0-9]{20,}|service_role|sb_secret_|BEGIN PRIVATE KEY" || echo "history clean"
```

## Reviewer instructions (paste into the email and README)

```
Live app:      <VERCEL URL>
Repository:    <GITHUB URL>
Reviewer login: email <reviewer@...>  password <...>   (pre-created, confirmed, workspace admin)
Flow:          Connected accounts -> Connect Facebook / Instagram / WhatsApp
Note:          The Meta app is in Development mode. Only people with a role on the app can authorize
               it; add the reviewer's Facebook account as a Tester if they want to run Facebook Login
               themselves. The attached recording shows the full flows with test assets.
```

## 2–3 minute recording script (screen + voice)

| Time | Show | Say (one sentence) |
|---|---|---|
| 0:00–0:15 | Incognito window, live URL, sign-in page | "OmniConnect, a multi-tenant social inbox; sign in with email or Facebook." |
| 0:15–0:30 | Sign in, create workspace | "Each user gets an isolated workspace; roles are enforced in the database." |
| 0:30–1:10 | Connected accounts -> Connect Facebook -> Meta dialog -> choose Page -> **confirmation dialog** -> Connected | "OAuth runs on an Edge Function; the token is encrypted server-side and never reaches the browser." |
| 1:10–1:35 | Send a Messenger message from a second account -> appears -> reply -> shows in Messenger | "Webhooks are verified with a raw-body HMAC and deduplicated." |
| 1:35–2:00 | Connect Instagram -> DM or comment -> reply | "Instagram accounts are discovered through the linked Page." |
| 2:00–2:35 | WhatsApp: Embedded Signup popup (or **Use Meta sandbox test number**) -> inbound -> reply | "The sandbox number is the pre-Tech-Provider path; Embedded Signup is implemented." |
| 2:35–3:00 | Reply confirm dialog; point to the 24 h notice; browser dev tools -> Application -> storage empty of tokens | "24-hour window and idempotent sends are enforced on the server; no provider token exists in the browser." |

Tips: record at 1080p; hide personal data; do a dry run first; keep Meta dialogs visible long enough to read.

## Email body template

```
Hello Creativex team,

Please find my submission for the Full-Stack Engineer technical assessment (CXT-HR-TA-2026-01).

• Live application: <URL>   (reviewer login in the README / below)
• Source repository: <URL>
• Technical proposal: TECHNICAL_PROPOSAL.md in the repo (also attached as PDF)
• Demo recording (2–3 min): <link>
• CV and GitHub: attached / <link>

Summary: React 19 + TypeScript + Supabase (Auth, RLS, Edge Functions) with direct Facebook, Instagram and
WhatsApp Embedded Signup connections, raw-body HMAC webhooks, idempotent ingestion, 24-hour-window-safe replies
and a documented 3-month plan to port to the existing Firebase stack.

Verification notes and limits are listed honestly in section 7 of the proposal.

Kind regards,
<Name>  |  <phone>  |  <GitHub>
```

## Interview preparation (45–60 min, code review + architecture)

Be ready to explain, with the file to open:

1. **Why no token ever reaches the browser** – `supabase/functions/_shared/connect.ts`, `crypto.ts`, `tests/crypto-security.test.ts`.
2. **OAuth state + nonce binding and single use** – `startOAuth` / `finishOAuth`; what attack the nonce stops (login-CSRF).
3. **Why composite foreign keys** – cross-tenant impossibility; open `20261128000001_core_schema.sql`.
4. **RLS design**: agent scoping, sub-select inheritance for messages, secret tables with no policies; how `tests/database.test.ts` proves it.
5. **Webhook**: why raw body, why `crypto.subtle.verify`, what the three dedupe layers are, why 500 on failure.
6. **Send safety**: state machine, why 5xx/timeouts are *ambiguous*, why no auto-resend, who resolves `uncertain`.
7. **Embedded Signup**: the two asynchronous results (message event and code), why ids are re-validated against Graph.
8. **What is NOT done** (templates, HUMAN_AGENT, TikTok) and what you would do next.
9. **Firebase port**: Firestore rules, deterministic document ids as unique constraints, Secret Manager, Pub/Sub for webhook processing.
10. **Honest limits**: live Meta behaviour was verified manually; local tests cover logic, schema and security rules.
