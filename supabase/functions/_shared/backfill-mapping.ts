// Maps Graph API history responses (Messenger / Instagram conversations, Page feed
// comments, Instagram media comments) to the same InboundEvent shape the webhook
// produces, so live events and backfilled history share one ingestion path.
// Pure functions: unit-tested without network access.

import type { InboundEvent, MetaPlatform } from './webhook-events.ts';

const ms = (iso: unknown): number => {
  const t = Date.parse(String(iso));
  return Number.isFinite(t) ? t : Date.now();
};

interface ConversationsResponse { data?: any[] }

/** /{page-or-ig-id}/conversations?fields=participants,messages{id,message,from,created_time} */
export function mapConversations(platform: Extract<MetaPlatform, 'facebook' | 'instagram'>, accountId: string, response: ConversationsResponse): InboundEvent[] {
  const events: InboundEvent[] = [];
  for (const conversation of response.data ?? []) {
    const customer = (conversation.participants?.data ?? []).find((p: any) => String(p.id) !== accountId);
    if (!customer) continue;
    for (const message of conversation.messages?.data ?? []) {
      if (!message.id) continue;
      const fromAccount = String(message.from?.id) === accountId;
      events.push({
        platform, accountExternalId: accountId, kind: 'message', threadId: String(customer.id), messageId: String(message.id),
        direction: fromAccount ? 'outbound' : 'inbound', authorId: String(message.from?.id ?? customer.id),
        authorName: fromAccount ? undefined : (customer.name ?? customer.username), text: message.message ?? '',
        time: ms(message.created_time), attachments: [],
      });
    }
  }
  return events;
}

/** /{page-id}/feed?fields=permalink_url,comments{id,message,from,created_time,comments{...}} */
export function mapFacebookFeed(pageId: string, response: ConversationsResponse): InboundEvent[] {
  const events: InboundEvent[] = [];
  const push = (comment: any, threadId: string, permalink?: string) => {
    if (!comment?.id) return;
    const fromPage = String(comment.from?.id) === pageId;
    events.push({
      platform: 'facebook', accountExternalId: pageId, kind: 'comment', threadId, messageId: String(comment.id),
      direction: fromPage ? 'outbound' : 'inbound', authorId: comment.from?.id ? String(comment.from.id) : undefined,
      authorName: comment.from?.name, text: comment.message ?? '', time: ms(comment.created_time), attachments: [], originalUrl: permalink,
    });
  };
  for (const post of response.data ?? []) {
    for (const top of post.comments?.data ?? []) {
      push(top, String(top.id), post.permalink_url);
      for (const reply of top.comments?.data ?? []) push(reply, String(top.id), post.permalink_url);
    }
  }
  return events;
}

/** /{ig-id}/media?fields=permalink,comments{id,text,username,timestamp,from,replies{...}} */
export function mapInstagramMedia(igId: string, response: ConversationsResponse): InboundEvent[] {
  const events: InboundEvent[] = [];
  const push = (comment: any, threadId: string, permalink?: string) => {
    if (!comment?.id) return;
    const fromAccount = comment.from?.id ? String(comment.from.id) === igId : false;
    events.push({
      platform: 'instagram', accountExternalId: igId, kind: 'comment', threadId, messageId: String(comment.id),
      direction: fromAccount ? 'outbound' : 'inbound', authorId: comment.from?.id ? String(comment.from.id) : undefined,
      authorName: comment.username, text: comment.text ?? '', time: ms(comment.timestamp), attachments: [], originalUrl: permalink,
    });
  };
  for (const media of response.data ?? []) {
    for (const top of media.comments?.data ?? []) {
      push(top, String(top.id), media.permalink);
      for (const reply of top.replies?.data ?? []) push(reply, String(top.id), media.permalink);
    }
  }
  return events;
}
