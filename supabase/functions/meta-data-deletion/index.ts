// Meta "Deauthorize" and "Data Deletion Request" callbacks.
//
//   POST ?type=delete       signed_request -> erase that Meta user's data, answer
//                           { url, confirmation_code } as Meta requires
//   POST ?type=deauthorize  signed_request -> disconnect the user's accounts
//   GET  ?code=...          public status lookup used by the /data-deletion page
//
// Register in App Dashboard -> Settings -> Basic:
//   Data Deletion Request URL: https://<project>.supabase.co/functions/v1/meta-data-deletion?type=delete
//   Deauthorize Callback URL:  https://<project>.supabase.co/functions/v1/meta-data-deletion?type=deauthorize

import { db, env, appOrigin, checked } from '../_shared/db.ts';
import { parseSignedRequest } from '../_shared/signed-request.ts';
import { randomToken } from '../_shared/security.ts';

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });

/** Erase everything we hold for accounts authorised by this Meta user. */
async function eraseUserData(metaUserId: string) {
  // Deleting the account cascades to credentials, conversations, messages, notes, notifications.
  checked(await db.from('connected_accounts').delete().eq('meta_user_id', metaUserId));
  await db.from('pending_connections').delete().eq('meta_user_id', metaUserId);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === 'OPTIONS') return new Response('', { headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' } });

  if (req.method === 'GET') {
    const code = url.searchParams.get('code') ?? '';
    const { data } = await db.from('deletion_requests').select('status, created_at, completed_at').eq('confirmation_code', code).maybeSingle();
    return data ? respond({ status: data.status, requestedAt: data.created_at, completedAt: data.completed_at }) : respond({ status: 'not_found' }, 404);
  }
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);

  try {
    const form = await req.formData();
    const payload = await parseSignedRequest(String(form.get('signed_request') ?? ''), env('META_APP_SECRET'));
    if (!payload?.user_id) return respond({ error: 'Invalid signed request' }, 400);
    const metaUserId = String(payload.user_id);

    if (url.searchParams.get('type') === 'deauthorize') {
      // The user removed the app: stop using their tokens immediately.
      const { data: accounts } = await db.from('connected_accounts').select('id').eq('meta_user_id', metaUserId);
      for (const a of accounts ?? []) await db.from('channel_credentials').delete().eq('account_id', a.id);
      await db.from('connected_accounts').update({ status: 'disconnected', last_error: 'The Meta user removed the app.' }).eq('meta_user_id', metaUserId);
      return respond({ ok: true });
    }

    const confirmation = randomToken(12);
    checked(await db.from('deletion_requests').insert({ confirmation_code: confirmation, meta_user_id: metaUserId }));
    await eraseUserData(metaUserId);
    await db.from('deletion_requests').update({ status: 'completed', completed_at: new Date().toISOString() }).eq('confirmation_code', confirmation);
    return respond({ url: `${appOrigin()}/data-deletion?code=${confirmation}`, confirmation_code: confirmation });
  } catch {
    return respond({ error: 'Request failed' }, 500);
  }
});
