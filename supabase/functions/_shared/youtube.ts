// YouTube Data API v3: OAuth (PKCE), comment sync and replies.
// YouTube has no webhook for comments, so the app polls while a manager has it open.

import { db, env, checked } from './db.ts';
import { provider } from './provider.ts';
import { loadSecret, updateSecret, type AccountRow } from './accounts.ts';
import { ingestMessage } from './ingest.ts';

const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

export async function googleAuthUrl(opts: { redirectUri: string; state: string; codeVerifier: string }): Promise<string> {
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(opts.codeVerifier))));
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'), redirect_uri: opts.redirectUri, response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', state: opts.state, code_challenge: challenge, code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

export async function exchangeGoogleCode(code: string, codeVerifier: string, redirectUri: string) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), code, code_verifier: codeVerifier,
      grant_type: 'authorization_code', redirect_uri: redirectUri,
    }),
  });
  const token = await response.json();
  if (!response.ok || !token.access_token || !token.refresh_token) {
    throw new Error('Google authorization failed. Reconnect and allow offline access.');
  }
  return token as { access_token: string; refresh_token: string; expires_in: number };
}

export async function listOwnYouTubeChannels(accessToken: string): Promise<{ id: string; title: string }[]> {
  const result = await provider('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', accessToken);
  return (result.items ?? []).map((c: any) => ({ id: c.id, title: c.snippet.title }));
}

/** Returns a valid access token, refreshing (and re-encrypting) it when close to expiry. */
export async function googleAccessToken(accountId: string): Promise<string> {
  const secret = await loadSecret<{ access_token?: string; refresh_token: string; expires_at?: number }>(accountId);
  if (secret.access_token && (secret.expires_at ?? 0) > Date.now() + 60000) return secret.access_token;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), grant_type: 'refresh_token', refresh_token: secret.refresh_token,
    }),
  });
  const token = await response.json();
  if (!response.ok || !token.access_token) throw new Error('YouTube authorization expired. Reconnect the channel.');
  await updateSecret(accountId, { ...secret, access_token: token.access_token, expires_at: Date.now() + token.expires_in * 1000 });
  return token.access_token;
}

async function ingestComment(account: AccountRow, comment: any, threadId: string, context: Record<string, unknown>, backfill: boolean) {
  const s = comment.snippet;
  const channelId: string | undefined = s.authorChannelId?.value;
  const publishedAt = Date.parse(s.publishedAt);
  const edited = s.updatedAt && s.updatedAt !== s.publishedAt ? new Date(Date.parse(s.updatedAt)) : null;
  const outbound = channelId === account.external_id;
  return ingestMessage({
    workspaceId: account.workspace_id, account, kind: 'comment', threadId, messageId: comment.id,
    direction: outbound ? 'outbound' : 'inbound', author: s.authorDisplayName || 'YouTube viewer',
    content: s.textOriginal || s.textDisplay || '', sentAt: new Date(publishedAt), editedAt: edited, backfill,
    conversation: {
      author: s.authorDisplayName, authorExternalId: channelId, recipientId: channelId,
      originalUrl: `https://www.youtube.com/watch?v=${context.videoId}&lc=${encodeURIComponent(threadId)}`, context,
    },
  });
}

/** Polls the latest 100 comment threads. Duplicates are no-ops, so repeated polling only costs API quota. */
export async function syncYouTube(account: AccountRow) {
  const token = await googleAccessToken(account.id);
  const { count } = await db.from('conversations').select('id', { count: 'exact', head: true }).eq('account_id', account.id);
  const firstSync = (count ?? 0) === 0; // history on first connect must not flood the unread counters

  const result = await provider(
    'https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&allThreadsRelatedToChannelId=' + encodeURIComponent(account.external_id) +
      '&order=time&maxResults=100&textFormat=plainText', token);
  let changed = 0;
  for (const thread of result.items ?? []) {
    const top = thread.snippet.topLevelComment;
    const context = { title: 'YouTube video', videoId: thread.snippet.videoId, replyCount: thread.snippet.totalReplyCount };
    if ((await ingestComment(account, top, top.id, context, firstSync)).changed) changed++;
  }
  return { changed, hasMore: Boolean(result.nextPageToken) };
}

/** Loads (paged) replies for one top-level comment thread. */
export async function loadYouTubeReplies(account: AccountRow, conversation: { id: string; external_thread_id: string; context: any }, restart: boolean) {
  const token = await googleAccessToken(account.id);
  const params: Record<string, string> = { part: 'snippet', parentId: conversation.external_thread_id, maxResults: '100', textFormat: 'plainText' };
  if (!restart && conversation.context?.replyPageToken) params.pageToken = conversation.context.replyPageToken;
  const result = await provider('https://www.googleapis.com/youtube/v3/comments?' + new URLSearchParams(params), token);
  for (const item of result.items ?? []) {
    await ingestComment(account, item, conversation.external_thread_id, conversation.context ?? {}, true);
  }
  checked(await db.from('conversations').update({
    context: { ...conversation.context, replyPageToken: result.nextPageToken ?? null, repliesComplete: !result.nextPageToken },
  }).eq('id', conversation.id));
  return { loaded: result.items?.length ?? 0, hasMore: Boolean(result.nextPageToken) };
}
