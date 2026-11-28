# Meta developer app: setup from zero

Meta renames dashboard sections often. This guide says **what you must end up with**; if a label differs slightly, look for the equivalent. While the app is in **Development mode**, everything below works for people who have a role on the app (admin, developer, tester); no App Review is needed for the assessment.

You need these URLs from `docs/DEPLOYMENT.md`:

* `APP_ORIGIN` = your Vercel URL, e.g. `https://omniconnect-you.vercel.app`
* `SUPABASE_URL` = `https://<PROJECT_REF>.supabase.co`

## 1. Developer account

1. Go to https://developers.facebook.com and log in with your personal Facebook account (create one if needed).
2. Complete **Get Started**: verify your phone number / email, accept the developer terms, pick the "developer" role.

## 2. Create the app

1. **My Apps -> Create App**.
2. App name `OmniConnect (your name)`, a contact email, and (optional) a Business portfolio. Pick the use cases/type that cover **Messenger/Page engagement, Instagram messaging, and WhatsApp** (typically the "Business" app type, or the "Other" use case then the Business type). Create it.
3. Open **App settings -> Basic** and note **App ID** (-> `META_APP_ID`, `VITE_META_APP_ID`) and **App Secret** (-> `META_APP_SECRET`, server side only; use "Show", never put it in Vercel).

## 3. Basic settings (also needed later for App Review)

In **App settings -> Basic** fill:

* **Privacy Policy URL:** `APP_ORIGIN/privacy`
* **Terms of Service URL:** `APP_ORIGIN/terms`
* **User data deletion:** choose *Data deletion request URL* and enter `SUPABASE_URL/functions/v1/meta-data-deletion?type=delete`
* **App Domains:** your Vercel host (no scheme), e.g. `omniconnect-you.vercel.app`
* App icon (1024x1024) and **Category**.

In **Advanced** (or Basic) set the **Deauthorize callback URL** to `SUPABASE_URL/functions/v1/meta-data-deletion?type=deauthorize`.

## 4. Add products

Add: **Facebook Login** (or *Facebook Login for Business*), **Webhooks**, **Instagram** (messaging/graph for professional accounts), **WhatsApp**. Each appears under *Products / Use cases* in the sidebar.

## 5. Facebook Login settings

In *Facebook Login -> Settings* (or *Facebook Login for Business -> Settings -> Client OAuth settings*):

* **Client OAuth Login:** Yes; **Web OAuth Login:** Yes; **Enforce HTTPS:** Yes; **Use Strict Mode for redirect URIs:** Yes; **Login with the JavaScript SDK:** Yes.
* **Valid OAuth Redirect URIs** (one per line, exact):
  * `APP_ORIGIN/oauth/callback`   (channel connect flow)
  * `SUPABASE_URL/auth/v1/callback`   (Supabase "Continue with Facebook")
* **Allowed Domains for the JavaScript SDK:** `APP_ORIGIN`

Then in Supabase: **Authentication -> Providers -> Facebook**: enable, paste App ID + App Secret.

## 6. App roles and test assets

1. **App roles -> Roles:** you are Admin. Add anyone who must test (they accept the invite).
2. Create assets to test with:
   * A **Facebook Page** (https://www.facebook.com/pages/create). You must be its admin with full control.
   * An **Instagram Business or Creator** account (Instagram app -> Settings -> Account type), **linked to that Page** (Page -> Settings -> Linked accounts).
   * In the Instagram app: **Settings -> Messages and story replies -> Message controls -> Connected tools -> Allow access to messages** (required or DMs will not arrive).
   * A second ordinary Facebook/Instagram account to play the "customer".

## 7. Webhooks (do this after the functions are deployed)

*Webhooks* -> choose an object, **Edit subscription**:

| Object | Callback URL | Verify token | Subscribe to fields |
|---|---|---|---|
| **Page** | `SUPABASE_URL/functions/v1/meta-webhook` | your `META_VERIFY_TOKEN` | `messages`, `messaging_postbacks`, `feed` |
| **Instagram** | same URL | same token | `messages`, `comments` |
| **WhatsApp Business Account** | same URL | same token | `messages`, `account_update` |

Meta calls the URL immediately to verify it; it must succeed (the function must be deployed and the token identical). Each Page is additionally subscribed automatically when an administrator connects it in OmniConnect.

## 8. WhatsApp

**Sandbox test number (assessment fallback)**

1. *WhatsApp -> API Setup*: Meta gives you a **test phone number**, a **Phone number ID**, a **WhatsApp Business Account ID**, and a **temporary access token** (valid about 24 hours).
2. Put them in `supabase/.env` as `META_SANDBOX_PHONE_NUMBER_ID`, `META_SANDBOX_WABA_ID`, `META_SANDBOX_ACCESS_TOKEN`, run `supabase secrets set --env-file supabase/.env`.
3. Add your own phone number under **To** (recipients) and verify the code. Only registered recipients can receive messages from the test number.
4. In OmniConnect click **Use Meta sandbox test number**. For longer testing create a permanent **system user** token in Business Settings (*Users -> System users*, assign the WhatsApp account asset, generate a token with `whatsapp_business_management` + `whatsapp_business_messaging`) and use that as `META_SANDBOX_ACCESS_TOKEN`.
5. Send a WhatsApp message *from your phone to the test number* -> it appears in OmniConnect -> reply within 24 hours.

**Embedded Signup (the real customer flow)**

1. *Facebook Login for Business -> Configurations -> Create configuration* and pick the **WhatsApp Embedded Signup** variation (or **Create from template -> "WhatsApp Embedded Signup Configuration With 60 Expiration Token"**). Select the WhatsApp Cloud API product and the permissions `whatsapp_business_management`, `whatsapp_business_messaging`.
2. Copy the **Configuration ID** into Vercel as `VITE_META_WHATSAPP_CONFIG_ID` and redeploy the frontend.
3. Make sure your Vercel domain is in *Allowed Domains* and the redirect URIs (step 5).
4. Click **Connect WhatsApp via Meta** in OmniConnect. As an app admin/developer you can run the flow in Development mode. Serving *other companies'* WABAs in production requires **Business Verification and Tech Provider** status (see `TECHNICAL_PROPOSAL.md` section 5). Note in your demo that the sandbox number is the pre-verification path.

## 9. Test checklist (what the reviewer/video should show)

- [ ] Sign in with email/password, and "Continue with Facebook"
- [ ] Create a workspace
- [ ] Connect Facebook: Meta dialog -> choose Page -> confirm in OmniConnect -> account shows Connected
- [ ] Message the Page -> appears in inbox; reply -> arrives in Messenger
- [ ] Comment on a Page post -> appears under Comments; reply
- [ ] Connect Instagram -> DM / comment -> reply
- [ ] WhatsApp: Embedded Signup (or sandbox) -> inbound message -> reply
- [ ] After 24 h (or on an old conversation) the reply box explains the closed window
- [ ] Disconnect works; reconnect works

## 10. Frequent problems

* **"App not active" / "Feature unavailable":** the logged-in user has no role on the app while it is in Development mode. Add them as Tester/Developer.
* **"Invalid Scopes: pages_manage_messages":** that permission name does not exist; the Messenger permission is `pages_messaging` (the code already uses it).
* **No Pages listed:** during the dialog choose *"Opt in to all current and future Pages"* or select the Page explicitly; you must be a Page admin.
* **Webhook verified but no events:** Page not subscribed (reconnect it in OmniConnect), wrong object (Page vs Instagram), or sender is not a role-holder while the app is in Development mode.
* **Embedded Signup popup closes immediately:** domain not in *Allowed Domains*, or the page is not HTTPS.
