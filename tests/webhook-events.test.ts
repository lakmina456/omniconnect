import { describe, it, expect } from 'vitest';
import { parseWebhook } from '../supabase/functions/_shared/webhook-events';
import { mapConversations, mapFacebookFeed, mapInstagramMedia } from '../supabase/functions/_shared/backfill-mapping';
import { attachmentsComplete, isAllowedMediaUrl, requireMediaResponse } from '../supabase/functions/_shared/attachments';
import { oauthDialogUrl, validateEmbeddedSignupResult, META_SCOPES, graphUrl, messagesPath } from '../supabase/functions/_shared/meta';

const NOW = 1_800_000_000_000;

describe('webhook parsing', () => {
  it('Messenger text message becomes an inbound message keyed by the customer PSID', () => {
    const { events } = parseWebhook({ object: 'page', entry: [{ id: 'PAGE', time: NOW, messaging: [{ sender: { id: 'PSID' }, recipient: { id: 'PAGE' }, timestamp: NOW, message: { mid: 'm_1', text: 'hi' } }] }] });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ platform: 'facebook', accountExternalId: 'PAGE', kind: 'message', threadId: 'PSID', messageId: 'm_1', direction: 'inbound', text: 'hi', time: NOW });
  });
  it('echoes (sent from the Page) are outbound and grouped under the customer thread', () => {
    const { events } = parseWebhook({ object: 'page', entry: [{ id: 'PAGE', messaging: [{ sender: { id: 'PAGE' }, recipient: { id: 'PSID' }, timestamp: NOW, message: { mid: 'm_2', text: 'reply', is_echo: true } }] }] });
    expect(events[0]).toMatchObject({ direction: 'outbound', threadId: 'PSID', messageId: 'm_2' });
  });
  it('ignores messaging entries without a message id (e.g. read receipts)', () => {
    expect(parseWebhook({ object: 'page', entry: [{ id: 'P', messaging: [{ sender: { id: 'x' }, read: { watermark: 1 } }] }] }).events).toHaveLength(0);
  });
  it('Instagram DMs use the instagram platform', () => {
    const { events } = parseWebhook({ object: 'instagram', entry: [{ id: 'IG', messaging: [{ sender: { id: 'U' }, recipient: { id: 'IG' }, timestamp: NOW, message: { mid: 'ig_1', text: 'yo' } }] }] });
    expect(events[0]).toMatchObject({ platform: 'instagram', accountExternalId: 'IG', threadId: 'U' });
  });
  it('Facebook feed comment: top-level comment is its own thread, a reply joins its parent', () => {
    const top = parseWebhook({ object: 'page', entry: [{ id: 'PAGE', time: 1_800_000_000, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'P_C1', post_id: 'P', parent_id: 'P', message: 'nice', from: { id: 'U', name: 'Ann' }, created_time: 1_800_000_000 } }] }] }).events[0];
    expect(top).toMatchObject({ kind: 'comment', threadId: 'P_C1', direction: 'inbound', authorName: 'Ann', time: 1_800_000_000_000 });
    const reply = parseWebhook({ object: 'page', entry: [{ id: 'PAGE', changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'P_C2', post_id: 'P', parent_id: 'P_C1', message: 'thanks', from: { id: 'PAGE', name: 'Brand' }, created_time: 1_800_000_100 } }] }] }).events[0];
    expect(reply).toMatchObject({ threadId: 'P_C1', direction: 'outbound' });
  });
  it('ignores removals, posts and unknown feed items', () => {
    const e = (value: any) => parseWebhook({ object: 'page', entry: [{ id: 'PAGE', changes: [{ field: 'feed', value }] }] }).events;
    expect(e({ item: 'comment', verb: 'remove', comment_id: 'x' })).toHaveLength(0);
    expect(e({ item: 'post', verb: 'add', post_id: 'x' })).toHaveLength(0);
    expect(e({ item: 'like', verb: 'add' })).toHaveLength(0);
  });
  it('Instagram comments', () => {
    const { events } = parseWebhook({ object: 'instagram', entry: [{ id: 'IG', time: 1_800_000_000, changes: [{ field: 'comments', value: { id: 'c1', text: 'love it', from: { id: 'U', username: 'ann' }, media: { id: 'm' } } }] }] });
    expect(events[0]).toMatchObject({ platform: 'instagram', kind: 'comment', threadId: 'c1', authorName: 'ann', text: 'love it' });
  });
  it('WhatsApp text, media and delivery statuses', () => {
    const body = { object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: 'PHONE' }, contacts: [{ wa_id: '9471', profile: { name: 'Sam' } }],
      messages: [{ from: '9471', id: 'wamid.1', timestamp: '1800000000', type: 'text', text: { body: 'hello' } }, { from: '9471', id: 'wamid.2', timestamp: '1800000001', type: 'image', image: { id: 'MEDIA', mime_type: 'image/jpeg', caption: 'pic' } }],
      statuses: [{ id: 'wamid.9', status: 'delivered', timestamp: '1800000002' }] } }] }] };
    const { events, statuses } = parseWebhook(body);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ platform: 'whatsapp', accountExternalId: 'PHONE', threadId: '9471', authorName: 'Sam', text: 'hello', time: 1_800_000_000_000 });
    expect(events[1].attachments[0]).toMatchObject({ mediaId: 'MEDIA', type: 'image' });
    expect(events[1].text).toBe('pic');
    expect(statuses).toEqual([{ platform: 'whatsapp', accountExternalId: 'PHONE', messageId: 'wamid.9', status: 'delivered', time: 1_800_000_002_000 }]);
  });
  it('unknown objects and garbage yield nothing and never throw', () => {
    for (const body of [null, {}, { object: 'user' }, { object: 'page' }, { object: 'page', entry: [{}] }, { object: 'page', entry: [{ messaging: [null] }] }]) {
      expect(() => parseWebhook(body as any)).not.toThrow();
    }
    expect(parseWebhook({ object: 'user', entry: [] }).events).toEqual([]);
  });
});

