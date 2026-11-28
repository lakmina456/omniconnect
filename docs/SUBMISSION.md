# Submission pack — beginner guide

This guide tells you **exactly what to send**, **how to check everything**, and **how to record the demo**.

---

## Email details

| Field | Value |
|---|---|
| **To** | `info@creativexlab.online` |
| **Subject** | `[Technical Assessment] Full-Stack Engineer – <Your Name>` |
| **Deadline** | 29 November 2026, 23:59 |

### Subject note

- Assessment brief (CXT-HR-TA-2026-01) uses:  
  `[Technical Assessment] Full-Stack Engineer – <Your Name>`
- Job post uses:  
  `[URGENT] Full-Stack Software Engineer – OmniConnect`

Use the **brief’s subject**. You can optionally add `(URGENT)` after it.

Also: the brief says submit within 48–72 hours of receipt. Submit as early as you can.

---

## Step 1 — Pre-submission checklist

**Goal:** Confirm everything is ready before you email.

Check every box:

- [ ] Live URL opens in an **incognito** window
- [ ] A reviewer can sign in with the test credentials you provide
- [ ] 2–3 minute screen recording shows Facebook, Instagram, and WhatsApp flows
- [ ] Repository is public **or** reviewer is invited
- [ ] Repo includes:
  - clean commits
  - `README.md`
  - `.env.example`
  - `supabase/migrations/`
  - `supabase/functions/`
- [ ] **Zero secrets** in the repo
  - `bash scripts/secret-scan.sh` is clean
  - no `service_role`, App Secret, or verify token in git
- [ ] `TECHNICAL_PROPOSAL.md` covers all six sections
- [ ] Live URL and repo link are filled at the top of the proposal
- [ ] CV attached / linked
- [ ] GitHub profile link included

Done when: every box above is checked.

---

## Step 2 — Check git history for secrets

**Goal:** Make sure no secret was ever committed (even in old commits).

A secret deleted in a later commit can still exist in history. Run:

```bash
git log -p --all | grep -n -E "EAA[A-Za-z0-9]{20,}|service_role|sb_secret_|BEGIN PRIVATE KEY" || echo "history clean"
```

Expected result:

```text
history clean
```

Also run:

```bash
bash scripts/secret-scan.sh
```

Done when: both checks are clean.

---

## Step 3 — Create reviewer login details

**Goal:** Give the reviewer an easy way to open and test the app.

Prepare:

1. Live Vercel URL
2. GitHub repository URL
3. A reviewer account:
   - email
   - password
   - already confirmed
   - already a workspace admin

### Paste this into your email and README

```text
Live app:       <VERCEL URL>
Repository:     <GITHUB URL>
Reviewer login: email <reviewer@...>  password <...>
                (pre-created, confirmed, workspace admin)
Flow:           Connected accounts -> Connect Facebook / Instagram / WhatsApp
Note:           The Meta app is in Development mode. Only people with a role on
                the app can authorize it. Add the reviewer's Facebook account as
                a Tester if they want to run Facebook Login themselves.
                The attached recording shows the full flows with test assets.
```

### Meta Development mode reminder

If the reviewer should click Facebook Login themselves:

1. Open Meta app → **App roles → Roles**
2. Add their Facebook account as **Tester**
3. Ask them to accept the invite

Done when: reviewer instructions are ready to paste.

---

## Step 4 — Record the 2–3 minute demo video

**Goal:** Show the product working end-to-end in one short recording.

### Recording tips

- Record at **1080p**
- Hide personal data
- Do a **dry run** first
- Keep Meta dialogs on screen long enough to read
- Use screen + voice narration

### Exact script (follow this timing)

