// Inbound pipeline: normalised provider event -> database.
// Used by the webhook (live events) and by backfill sync (history).

import { db, checked, graphVersion } from './db.ts';
import { graphUrl, messagesPath } from './meta.ts';
import { provider } from './provider.ts';
import { sha256Hex } from './security.ts';
import { loadSecret, type AccountRow } from './accounts.ts';
import { attachmentsComplete, isAllowedMediaUrl, requireMediaResponse, MAX_MEDIA_BYTES, type SavedAttachment } from './attachments.ts';
import type { InboundEvent, RawAttachment } from './webhook-events.ts';

export interface IngestInput {
  workspaceId: string;
  account: Pick<AccountRow, 'id' | 'platform'>;
  kind: 'message' | 'comment';
  threadId: string;
  messageId: string;
  direction: 'inbound' | 'outbound';
  author: string;
  content: string;
  attachments?: SavedAttachment[];
  sentAt: Date;
  editedAt?: Date | null;
  conversation?: Record<string, unknown>;
  backfill?: boolean;
}

/** Calls the atomic ingest_message() function. `changed` is false for duplicates. */
export async function ingestMessage(input: IngestInput): Promise<{ changed: boolean; conversationId: string }> {
  const rows = checked(
    await db.rpc('ingest_message', {
      p_workspace: input.workspaceId,
      p_account: input.account.id,
      p_platform: input.account.platform,
      p_kind: input.kind,
      p_thread: input.threadId,
      p_message_id: input.messageId,
      p_direction: input.direction,
      p_author: input.author,
      p_content: input.content,
      p_attachments: input.attachments ?? [],
      p_sent_at: input.sentAt.toISOString(),
      p_edited_at: input.editedAt?.toISOString() ?? null,
      p_conversation: input.conversation ?? {},
      p_backfill: input.backfill ?? false,
    }),
  ) as { changed: boolean; conversation_id: string }[];
  return { changed: rows[0].changed, conversationId: rows[0].conversation_id };
}

/** Download one inbound attachment into the private bucket (bounded, host-allowlisted). */
async function saveAttachment(wid: string, conversationId: string, messageId: string, item: RawAttachment, token: string): Promise<SavedAttachment> {
  let url = item.payload?.url;
  let type = item.mime_type || ({ image: 'image/jpeg', video: 'video/mp4', audio: 'audio/ogg' } as Record<string, string>)[item.type ?? ''] || 'application/octet-stream';
  let size = item.file_size;

  if (item.mediaId) {
    // WhatsApp media: resolve a short-lived URL, then download with the bearer token.
    const meta = await provider(graphUrl(graphVersion(), item.mediaId), token);
    url = meta.url;
    type = meta.mime_type;
    size = meta.file_size;
  }
  if (size && size > MAX_MEDIA_BYTES) return { blocked: true, type };
  if (!url || !isAllowedMediaUrl(url)) return { type };

  const response = await fetch(url, {
    headers: item.mediaId ? { Authorization: `Bearer ${token}` } : {},
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  requireMediaResponse(response);
  if (Number(response.headers.get('content-length')) > MAX_MEDIA_BYTES) {
    await response.body!.cancel();
    return { blocked: true, type };
  }
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_MEDIA_BYTES) { await reader.cancel(); return { blocked: true, type }; }
    chunks.push(value);
  }
  const path = `${wid}/${conversationId}/inbound-${await sha256Hex(messageId + url.split('?')[0])}`;
  const upload = await db.storage.from('message-media').upload(path, new Blob(chunks as BlobPart[], { type }), { contentType: type, upsert: false });
  if (upload.error && !/already exists|Duplicate/i.test(upload.error.message)) throw new Error('Media storage failed; retry webhook delivery');
  return { path, type };
}

