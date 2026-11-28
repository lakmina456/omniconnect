# Meta developer app: setup from zero (beginner guide)

This guide sets up a **Meta (Facebook) Developer App** so OmniConnect can use:

- Facebook Login
- Messenger (Facebook Page messages)
- Instagram DMs and comments
- WhatsApp messages

Meta sometimes renames buttons and menu labels. Follow the **goal of each step**. If a label looks slightly different, look for the closest match.

---

## Important notes before you start

1. Do this **after** you have:
   - A working Vercel frontend URL
   - A working Supabase project
   - Deployed Edge Functions (`meta-webhook`, `meta-data-deletion`)  
   See `docs/DEPLOYMENT.md` for that order.
2. While the Meta app is in **Development mode**, only people with an app role (Admin / Developer / Tester) can use it. That is enough for assessment demos. You do **not** need App Review yet.
3. Keep a notepad with these values as you go:

| Name | What it is | Example |
|---|---|---|
| `APP_ORIGIN` | Your Vercel website URL (no trailing slash) | `https://omniconnect-you.vercel.app` |
| `SUPABASE_URL` | Your Supabase project URL | `https://abcd1234.supabase.co` |
| `META_APP_ID` | Public app ID from Meta | `1234567890` |
| `META_APP_SECRET` | Secret key from Meta (server only) | long secret string |
| `META_VERIFY_TOKEN` | Random string **you invent** for webhooks | any long random text |

---

## Step 1 — Create a Meta developer account

**Goal:** Become allowed to create apps in Meta’s developer dashboard.

