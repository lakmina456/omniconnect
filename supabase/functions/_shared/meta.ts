// Meta (Facebook / Instagram / WhatsApp) constants and URL builders. Pure: reads
// configuration from arguments, so it can be unit-tested.

export const DEFAULT_GRAPH_VERSION = 'v26.0';

/**
 * Permissions requested per channel. Kept explicit (not hidden in a dashboard
 * configuration) so reviewers can see exactly what each button asks for.
 * pages_manage_metadata is required by POST /{page-id}/subscribed_apps, which is
 * how the Page (and its linked Instagram account) is subscribed to our webhook.
 */
export const META_SCOPES = {
  facebook: ['pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'pages_manage_posts', 'pages_manage_engagement', 'pages_messaging', 'pages_read_user_content'],
  instagram: ['pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages'],
  whatsapp: ['whatsapp_business_management', 'whatsapp_business_messaging'],
} as const;

/** Fields subscribed on each Page when it is connected. */
export const PAGE_SUBSCRIBED_FIELDS = 'messages,messaging_postbacks,feed';

/**
 * Graph path used to SEND direct messages for an account.
 *  - WhatsApp:  /{phone-number-id}/messages
 *  - Facebook:  /{page-id}/messages
 *  - Instagram (Facebook Login): messages are sent through the linked PAGE, with the
 *    Instagram-scoped user id as recipient: /{page-id}/messages  (NOT /{ig-id}/messages)
 */
export function messagesPath(account: { platform: string; external_id: string; parent_external_id?: string | null }): string {
  if (account.platform === 'instagram') return `${account.parent_external_id || 'me'}/messages`;
  return `${account.external_id}/messages`;
}

export interface MetaConfig {
  appId: string;
  graphVersion: string;
}

export const graphUrl = (version: string, path: string, query?: Record<string, string>): string => {
  const url = new URL(`https://graph.facebook.com/${version}/${path.replace(/^\//, '')}`);
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
  return url.toString();
};

export function oauthDialogUrl(opts: {
  platform: 'facebook' | 'instagram';
  appId: string;
  version: string;
  redirectUri: string;
  state: string;
  /** Optional Facebook Login for Business configuration id. When set it replaces `scope`. */
  configId?: string;
}): string {
  const url = new URL(`https://www.facebook.com/${opts.version}/dialog/oauth`);
  url.searchParams.set('client_id', opts.appId);
  url.searchParams.set('redirect_uri', opts.redirectUri);
  url.searchParams.set('state', opts.state);
  url.searchParams.set('response_type', 'code');
  if (opts.configId) url.searchParams.set('config_id', opts.configId);
  else url.searchParams.set('scope', META_SCOPES[opts.platform].join(','));
  return url.toString();
}

/** What the browser sends after the WhatsApp Embedded Signup popup completes. */
export interface EmbeddedSignupResult {
  code: string;
  wabaId: string;
  phoneNumberId: string;
}

const numericId = /^\d{5,30}$/;

export function validateEmbeddedSignupResult(input: any): EmbeddedSignupResult {
  const result = { code: String(input?.code ?? ''), wabaId: String(input?.wabaId ?? ''), phoneNumberId: String(input?.phoneNumberId ?? '') };
  if (!result.code || result.code.length > 2048) throw new Error('WhatsApp signup did not return an authorization code. Please try again.');
  if (!numericId.test(result.wabaId) || !numericId.test(result.phoneNumberId)) {
    throw new Error('WhatsApp signup did not return a valid account and phone number. Finish the signup flow and try again.');
  }
  return result;
}