/** Best-effort customer name / follower count lookup. A failure just leaves the name generic. */
async function lookupProfile(account: AccountRow, customerId: string, token: string) {
  try {
    const fields = account.platform === 'instagram' ? 'name,username,follower_count' : 'name';
    const profile = await provider(graphUrl(graphVersion(), customerId, { fields }), token);
    return {
      name: profile.name || profile.username as string | undefined,
      audienceCount: typeof profile.follower_count === 'number' ? (profile.follower_count as number) : null,
    };
  } catch {
    return { name: undefined, audienceCount: null };
  }
}

export async function processInboundEvent(account: AccountRow, event: InboundEvent, opts: { backfill?: boolean } = {}): Promise<void> {
  const wid = account.workspace_id;
  const existing = (await db.from('messages').select('content, attachments')
    .eq('account_id', account.id).eq('external_message_id', event.messageId).maybeSingle()).data;

  // Completed duplicate delivery: nothing to do.
  if (existing && existing.content === event.text && attachmentsComplete(existing.attachments, event.attachments.length)) return;

  const needsToken = event.attachments.length > 0 || (!existing && event.direction === 'inbound' && event.kind === 'message' && !event.authorName && account.platform !== 'whatsapp');
  const token = needsToken ? ((await loadSecret(account.id)).access_token as string) : '';

  let author = event.authorName ?? '';
  let audienceCount: number | null = null;
  if (needsToken && !author && !existing) {
    const profile = await lookupProfile(account, event.authorId ?? event.threadId, token);
    author = profile.name ?? '';
    audienceCount = profile.audienceCount;
  }
  const conversation = {
    author,
    authorExternalId: event.authorId,
    recipientId: event.kind === 'message' ? event.threadId : event.authorId,
    originalUrl: event.originalUrl,
    audienceCount,
    audienceSource: audienceCount === null ? undefined : 'Instagram profile API',
  };
  const base = {
    workspaceId: wid, account, kind: event.kind, threadId: event.threadId, messageId: event.messageId, direction: event.direction,
    author: event.direction === 'inbound' ? author : (account.name ?? ''), content: event.text, sentAt: new Date(event.time), conversation,
    backfill: opts.backfill ?? false,
  } as const;

  // 1) Store the message text first so staff see it even if media is slow.
  const first = await ingestMessage({ ...base, attachments: (existing?.attachments as SavedAttachment[]) ?? [] });

  // 2) Fetch media and re-ingest (the unique constraint turns this into an update).
  if (event.attachments.length) {
    const saved: SavedAttachment[] = [];
    for (const [i, item] of event.attachments.entries()) {
      saved.push(await saveAttachment(wid, first.conversationId, `${event.messageId}_${i}`, item, token));
    }
    await ingestMessage({ ...base, attachments: saved });

    // 3) Oversized media: send exactly one explanatory notice, only for the delivery that created the message.
    if (first.changed && !existing && saved.some((a) => a.blocked) && event.kind === 'message' && event.direction === 'inbound') {
      await sendOversizeNotice(account, event, token);
    }
  }
}

async function sendOversizeNotice(account: AccountRow, event: InboundEvent, token: string) {
  const text = 'You cannot upload messages over 30 MB to this service. Please compress the file, split the video, or send a secure sharing link instead.';
  const isWhatsApp = account.platform === 'whatsapp';
  const body = isWhatsApp
    ? { messaging_product: 'whatsapp', to: event.threadId, type: 'text', text: { body: text } }
    : { recipient: { id: event.threadId }, message: { text }, ...(account.platform === 'facebook' ? { messaging_type: 'RESPONSE' } : {}) };
  try {
    const path = messagesPath(account);
    const sent = await provider(graphUrl(graphVersion(), path), token, { method: 'POST', body: JSON.stringify(body) });
    const id = sent.id || sent.message_id || sent.messages?.[0]?.id;
    if (id) {
      await ingestMessage({
        workspaceId: account.workspace_id, account, kind: 'message', threadId: event.threadId, messageId: String(id),
        direction: 'outbound', author: 'Attachment notice', content: text, sentAt: new Date(),
      });
    }
  } catch { /* The blocked attachment is still recorded; staff can follow up manually. */ }
}