1. Open [https://developers.facebook.com](https://developers.facebook.com)
2. Log in with your personal Facebook account (create one if needed)
3. Click **Get Started**
4. Verify your phone number and/or email
5. Accept the developer terms
6. Choose the **developer** role when asked

Done when: you can open the developer dashboard and see **My Apps**.

---

## Step 2 — Create the OmniConnect app

**Goal:** Create one Meta app that OmniConnect will use.

1. Click **My Apps → Create App**
2. Fill in:
   - **App name:** `OmniConnect (your name)`
   - **Contact email:** your email
   - **Business portfolio:** optional
3. Choose a use case / app type that covers:
   - Messenger / Page engagement
   - Instagram messaging
   - WhatsApp  
   Usually choose **Business** (or **Other**, then Business type)
4. Create the app
5. Open **App settings → Basic**
6. Copy and save:
   - **App ID** → use as `META_APP_ID` and `VITE_META_APP_ID`
   - **App Secret** → click **Show**, then save as `META_APP_SECRET`

### Safety rule

- `META_APP_ID` / `VITE_META_APP_ID` = public (frontend OK)
- `META_APP_SECRET` = private (put only in Supabase secrets / `supabase/.env`)  
  **Never** put App Secret in Vercel frontend env vars.

Done when: you have App ID and App Secret written down.

---

## Step 3 — Fill basic app settings

**Goal:** Tell Meta your website links and callback URLs.

Go to **App settings → Basic** and fill:

| Field | Exact value to enter | Notes |
|---|---|---|
| Privacy Policy URL | `APP_ORIGIN/privacy` | Example: `https://omniconnect-you.vercel.app/privacy` |
| Terms of Service URL | `APP_ORIGIN/terms` | Example: `https://omniconnect-you.vercel.app/terms` |
| User data deletion | Choose **Data deletion request URL**, then enter: `SUPABASE_URL/functions/v1/meta-data-deletion?type=delete` | Example: `https://abcd1234.supabase.co/functions/v1/meta-data-deletion?type=delete` |
| App Domains | Your Vercel host only (no `https://`) | Example: `omniconnect-you.vercel.app` |
| App icon | Upload 1024×1024 image | Required later for review / polish |
| Category | Pick any sensible category | e.g. Business / Communication |

Then open **Advanced** (or Basic, depending on UI) and set:

| Field | Exact value |
|---|---|
| Deauthorize callback URL | `SUPABASE_URL/functions/v1/meta-data-deletion?type=deauthorize` |

Save changes.

Done when: privacy, terms, deletion URL, app domain, and deauthorize URL are saved.

---

## Step 4 — Add products (features)

**Goal:** Turn on the Meta products OmniConnect needs.

### Where to click (new Meta UI)

Meta removed the old **“Add Product”** button.

In your left sidebar you will see something like:

- Dashboard
- Required actions
- **Use cases**  ← click this
- Facebook Login for Business (if already added)
- Testing
- Publish
- App settings
- App roles

1. Click **Use cases**
2. Look for **Add use cases** / **Customize** / **Add products** (wording varies)
3. Add each item below (skip any already listed in the sidebar)

### What you must add

| Need | What to pick in Meta |
|---|---|
| 1. Login | **Facebook Login** or **Facebook Login for Business** (you already have this if it shows in the sidebar) |
| 2. Incoming events | **Webhooks** |
| 3. Instagram DMs/comments | **Instagram** (messaging / Graph for professional accounts) |
| 4. WhatsApp | **WhatsApp** / WhatsApp Cloud API |

After adding, each one should appear as its own section in the left sidebar (same place where **Facebook Login for Business** already appears).

### If you only see “Use cases” and not product names

Open **Use cases → Customize** (or the use case you created for this app), then add permissions/products for Messenger/Page messaging, Instagram messaging, and WhatsApp. The important result is: Login, Webhooks, Instagram, and WhatsApp become available for this app.

Done when: Login is present, and Webhooks + Instagram + WhatsApp are added (visible in sidebar or under Use cases).

---

## Step 5 — Configure Facebook Login

**Goal:** Allow safe login and “Connect Facebook / Instagram” redirects back to your app.

### 5.1 Meta dashboard settings

Open **Facebook Login → Settings**  
(or **Facebook Login for Business → Settings → Client OAuth settings**)

Set these toggles:

| Setting | Value |
|---|---|
| Client OAuth Login | Yes |
| Web OAuth Login | Yes |
| Enforce HTTPS | Yes |
| Use Strict Mode for redirect URIs | Yes |
| Login with the JavaScript SDK | Yes |

### 5.2 Valid OAuth Redirect URIs

Add **exactly** these two URLs (one per line):

```text
APP_ORIGIN/oauth/callback
SUPABASE_URL/auth/v1/callback
```

Real example:

```text
https://omniconnect-you.vercel.app/oauth/callback
https://abcd1234.supabase.co/auth/v1/callback
```

What each one is for:

- First URL = OmniConnect “connect channel” flow
- Second URL = Supabase “Continue with Facebook” login

### 5.3 Allowed Domains for the JavaScript SDK

Set to your `APP_ORIGIN`, for example:

```text
https://omniconnect-you.vercel.app
```

Save.

### 5.4 Enable Facebook login in Supabase

1. Open Supabase Dashboard
2. Go to **Authentication → Providers → Facebook**
3. Enable it
4. Paste:
   - App ID = `META_APP_ID`
   - App Secret = `META_APP_SECRET`
5. Save

Done when: Meta redirect URIs are set, and Supabase Facebook provider is enabled.

---

## Step 6 — App roles and test accounts

**Goal:** Create people and accounts you can test with in Development mode.

### 6.1 App roles

1. Go to **App roles → Roles**
2. Confirm **you** are Admin
3. Invite anyone else who must test as **Tester** or **Developer**
4. They must accept the invite

If someone is not added as a role, they will see errors like “App not active” while the app is in Development mode.

### 6.2 Create test assets

Create these:

1. **Facebook Page**
   - Create at [facebook.com/pages/create](https://www.facebook.com/pages/create)
   - You must be Page admin with full control

2. **Instagram Business or Creator account**
   - In Instagram app: **Settings → Account type**
   - Switch to Business or Creator if needed
   - Link it to your Facebook Page:  
     **Page → Settings → Linked accounts**

3. **Allow Instagram message access**
   - In Instagram app:  
     **Settings → Messages and story replies → Message controls → Connected tools → Allow access to messages**
   - Without this, Instagram DMs will not arrive

4. **Second personal Facebook / Instagram account**
   - Use this as the “customer”
   - Send messages/comments from this account to your Page / Instagram

Done when: you have one Page, one linked Instagram pro account, message access enabled, and a second account to act as customer.

---

## Step 7 — Configure Webhooks

**Goal:** Let Meta push new messages/comments into OmniConnect.

> Do this **only after** Edge Functions are deployed  
> (`npx supabase functions deploy social meta-webhook meta-data-deletion`).

### 7.1 Values you need

- Callback URL (same for all):

```text
SUPABASE_URL/functions/v1/meta-webhook
```

Example:

```text
https://abcd1234.supabase.co/functions/v1/meta-webhook
```

- Verify token = your `META_VERIFY_TOKEN`  
  (must match the value already set in Supabase secrets)

### 7.2 Subscribe each object

Open **Webhooks**, choose each object, click **Edit subscription**, and set:

| Object | Callback URL | Verify token | Subscribe to these fields |
|---|---|---|---|
| **Page** | same webhook URL | `META_VERIFY_TOKEN` | `messages`, `messaging_postbacks`, `feed` |
| **Instagram** | same webhook URL | same token | `messages`, `comments` |
| **WhatsApp Business Account** | same webhook URL | same token | `messages`, `account_update` |

Meta will immediately call your URL to verify it. Verification must succeed.

### 7.3 Quick verify check (optional)

Run this in a terminal (replace placeholders):

```bash
curl -s "https://<PROJECT_REF>.supabase.co/functions/v1/meta-webhook?hub.mode=subscribe&hub.verify_token=<META_VERIFY_TOKEN>&hub.challenge=123"
```

Expected result: it prints `123`.

### Extra note

When an admin connects a Facebook Page inside OmniConnect, that Page is also subscribed automatically.

Done when: Page, Instagram, and WhatsApp webhook subscriptions verify successfully.

---

## Step 8 — WhatsApp setup

You can use **either** path for assessment. Sandbox is easiest. Embedded Signup is the real customer flow.

---

### Path A — Sandbox test number (recommended for demo)

**Goal:** Quickly send/receive WhatsApp messages without full business verification.

1. In Meta dashboard open **WhatsApp → API Setup**
2. Copy these values Meta gives you:
   - Test phone number
   - **Phone number ID**
   - **WhatsApp Business Account ID (WABA ID)**
   - **Temporary access token** (usually valid ~24 hours)
3. Put them in `supabase/.env`:

```env
META_SANDBOX_PHONE_NUMBER_ID=...
META_SANDBOX_WABA_ID=...
META_SANDBOX_ACCESS_TOKEN=...
```

4. Upload secrets:

```bash
npx supabase secrets set --env-file supabase/.env
```

5. In WhatsApp API Setup, under **To** (recipients):
   - Add your personal phone number
   - Verify the SMS/code  
   Only registered recipients can receive sandbox messages.
6. In OmniConnect, click **Use Meta sandbox test number**
7. From your phone, send a WhatsApp message **to the Meta test number**
8. Message should appear in OmniConnect
9. Reply from OmniConnect within 24 hours

#### Optional: longer-lasting sandbox token

Temporary tokens expire. For longer testing:

1. Open Business Settings → **Users → System users**
2. Create/select a system user
3. Assign the WhatsApp account asset
4. Generate a token with:
   - `whatsapp_business_management`
   - `whatsapp_business_messaging`
5. Replace `META_SANDBOX_ACCESS_TOKEN` with that token
6. Run `npx supabase secrets set --env-file supabase/.env` again

---

### Path B — Embedded Signup (real Connect WhatsApp button)

**Goal:** Enable the production-style “Connect WhatsApp via Meta” flow.

1. Open **Facebook Login for Business → Configurations → Create configuration**
2. Choose the **WhatsApp Embedded Signup** variation  
   (or template: **WhatsApp Embedded Signup Configuration With 60 Expiration Token**)
3. Select WhatsApp Cloud API product
4. Include permissions:
   - `whatsapp_business_management`
   - `whatsapp_business_messaging`
5. Copy the **Configuration ID**
6. In Vercel, set:

```env
VITE_META_WHATSAPP_CONFIG_ID=your_configuration_id
```

7. Redeploy the frontend
8. Confirm your domain is still in Allowed Domains and redirect URIs (Step 5)
9. In OmniConnect click **Connect WhatsApp via Meta**
10. Complete the popup as app Admin/Developer (works in Development mode)

### Production note

Serving WhatsApp accounts for **other companies** in real production needs Meta **Business Verification** and Tech Provider status. For assessment, sandbox is an accepted pre-verification path. Mention that in your demo if needed. See `TECHNICAL_PROPOSAL.md` section 5.

Done when: either sandbox messaging works, or Embedded Signup connect works (or both).

---

## Step 9 — End-to-end test checklist

Use this for your demo / reviewer video.

- [ ] Sign in with email/password
- [ ] Sign in with **Continue with Facebook**
- [ ] Create a workspace
- [ ] Connect Facebook Page → status shows Connected
- [ ] Message the Page from another Facebook account → appears in OmniConnect inbox
- [ ] Reply from OmniConnect → arrives in Messenger
- [ ] Comment on a Page post → appears under Comments → reply works
- [ ] Connect Instagram → DM and/or comment arrives → reply works
- [ ] WhatsApp (sandbox or Embedded Signup) → inbound message arrives → reply works
- [ ] On an old conversation (>24h), reply box explains the closed window
- [ ] Disconnect account works
- [ ] Reconnect account works

---

## Step 10 — Frequent problems and fixes

| Problem | Likely cause | Fix |
|---|---|---|
| “App not active” / “Feature unavailable” | User has no role on the app (Development mode) | Add them as Tester/Developer/Admin and ask them to accept |
| Invalid scope `pages_manage_messages` | That permission name does not exist | Use `pages_messaging` (already used by the code) |
| No Pages listed in connect dialog | You are not Page admin, or Page not selected | Be Page admin; select Page or choose “Opt in to all current and future Pages” |
| Webhook verification fails | Function not deployed, or verify token mismatch | Deploy `meta-webhook`; make sure dashboard token = `META_VERIFY_TOKEN` |
| Webhook verified but no events arrive | Wrong object, Page not subscribed, or sender has no role | Reconnect Page in OmniConnect; check Page vs Instagram subscription; add sender as Tester |
| Instagram DMs missing | Message access not allowed in Instagram app | Settings → Messages and story replies → Connected tools → Allow access to messages |
| Embedded Signup popup closes immediately | Domain missing / not HTTPS | Add domain to Allowed Domains; use HTTPS Vercel URL |
| Redirect URI blocked | Exact callback URL missing | Add `APP_ORIGIN/oauth/callback` exactly to Valid OAuth Redirect URIs |

---

## Quick “what goes where” cheat sheet

| Value | Where it goes |
|---|---|
| App ID | Vercel `VITE_META_APP_ID` + Supabase secret `META_APP_ID` + Supabase Facebook provider |
| App Secret | Supabase secret `META_APP_SECRET` + Supabase Facebook provider (**not** Vercel) |
| Verify token | Supabase secret `META_VERIFY_TOKEN` + Meta Webhooks form |
| WhatsApp sandbox IDs/token | Supabase secrets `META_SANDBOX_*` |
| WhatsApp Embedded Signup config ID | Vercel `VITE_META_WHATSAPP_CONFIG_ID` |
| Privacy/Terms URLs | Meta App settings → Basic |
| OAuth redirect URIs | Meta Facebook Login settings |
| Webhook callback URL | Meta Webhooks subscriptions |

---

## Suggested order (summary)

1. Create Meta developer account  
2. Create app → copy App ID + App Secret  
3. Fill Basic settings (privacy, terms, domains, deletion URLs)  
4. Add products (Login, Webhooks, Instagram, WhatsApp)  
5. Configure Facebook Login + enable Facebook provider in Supabase  
6. Create Page + Instagram + tester accounts  
7. Deploy functions, then configure Webhooks  
8. Set up WhatsApp sandbox and/or Embedded Signup  
9. Run the full checklist and record your demo  

If you get stuck, fix using Step 10 first, then re-check the matching step above.
