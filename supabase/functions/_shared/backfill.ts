// Pull recent history for a connected Facebook Page or Instagram account so the
// inbox is not empty before the first webhook arrives. Imported history never
// raises unread counters or notifications.

import { graphVersion } from './db.ts';
import { graphUrl } from './meta.ts';
import { provider, ProviderError } from './provider.ts';
import { loadSecret, markAccountError, type AccountRow } from './accounts.ts';
import { processInboundEvent } from './ingest.ts';
import { mapConversations, mapFacebookFeed, mapInstagramMedia } from './backfill-mapping.ts';
import type { InboundEvent } from './webhook-events.ts';

export async function backfillAccount(account: AccountRow): Promise<{ imported: number }> {
  if (account.platform !== 'facebook' && account.platform !== 'instagram') throw new Error('History sync is available for Facebook and Instagram accounts.');
  const { access_token: token } = await loadSecret<{ access_token: string }>(account.id);
  const v = graphVersion();
  const id = account.external_id;
  const events: InboundEvent[] = [];

  try {
    if (account.platform === 'facebook') {
      const conversations = await provider(graphUrl(v, `${id}/conversations`, {
        platform: 'messenger', limit: '25',
        fields: 'participants,messages.limit(25){id,message,from,created_time}',
      }), token);
      events.push(...mapConversations('facebook', id, conversations));
      const feed = await provider(graphUrl(v, `${id}/feed`, {
        limit: '10',
        fields: 'permalink_url,comments.limit(25){id,message,from,created_time,comments.limit(10){id,message,from,created_time}}',
      }), token);
      events.push(...mapFacebookFeed(id, feed));
    } else {
      // With Facebook Login, Instagram conversations are listed through the linked Page.
      const conversations = await provider(graphUrl(v, `${account.parent_external_id || 'me'}/conversations`, {
        platform: 'instagram', limit: '25',
        fields: 'participants,messages.limit(25){id,message,from,created_time}',
      }), token);
      events.push(...mapConversations('instagram', id, conversations));
      const media = await provider(graphUrl(v, `${id}/media`, {
        limit: '10',
        fields: 'permalink,comments.limit(25){id,text,username,timestamp,from,replies.limit(10){id,text,username,timestamp,from}}',
      }), token);
      events.push(...mapInstagramMedia(id, media));
    }
  } catch (e) {
    // A revoked/expired token should be visible in the UI, not a silent empty inbox.
    if (e instanceof ProviderError && e.kind === 'auth') await markAccountError(account.id, e.message);
    throw e;
  }

  for (const event of events) await processInboundEvent(account, event, { backfill: true });
  return { imported: events.length };
}