describe('history backfill mapping', () => {
  it('maps Messenger conversations; the customer is the non-account participant', () => {
    const events = mapConversations('facebook', 'PAGE', { data: [{ participants: { data: [{ id: 'PAGE' }, { id: 'U', name: 'Ann' }] }, messages: { data: [
      { id: 'm_a', message: 'hi', from: { id: 'U' }, created_time: '2026-11-01T10:00:00+0000' },
      { id: 'm_b', message: 'hello', from: { id: 'PAGE' }, created_time: '2026-11-01T10:01:00+0000' }] } }] });
    expect(events.map((e) => [e.messageId, e.direction, e.threadId])).toEqual([['m_a', 'inbound', 'U'], ['m_b', 'outbound', 'U']]);
    expect(events[0].authorName).toBe('Ann');
  });
  it('maps feed comments and nested replies into one thread', () => {
    const events = mapFacebookFeed('PAGE', { data: [{ permalink_url: 'https://fb/p', comments: { data: [{ id: 'C1', message: 'a', from: { id: 'U', name: 'A' }, created_time: '2026-11-01T10:00:00+0000', comments: { data: [{ id: 'C2', message: 'b', from: { id: 'PAGE' }, created_time: '2026-11-01T11:00:00+0000' }] } }] } }] });
    expect(events.map((e) => [e.messageId, e.threadId, e.direction])).toEqual([['C1', 'C1', 'inbound'], ['C2', 'C1', 'outbound']]);
  });
  it('maps Instagram media comments with replies', () => {
    const events = mapInstagramMedia('IG', { data: [{ permalink: 'https://ig/p', comments: { data: [{ id: 'c1', text: 'x', username: 'ann', timestamp: '2026-11-01T10:00:00+0000', replies: { data: [{ id: 'c2', text: 'y', username: 'brand', timestamp: '2026-11-01T10:05:00+0000', from: { id: 'IG' } }] } }] } }] });
    expect(events.map((e) => [e.messageId, e.threadId, e.direction])).toEqual([['c1', 'c1', 'inbound'], ['c2', 'c1', 'outbound']]);
  });
  it('tolerates empty responses', () => {
    expect(mapConversations('instagram', 'IG', {})).toEqual([]);
    expect(mapFacebookFeed('P', { data: [{}] })).toEqual([]);
    expect(mapInstagramMedia('I', {})).toEqual([]);
  });
});

