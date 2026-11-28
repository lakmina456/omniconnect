// Channel connection flows. Every provider token is exchanged and stored here,
// server-side. The browser only ever sees names and ids, never tokens.
//
//   Facebook / Instagram:  startOAuth -> (Meta dialog) -> finishOAuth -> confirmConnection
//   WhatsApp:              Embedded Signup popup (browser) -> connectWhatsApp
//   WhatsApp sandbox:      connectWhatsAppSandbox (Meta test number, secrets in Edge Function env)
//   YouTube:               startOAuth (PKCE) -> finishOAuth

import { db, env, optionalEnv, checked, graphVersion, oauthRedirectUri, type Member } from './db.ts';
import { encryptSecret, decryptSecret } from './crypto.ts';
import { graphUrl, oauthDialogUrl, validateEmbeddedSignupResult, PAGE_SUBSCRIBED_FIELDS } from './meta.ts';
import { provider, ProviderError } from './provider.ts';
import { randomToken, sha256Hex, safeEqual } from './security.ts';
import { saveAccount } from './accounts.ts';
import { exchangeGoogleCode, listOwnYouTubeChannels, googleAuthUrl } from './youtube.ts';

const STATE_TTL_MS = 10 * 60 * 1000;

type OAuthPlatform = 'facebook' | 'instagram' | 'youtube';

// ------------------------------------------------------------ OAuth start ---
export async function startOAuth(m: Member, workspaceId: string, platform: OAuthPlatform, nonceHash: string) {
  if (!['facebook', 'instagram', 'youtube'].includes(platform)) throw new Error('Unsupported platform');
  if (!/^[0-9a-f]{64}$/.test(nonceHash)) throw new Error('Invalid browser binding');

  // Opportunistic cleanup of expired states keeps the table small.
  await db.from('oauth_states').delete().lt('expires_at', new Date().toISOString());

  const state = randomToken(32);
  const codeVerifier = platform === 'youtube' ? randomToken(48) : null;
  checked(await db.from('oauth_states').insert({
    state_hash: await sha256Hex(state),     // only the hash is stored
    workspace_id: workspaceId,
    user_id: m.user_id,
    platform,
    nonce_hash: nonceHash,                  // binds the flow to the browser tab that started it
    code_verifier: codeVerifier,
    expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  }));

  const url = platform === 'youtube'
    ? await googleAuthUrl({ redirectUri: oauthRedirectUri(), state, codeVerifier: codeVerifier! })
    : oauthDialogUrl({
        platform, appId: env('META_APP_ID'), version: graphVersion(), redirectUri: oauthRedirectUri(), state,
        configId: optionalEnv('META_LOGIN_CONFIG_ID'),
      });
  return { url };
}

// ----------------------------------------------------------- OAuth finish ---
interface MetaTokenResponse { access_token?: string; expires_in?: number; error?: unknown }

