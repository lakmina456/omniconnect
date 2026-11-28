// Authenticated API for the browser app. Deployed with verify_jwt=false so that
// OPTIONS preflights work; member() validates the bearer JWT and workspace role on
// every call, and that check must never be removed.

import { cors, json, member, db, checked } from '../_shared/db.ts';
import { getAccount, disconnectAccount } from '../_shared/accounts.ts';
import { startOAuth, finishOAuth, getPendingConnection, confirmConnection, connectWhatsApp, connectWhatsAppSandbox } from '../_shared/connect.ts';
import { backfillAccount } from '../_shared/backfill.ts';
import { syncYouTube, loadYouTubeReplies } from '../_shared/youtube.ts';
import { prepareUpload, sendReply } from '../_shared/send.ts';
import { canReply } from '../_shared/security.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const p = await req.json();
    const workspaceId = p.workspaceId;
    if (typeof workspaceId !== 'string') throw new Error('Select a workspace');
    const m = await member(req, workspaceId);

    switch (p.action) {
      // ---- connecting channels (administrators only) -------------------------
      case 'startOAuth':
        await member(req, workspaceId, ['admin']);
        return json(await startOAuth(m, workspaceId, p.platform, String(p.nonceHash ?? '')));
      case 'finishOAuth':
        await member(req, workspaceId, ['admin']);
        return json(await finishOAuth(m, { workspaceId, state: p.state, code: p.code, nonce: p.nonce }));
      case 'getPendingConnection':
        await member(req, workspaceId, ['admin']);
        return json(await getPendingConnection(m, workspaceId, p.pendingId));
      case 'confirmConnection':
        await member(req, workspaceId, ['admin']);
        return json(await confirmConnection(m, { workspaceId, pendingId: p.pendingId, selectedIds: p.selectedIds }));
      case 'connectWhatsApp':
        await member(req, workspaceId, ['admin']);
        return json(await connectWhatsApp(m, { workspaceId, code: p.code, wabaId: p.wabaId, phoneNumberId: p.phoneNumberId }));
      case 'connectWhatsAppSandbox':
        await member(req, workspaceId, ['admin']);
        return json(await connectWhatsAppSandbox(m, workspaceId));
      case 'disconnectAccount':
        await member(req, workspaceId, ['admin']);
        await getAccount(workspaceId, p.accountId); // 404s on cross-tenant ids
        await disconnectAccount(workspaceId, p.accountId);
        return json({ ok: true });

      // ---- syncing --------------------------------------------------------------
      case 'syncAccount': {
        await member(req, workspaceId, ['admin', 'marketing']);
        const account = await getAccount(workspaceId, p.accountId);
        if (account.status !== 'connected') throw new Error('Reconnect this account first');
        return json(account.platform === 'youtube' ? await syncYouTube(account) : await backfillAccount(account));
      }
      case 'loadYouTubeReplies': {
        const { data: c } = await db.from('conversations').select('*').eq('id', p.conversationId).eq('workspace_id', workspaceId).maybeSingle();
        if (!c || !canReply(m.role, m.user_id, c.assigned_to)) throw new Error('Conversation access denied');
        const account = await getAccount(workspaceId, c.account_id);
        if (account.platform !== 'youtube') throw new Error('Not a YouTube thread');
        return json(await loadYouTubeReplies(account, c, Boolean(p.restart)));
      }

      // ---- replying -------------------------------------------------------------
      case 'prepareUpload':
        return json(await prepareUpload(m, workspaceId, p));
      case 'sendReply':
        return json(await sendReply(m, workspaceId, p));
    }
    throw new Error('This action is not supported');
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Request failed' }, 400);
  }
});
