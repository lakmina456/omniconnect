// Meta webhook endpoint (Facebook Pages, Instagram, WhatsApp Cloud API).
//
//   GET  -> verification challenge (hub.verify_token compared in constant time)
//   POST -> signed event delivery:
//           1. read the RAW body once
//           2. verify X-Hub-Signature-256 (HMAC-SHA256, timing-safe) before parsing
//           3. record the delivery in webhook_events, keyed by SHA-256(raw body)
//           4. fan out events to every workspace that connected the account
//           5. mark processed; on failure return 500 so Meta retries the delivery
//
// Duplicate events can never create duplicate messages: the delivery key stops
// replays, and messages has UNIQUE (account_id, external_message_id).

import { db, env, checked } from '../_shared/db.ts';
import { verifySignature, safeEqual, sha256Hex } from '../_shared/security.ts';
import { parseWebhook } from '../_shared/webhook-events.ts';
import { processInboundEvent } from '../_shared/ingest.ts';
import type { AccountRow } from '../_shared/accounts.ts';

const MAX_BODY_BYTES = 2 * 1024 * 1024;

Deno.serve(async (req) => {
  try {
    if (req.method === 'GET') {
      const url = new URL(req.url);
      const challenge = url.searchParams.get('hub.challenge');
      const tokenOk = await safeEqual(url.searchParams.get('hub.verify_token') ?? '', env('META_VERIFY_TOKEN'));
      if (url.searchParams.get('hub.mode') === 'subscribe' && tokenOk && challenge) return new Response(challenge);
      return new Response('Verification failed', { status: 403 });
    }
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    const raw = await req.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return new Response('Too large', { status: 413 });
    if (!(await verifySignature(raw, req.headers.get('x-hub-signature-256'), env('META_APP_SECRET')))) {
      return new Response('Invalid signature', { status: 401 });
    }
    const body = JSON.parse(raw);

    // Record the delivery. A unique-violation means Meta is retrying a delivery we already stored.
    const eventKey = await sha256Hex(raw);
    const inserted = await db.from('webhook_events').insert({ provider: 'meta', event_key: eventKey, payload: body });
    if (inserted.error) {
      const { data: prior } = await db.from('webhook_events').select('status').eq('provider', 'meta').eq('event_key', eventKey).maybeSingle();
      if (prior?.status === 'processed') return new Response('EVENT_RECEIVED'); // already done
      await db.from('webhook_events').update({ status: 'received' }).eq('provider', 'meta').eq('event_key', eventKey); // retry of a failed delivery
    }

    try {
      const { events, statuses } = parseWebhook(body);

      for (const event of events) {
        const { data: accounts } = await db.from('connected_accounts').select('*')
          .eq('platform', event.platform).eq('external_id', event.accountExternalId).eq('status', 'connected');
        for (const account of (accounts ?? []) as AccountRow[]) await processInboundEvent(account, event);
      }
      for (const status of statuses) {
        // WhatsApp delivery receipts update the stored message's delivery status.
        const { data: accounts } = await db.from('connected_accounts').select('id')
          .eq('platform', 'whatsapp').eq('external_id', status.accountExternalId);
        for (const a of accounts ?? []) {
          await db.from('messages').update({ delivery_status: status.status }).eq('account_id', a.id).eq('external_message_id', status.messageId);
        }
      }
      checked(await db.from('webhook_events').update({ status: 'processed', processed_at: new Date().toISOString(), error: null })
        .eq('provider', 'meta').eq('event_key', eventKey));
    } catch (e) {
      await db.from('webhook_events').update({ status: 'failed', error: e instanceof Error ? e.message.slice(0, 300) : 'error' })
        .eq('provider', 'meta').eq('event_key', eventKey);
      throw e;
    }
    return new Response('EVENT_RECEIVED');
  } catch {
    // Non-2xx makes Meta retry later; idempotent ingestion makes the retry safe.
    return new Response('Webhook processing failed; retry delivery', { status: 500 });
  }
});