| Time | What to show on screen | What to say (one sentence) |
|---|---|---|
| 0:00–0:15 | Incognito window → live URL → sign-in page | "OmniConnect, a multi-tenant social inbox; sign in with email or Facebook." |
| 0:15–0:30 | Sign in → create workspace | "Each user gets an isolated workspace; roles are enforced in the database." |
| 0:30–1:10 | Connected accounts → Connect Facebook → Meta dialog → choose Page → confirmation dialog → Connected | "OAuth runs on an Edge Function; the token is encrypted server-side and never reaches the browser." |
| 1:10–1:35 | Second account sends Messenger message → appears in inbox → reply → shows in Messenger | "Webhooks are verified with a raw-body HMAC and deduplicated." |
| 1:35–2:00 | Connect Instagram → DM or comment → reply | "Instagram accounts are discovered through the linked Page." |
| 2:00–2:35 | WhatsApp Embedded Signup popup **or** Use Meta sandbox test number → inbound message → reply | "The sandbox number is the pre-Tech-Provider path; Embedded Signup is implemented." |
| 2:35–3:00 | Reply confirm dialog → point to 24h notice → DevTools → Application → storage has no tokens | "24-hour window and idempotent sends are enforced on the server; no provider token exists in the browser." |

### Upload the video

Upload to Drive / Loom / unlisted YouTube (whatever is easy to open), then keep the link ready for the email.

Done when: you have a 2–3 minute video covering Facebook, Instagram, and WhatsApp.

---

## Step 5 — Write and send the email

**Goal:** Submit everything in one clear email.

### Email body template (copy and fill)

```text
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

### Attach / include

- Live app URL
- Repo URL
- Demo recording link
- `TECHNICAL_PROPOSAL.md` (and PDF if requested)
- CV
- GitHub profile link
- Reviewer login details

Done when: email is sent before the deadline.

---

## Step 6 — Interview preparation (45–60 min)

**Goal:** Be ready to explain the architecture with real files open.

Practice these 10 topics:

| # | Topic | Open these files / areas |
|---|---|---|
| 1 | Why no token ever reaches the browser | `supabase/functions/_shared/connect.ts`, `crypto.ts`, `tests/crypto-security.test.ts` |
| 2 | OAuth state + nonce binding (single use) and login-CSRF protection | `startOAuth` / `finishOAuth` |
| 3 | Why composite foreign keys (blocks cross-tenant links) | `20261128000001_core_schema.sql` |
| 4 | RLS design: agent scoping, message inheritance, secret tables with no policies | `tests/database.test.ts` |
| 5 | Webhook security: raw body, `crypto.subtle.verify`, 3 dedupe layers, why 500 on failure | `meta-webhook` function |
| 6 | Send safety: state machine, why 5xx/timeouts are ambiguous, no auto-resend, who resolves `uncertain` | send/reply code paths |
| 7 | Embedded Signup: two async results (message event + code), Graph re-validation of IDs | WhatsApp connect flow |
| 8 | What is **not** done (templates, HUMAN_AGENT, TikTok) and what you would do next | proposal + roadmap |
| 9 | Firebase port plan: Firestore rules, deterministic IDs, Secret Manager, Pub/Sub | proposal Firebase section |
| 10 | Honest limits: live Meta checked manually; local tests cover logic/schema/security | proposal section 7 |

Done when: you can explain each point out loud while opening the matching file.

---

## Final “am I ready?” checklist

Use this one last time before clicking Send:

1. [ ] Incognito live URL works
2. [ ] Reviewer login works
3. [ ] Demo video recorded and link works
4. [ ] Repo link works (public or invited)
5. [ ] Secret scan clean
6. [ ] Proposal filled (live URL + repo link)
7. [ ] Email subject correct
8. [ ] Email body filled with your real links
9. [ ] CV + GitHub included
10. [ ] Sent before deadline

---

## Suggested order (summary)

1. Finish deployment + Meta setup  
2. Create reviewer account  
3. Run secret checks  
4. Record the 2–3 minute video  
5. Fill proposal links  
6. Paste reviewer instructions into README  
7. Send the email using the template  

If something is missing, fix that item first — do not send a partial submission.
