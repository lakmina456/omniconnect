// Turns raw Meta webhook payloads into a flat list of normalised events.
// Pure and side-effect free so every payload shape can be unit-tested.
//
// body.object tells us the channel:
//   "page"                      -> Facebook Page (Messenger + feed comments)
//   "instagram"                 -> Instagram professional account (DMs + comments)
//   "whatsapp_business_account" -> WhatsApp Cloud API

export type MetaPlatform = 'facebook' | 'instagram' | 'whatsapp';

export interface RawAttachment {
  type?: string;
  mime_type?: string;
  file_size?: number;
  payload?: { url?: string };
  /** WhatsApp media id (resolved to a URL through the Graph API). */
  mediaId?: string;
}

export interface InboundEvent {
  platform: MetaPlatform;
  /** Page id, Instagram business id, or WhatsApp phone-number id. */
  accountExternalId: string;
  kind: 'message' | 'comment';
  threadId: string;
  messageId: string;
  direction: 'inbound' | 'outbound';
  authorId?: string;
  authorName?: string;
  text: string;
  /** Milliseconds since epoch. */
  time: number;
  attachments: RawAttachment[];
  originalUrl?: string;
}

export interface StatusEvent {
  platform: 'whatsapp';
  accountExternalId: string;
  messageId: string;
  status: string;
  time: number;
}

export interface ParsedWebhook {
  events: InboundEvent[];
  statuses: StatusEvent[];
}

const PLATFORM_BY_OBJECT: Record<string, MetaPlatform> = {
  page: 'facebook',
  instagram: 'instagram',
  whatsapp_business_account: 'whatsapp',
};

const toMs = (value: unknown, fallback: number): number => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n < 1e12 ? n * 1000 : n; // seconds -> ms
};

export function parseWebhook(body: any, now = Date.now()): ParsedWebhook {
  const platform = PLATFORM_BY_OBJECT[String(body?.object)];
  const out: ParsedWebhook = { events: [], statuses: [] };
  if (!platform) return out;

  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    if (!entry) continue;
    const entryId = String(entry.id ?? '');
    const entryTime = toMs(entry.time, now);

    // ---- Messenger / Instagram direct messages --------------------------------
    for (const m of entry.messaging ?? []) {
      const mid = m?.message?.mid;
      if (!mid) continue;
      const echo = Boolean(m.message.is_echo); // sent from the Page/IG account itself
      const customer = String(echo ? m.recipient?.id : m.sender?.id);
      if (!customer || customer === 'undefined') continue;
      out.events.push({
        platform,
        accountExternalId: entryId,
        kind: 'message',
        threadId: customer,
        messageId: String(mid),
        direction: echo ? 'outbound' : 'inbound',
        authorId: echo ? entryId : customer,
        text: m.message.text ?? '',
        time: toMs(m.timestamp, entryTime),
        attachments: m.message.attachments ?? [],
      });
    }

    for (const change of entry.changes ?? []) {
      if (!change) continue;
      const v = change.value ?? {};

      // ---- WhatsApp Cloud API ---------------------------------------------------
      if (platform === 'whatsapp' && change.field === 'messages' && v.metadata?.phone_number_id) {
        const phoneId = String(v.metadata.phone_number_id);
        for (const msg of v.messages ?? []) {
          const media = msg[msg.type];
          out.events.push({
            platform,
            accountExternalId: phoneId,
            kind: 'message',
            threadId: String(msg.from),
            messageId: String(msg.id),
            direction: 'inbound',
            authorId: String(msg.from),
            authorName: v.contacts?.find((c: any) => c.wa_id === msg.from)?.profile?.name,
            text: msg.text?.body ?? media?.caption ?? '',
            time: toMs(msg.timestamp, entryTime),
            attachments: media?.id ? [{ ...media, mediaId: media.id, type: msg.type }] : [],
          });
        }
        for (const s of v.statuses ?? []) {
          out.statuses.push({ platform, accountExternalId: phoneId, messageId: String(s.id), status: String(s.status), time: toMs(s.timestamp, entryTime) });
        }
        continue;
      }

      // ---- Facebook Page comments ---------------------------------------------
      if (platform === 'facebook' && change.field === 'feed' && v.item === 'comment' && ['add', 'edited'].includes(v.verb) && v.comment_id) {
        const fromPage = String(v.from?.id) === entryId;
        const isReply = v.parent_id && v.parent_id !== v.post_id;
        out.events.push({
          platform,
          accountExternalId: entryId,
          kind: 'comment',
          threadId: String(isReply ? v.parent_id : v.comment_id), // group replies under the top-level comment
          messageId: String(v.comment_id),
          direction: fromPage ? 'outbound' : 'inbound',
          authorId: v.from?.id ? String(v.from.id) : undefined,
          authorName: v.from?.name,
          text: v.message ?? '',
          time: toMs(v.created_time, entryTime),
          attachments: v.photo ? [{ type: 'image', payload: { url: v.photo } }] : [],
          originalUrl: v.post?.permalink_url,
        });
      }

      // ---- Instagram comments -------------------------------------------------
      if (platform === 'instagram' && change.field === 'comments' && v.id) {
        const fromAccount = String(v.from?.id) === entryId;
        out.events.push({
          platform,
          accountExternalId: entryId,
          kind: 'comment',
          threadId: String(v.parent_id || v.id),
          messageId: String(v.id),
          direction: fromAccount ? 'outbound' : 'inbound',
          authorId: v.from?.id ? String(v.from.id) : undefined,
          authorName: v.from?.username,
          text: v.text ?? '',
          time: entryTime,
          attachments: [],
        });
      }
    }
  }
  return out;
}