async function metaTokenRequest(params: Record<string, string>): Promise<MetaTokenResponse> {
  const response = await fetch(graphUrl(graphVersion(), 'oauth/access_token', {
    client_id: env('META_APP_ID'), client_secret: env('META_APP_SECRET'), ...params,
  }), { signal: AbortSignal.timeout(15000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw new Error('Meta authorization failed. Start the connection again.');
  return body;
}

export async function finishOAuth(m: Member, input: { workspaceId: string; state: string; code: string; nonce: string }) {
  if (!input.state || !input.code || !input.nonce) throw new Error('Authorization was cancelled or incomplete.');

  // Atomic single-use consumption: DELETE ... RETURNING. A replayed or expired state finds no row.
  const { data: pending } = await db.from('oauth_states').delete()
    .eq('state_hash', await sha256Hex(input.state)).gt('expires_at', new Date().toISOString()).select().maybeSingle();
  if (!pending) throw new Error('Authorization expired or was already used. Start again.');

  // The same signed-in user, in the same workspace, in the same browser tab must complete the flow.
  const sameBrowser = await safeEqual(await sha256Hex(input.nonce), pending.nonce_hash);
  if (pending.user_id !== m.user_id || pending.workspace_id !== input.workspaceId || !sameBrowser) {
    throw new Error('This authorization was started by a different session. Start again.');
  }

  if (pending.platform === 'youtube') {
    const token = await exchangeGoogleCode(input.code, pending.code_verifier, oauthRedirectUri());
    const channels = await listOwnYouTubeChannels(token.access_token);
    if (!channels.length) throw new Error('This Google account has no authorized YouTube channel');
    for (const channel of channels) {
      await saveAccount({
        workspaceId: input.workspaceId, platform: 'youtube', externalId: channel.id, name: channel.title, connectedBy: m.user_id,
        secret: { access_token: token.access_token, refresh_token: token.refresh_token, expires_at: Date.now() + token.expires_in * 1000 },
      });
    }
    return { connected: channels.length };
  }

  // Facebook / Instagram: code -> short-lived user token -> LONG-LIVED user token.
  // Page tokens derived from a long-lived user token do not expire.
  const short = await metaTokenRequest({ redirect_uri: oauthRedirectUri(), code: input.code });
  const long = await metaTokenRequest({ grant_type: 'fb_exchange_token', fb_exchange_token: short.access_token! });
  const userToken = long.access_token!;

  const me = await provider(graphUrl(graphVersion(), 'me', { fields: 'id,name' }), userToken);
  const pages = await provider(
    graphUrl(graphVersion(), 'me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '100' }),
    userToken,
  );

  const wantsInstagram = pending.platform === 'instagram';
  const eligible = (pages.data ?? []).filter((p: any) => !wantsInstagram || p.instagram_business_account);
  if (!eligible.length) {
    throw new Error(wantsInstagram
      ? 'No Facebook Page with a linked Instagram professional account was authorized. Link the account to a Page and try again.'
      : 'No Facebook Pages were authorized. Select at least one Page in the Facebook dialog.');
  }

  // Do NOT connect anything yet: the admin must explicitly confirm which assets to connect.
  const pendingId = crypto.randomUUID();
  const tokens: Record<string, unknown> = {};
  const candidates = eligible.map((p: any) => {
    const ig = p.instagram_business_account;
    const id = wantsInstagram ? String(ig.id) : String(p.id);
    tokens[id] = { accessToken: p.access_token, pageId: String(p.id), name: wantsInstagram ? ig.username : p.name };
    return { id, name: wantsInstagram ? `@${ig.username}` : p.name, detail: wantsInstagram ? `via Page ${p.name}` : (ig ? `Instagram @${ig.username} linked` : undefined) };
  });
  checked(await db.from('pending_connections').insert({
    id: pendingId, workspace_id: input.workspaceId, user_id: m.user_id, platform: pending.platform, meta_user_id: me.id,
    candidates, secret_ciphertext: await encryptSecret({ tokens }, env('TOKEN_ENCRYPTION_KEY'), pendingId),
    expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  }));
  return { pendingId, platform: pending.platform, candidates };
}

// ---------------------------------------------------- confirm selected pages ---
export async function getPendingConnection(m: Member, workspaceId: string, pendingId: string) {
  const { data } = await db.from('pending_connections').select('id, platform, candidates')
    .eq('id', pendingId).eq('workspace_id', workspaceId).eq('user_id', m.user_id).gt('expires_at', new Date().toISOString()).maybeSingle();
  if (!data) throw new Error('This selection expired. Start the connection again.');
  return { pendingId: data.id, platform: data.platform, candidates: data.candidates };
}

export async function confirmConnection(m: Member, input: { workspaceId: string; pendingId: string; selectedIds: string[] }) {
  if (!Array.isArray(input.selectedIds) || !input.selectedIds.length) throw new Error('Select at least one account to connect.');
  // Single use: delete first so a double-submit cannot connect twice.
  const { data: pending } = await db.from('pending_connections').delete()
    .eq('id', input.pendingId).eq('workspace_id', input.workspaceId).eq('user_id', m.user_id)
    .gt('expires_at', new Date().toISOString()).select().maybeSingle();
  if (!pending) throw new Error('This selection expired. Start the connection again.');

  const { tokens } = await decryptSecret<{ tokens: Record<string, { accessToken: string; pageId: string; name: string }> }>(
    pending.secret_ciphertext, env('TOKEN_ENCRYPTION_KEY'), pending.id);

  let connected = 0;
  try {
    for (const id of new Set(input.selectedIds)) {
      const page = tokens[id];
      if (!page) throw new Error('Unknown account selected.');
      // Subscribe the Page so Meta delivers messages/comments to our webhook.
      await provider(graphUrl(graphVersion(), `${page.pageId}/subscribed_apps`), page.accessToken, {
        method: 'POST', body: JSON.stringify({ subscribed_fields: PAGE_SUBSCRIBED_FIELDS }),
      });
      await saveAccount({
        workspaceId: input.workspaceId, platform: pending.platform, externalId: id, name: page.name,
        parentExternalId: pending.platform === 'instagram' ? page.pageId : undefined,
        metaUserId: pending.meta_user_id ?? undefined, connectedBy: m.user_id,
        secret: { access_token: page.accessToken, page_id: page.pageId },
      });
      connected++;
    }
  } catch (error) {
    // Nothing was connected: put the selection back so the admin can retry
    // without repeating the whole Meta authorization.
    if (connected === 0) await db.from('pending_connections').insert(pending);
    throw error;
  }
  return { connected };
}

// ------------------------------------------------- WhatsApp Embedded Signup ---
export async function connectWhatsApp(m: Member, input: { workspaceId: string; code: string; wabaId: string; phoneNumberId: string }) {
  const result = validateEmbeddedSignupResult(input);

  // Step 1: exchange the 5-minute code for the customer's business token.
  const token = (await metaTokenRequest({ code: result.code })).access_token!;

  // Step 2: prove the token really owns this WABA and phone number (never trust browser-supplied ids).
  const phones = await provider(graphUrl(graphVersion(), `${result.wabaId}/phone_numbers`, { fields: 'id,display_phone_number,verified_name' }), token);
  const phone = (phones.data ?? []).find((p: any) => String(p.id) === result.phoneNumberId);
  if (!phone) throw new Error('That phone number does not belong to the authorized WhatsApp Business Account.');

  // Step 3: subscribe our webhook to the WABA.
  await provider(graphUrl(graphVersion(), `${result.wabaId}/subscribed_apps`), token, { method: 'POST', body: '{}' });

  // Step 4: register the number for Cloud API with a random two-step-verification PIN
  // (stored encrypted). An already-registered number is not fatal.
  const pin = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  let registerNote: string | undefined;
  try {
    await provider(graphUrl(graphVersion(), `${result.phoneNumberId}/register`), token, {
      method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
    });
  } catch (e) {
    registerNote = e instanceof ProviderError ? e.message : 'Registration skipped';
  }

  const id = await saveAccount({
    workspaceId: input.workspaceId, platform: 'whatsapp', externalId: result.phoneNumberId, parentExternalId: result.wabaId,
    name: phone.verified_name || phone.display_phone_number, connectedBy: m.user_id,
    secret: { access_token: token, waba_id: result.wabaId, pin },
  });
  return { connected: 1, accountId: id, note: registerNote };
}

// ----------------------------------------------- WhatsApp sandbox fallback ---
// Meta's free test number cannot go through Embedded Signup (that needs Tech
// Provider verification). The test number, WABA id and its token are configured
// as Edge Function secrets, so nothing is ever pasted into the browser.
export async function connectWhatsAppSandbox(m: Member, workspaceId: string) {
  const token = optionalEnv('META_SANDBOX_ACCESS_TOKEN');
  const phoneNumberId = optionalEnv('META_SANDBOX_PHONE_NUMBER_ID');
  const wabaId = optionalEnv('META_SANDBOX_WABA_ID');
  if (!token || !phoneNumberId || !wabaId) {
    throw new Error('The Meta sandbox test number is not configured on the server (META_SANDBOX_* secrets).');
  }
  const phone = await provider(graphUrl(graphVersion(), phoneNumberId, { fields: 'id,display_phone_number,verified_name' }), token);
  await provider(graphUrl(graphVersion(), `${wabaId}/subscribed_apps`), token, { method: 'POST', body: '{}' }).catch(() => undefined);
  const id = await saveAccount({
    workspaceId, platform: 'whatsapp', externalId: String(phone.id), parentExternalId: wabaId, isSandbox: true,
    name: `${phone.display_phone_number || phone.verified_name || 'Test number'} (Meta sandbox)`, connectedBy: m.user_id,
    secret: { access_token: token, waba_id: wabaId },
  });
  return { connected: 1, accountId: id };
}

