// Authenticated API for the browser app. Deployed with verify_jwt=false so that
// OPTIONS preflights work; member() validates the bearer JWT and workspace role on
// every call, and that check must never be removed.

import { cors, json, member, db, type Member } from '../_shared/db.ts';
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
    const result = await handle(req, p, workspaceId, m);
    if (AUDITED.has(p.action)) await audit(workspaceId, m.user_id, p, result);
    return json(result);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Request failed' }, 400);
  }
});

// Channel and send actions run here, outside app_action(), so they are written to
// the same audit_logs table explicitly. Only ids and counts are recorded, never
// tokens or message text.
const AUDITED = new Set(['confirmConnection', 'connectWhatsApp', 'connectWhatsAppSandbox', 'disconnectAccount', 'syncAccount', 'sendReply']);

async function audit(workspaceId: string, actorId: string, p: any, result: any) {
  const target = String(result?.accountId ?? p.accountId ?? p.conversationId ?? p.pendingId ?? workspaceId);
  const detail: Record<string, unknown> = {};
  for (const key of ['connected', 'status', 'imported', 'changed']) if (result?.[key] !== undefined) detail[key] = result[key];
  if (p.operationId) detail.operationId = String(p.operationId);
  const { error } = await db.from('audit_logs').insert({ workspace_id: workspaceId, actor_id: actorId, action: p.action, target, detail });
  if (error) console.error('audit insert failed', p.action, error.message); // never fail the user's action over the log
}

async function handle(req: Request, p: any, workspaceId: string, m: Member): Promise<unknown> {
  switch (p.action) {
    // ---- connecting channels (administrators only) -------------------------
    case 'startOAuth':
      await member(req, workspaceId, ['admin']);
      return await startOAuth(m, workspaceId, p.platform, String(p.nonceHash ?? ''));
    case 'finishOAuth':
      await member(req, workspaceId, ['admin']);
      return await finishOAuth(m, { workspaceId, state: p.state, code: p.code, nonce: p.nonce });
    case 'getPendingConnection':
      await member(req, workspaceId, ['admin']);
      return await getPendingConnection(m, workspaceId, p.pendingId);
    case 'confirmConnection':
      await member(req, workspaceId, ['admin']);
      return await confirmConnection(m, { workspaceId, pendingId: p.pendingId, selectedIds: p.selectedIds });
    case 'connectWhatsApp':
      await member(req, workspaceId, ['admin']);
      return await connectWhatsApp(m, { workspaceId, code: p.code, wabaId: p.wabaId, phoneNumberId: p.phoneNumberId });
    case 'connectWhatsAppSandbox':
      await member(req, workspaceId, ['admin']);
      return await connectWhatsAppSandbox(m, workspaceId);
    case 'disconnectAccount':
      await member(req, workspaceId, ['admin']);
      await getAccount(workspaceId, p.accountId); // 404s on cross-tenant ids
      await disconnectAccount(workspaceId, p.accountId);
      return { ok: true };

    // ---- syncing --------------------------------------------------------------
    case 'syncAccount': {
      await member(req, workspaceId, ['admin', 'marketing']);
      const account = await getAccount(workspaceId, p.accountId);
      if (account.status !== 'connected') throw new Error('Reconnect this account first');
      return account.platform === 'youtube' ? await syncYouTube(account) : await backfillAccount(account);
    }
    case 'loadYouTubeReplies': {
      const { data: c } = await db.from('conversations').select('*').eq('id', p.conversationId).eq('workspace_id', workspaceId).maybeSingle();
      if (!c || !canReply(m.role, m.user_id, c.assigned_to)) throw new Error('Conversation access denied');
      const account = await getAccount(workspaceId, c.account_id);
      if (account.platform !== 'youtube') throw new Error('Not a YouTube thread');
      return await loadYouTubeReplies(account, c, Boolean(p.restart));
    }

    // ---- replying -------------------------------------------------------------
    case 'prepareUpload':
      return await prepareUpload(m, workspaceId, p);
    case 'sendReply':
      return await sendReply(m, workspaceId, p);
  }
  throw new Error('This action is not supported');
}