describe('media handling', () => {
  it('only Meta CDN https hosts may be fetched (SSRF guard)', () => {
    expect(isAllowedMediaUrl('https://scontent.xx.fbcdn.net/v/x.jpg')).toBe(true);
    expect(isAllowedMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1')).toBe(true);
    expect(isAllowedMediaUrl('http://scontent.xx.fbcdn.net/x.jpg')).toBe(false);
    expect(isAllowedMediaUrl('https://evilfbcdn.net/x.jpg')).toBe(false);
    expect(isAllowedMediaUrl('https://fbcdn.net.evil.com/x.jpg')).toBe(false);
    expect(isAllowedMediaUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedMediaUrl('not a url')).toBe(false);
  });
  it('duplicate deliveries skip completed media but retry incomplete media', () => {
    expect(attachmentsComplete([], 0)).toBe(true);
    expect(attachmentsComplete([{ type: 'image/jpeg', path: 'p' }], 1)).toBe(true);
    expect(attachmentsComplete([{ type: 'video/mp4', blocked: true }], 1)).toBe(true);
    expect(attachmentsComplete([], 1)).toBe(false);
    expect(attachmentsComplete([{ type: 'image/jpeg' }], 1)).toBe(false);
    expect(attachmentsComplete([{ type: 'image/jpeg', path: 'p' }], 2)).toBe(false);
    expect(attachmentsComplete(null, 1)).toBe(false);
  });
  it('transient download failures throw so the webhook returns a retryable 5xx', () => {
    expect(() => requireMediaResponse(new Response('x', { status: 503 }))).toThrow('retry');
    expect(() => requireMediaResponse(new Response(null, { status: 200 }))).toThrow('retry');
    expect(() => requireMediaResponse(new Response('ok', { status: 200 }))).not.toThrow();
  });
});

describe('Meta OAuth URLs and Embedded Signup validation', () => {
  const base = { appId: '123', version: 'v26.0', redirectUri: 'https://app.test/oauth/callback', state: 's' };
  it('Facebook dialog requests the Page scopes, includes state and redirect, and no secret', () => {
    const url = new URL(oauthDialogUrl({ ...base, platform: 'facebook' }));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v26.0/dialog/oauth');
    expect(url.searchParams.get('scope')!.split(',')).toEqual([...META_SCOPES.facebook]);
    expect(url.searchParams.get('state')).toBe('s');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.toString()).not.toMatch(/secret/i);
  });
  it('Instagram dialog requests instagram scopes; config_id replaces scope when configured', () => {
    expect(new URL(oauthDialogUrl({ ...base, platform: 'instagram' })).searchParams.get('scope')).toContain('instagram_manage_messages');
    const withConfig = new URL(oauthDialogUrl({ ...base, platform: 'facebook', configId: 'cfg1' }));
    expect(withConfig.searchParams.get('config_id')).toBe('cfg1');
    expect(withConfig.searchParams.has('scope')).toBe(false);
  });
  it('only real Meta permission names are requested (an invalid scope breaks the whole dialog)', () => {
    const known = new Set(['pages_show_list', 'pages_read_engagement', 'pages_manage_metadata', 'pages_manage_posts', 'pages_manage_engagement', 'pages_messaging', 'pages_read_user_content', 'instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages', 'whatsapp_business_management', 'whatsapp_business_messaging']);
    for (const list of Object.values(META_SCOPES)) for (const s of list) expect(known.has(s), s).toBe(true);
  });
  it('Embedded Signup result must carry a code and numeric WABA / phone ids', () => {
    expect(validateEmbeddedSignupResult({ code: 'AQ', wabaId: '524126980791429', phoneNumberId: '106540352242922' })).toEqual({ code: 'AQ', wabaId: '524126980791429', phoneNumberId: '106540352242922' });
    expect(() => validateEmbeddedSignupResult({ wabaId: '12345', phoneNumberId: '12345' })).toThrow(/code/);
    expect(() => validateEmbeddedSignupResult({ code: 'x', wabaId: '../etc', phoneNumberId: '12345' })).toThrow(/valid/);
    expect(() => validateEmbeddedSignupResult(undefined)).toThrow();
  });
  it('graphUrl builds versioned URLs and encodes query values', () => {
    expect(graphUrl('v26.0', '/me/accounts', { fields: 'id,name' })).toBe('https://graph.facebook.com/v26.0/me/accounts?fields=id%2Cname');
  });
  it('DMs are sent through the right Graph node: Instagram goes via its linked Page', () => {
    expect(messagesPath({ platform: 'facebook', external_id: 'PAGE' })).toBe('PAGE/messages');
    expect(messagesPath({ platform: 'whatsapp', external_id: 'PHONE', parent_external_id: 'WABA' })).toBe('PHONE/messages');
    expect(messagesPath({ platform: 'instagram', external_id: 'IG', parent_external_id: 'PAGE' })).toBe('PAGE/messages');
    expect(messagesPath({ platform: 'instagram', external_id: 'IG', parent_external_id: null })).toBe('me/messages');
  });
});
