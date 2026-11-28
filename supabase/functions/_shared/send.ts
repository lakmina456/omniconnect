// Outbound replies with send safety.
//
//  1. Permission + account checks, and Meta's 24-hour customer-service window.
//  2. operation_id idempotency: replaying a SENT operation returns the stored
//     result; it never sends again.
//  3. A partial unique index allows only one unresolved send per conversation.
//  4. If the provider times out or answers 5xx after we dispatched, the outcome is
//     unknown: the operation becomes `uncertain`, the conversation is locked, and a
//     human reconciles it. We NEVER resend automatically.

import { db, checked, graphVersion, type Member } from './db.ts';
import { graphUrl, messagesPath } from './meta.ts';
import { provider, ProviderError } from './provider.ts';
import { canReply, replyWindow } from './security.ts';
import { validateMedia } from './media.ts';
import { getAccount, loadSecret, markAccountError } from './accounts.ts';
import { googleAccessToken } from './youtube.ts';
import { ingestMessage } from './ingest.ts';

async function getConversation(m: Member, workspaceId: string, conversationId: string) {
  const { data: c } = await db.from('conversations').select('*').eq('id', conversationId).eq('workspace_id', workspaceId).maybeSingle();
  if (!c) throw new Error('Conversation not found');
  if (!canReply(m.role, m.user_id, c.assigned_to)) throw new Error('Conversation access denied');
  return c;
}

async function assertCanReply(workspaceId: string, c: any) {
  const account = await getAccount(workspaceId, c.account_id);
  if (account.status !== 'connected' || !account.capabilities.reply) throw new Error('Reconnect this account before replying');
  if (c.uncertain_reply) throw new Error('Check the previous reply on the source platform before sending again');
  if (c.kind === 'message' && !replyWindow(Date.parse(c.last_inbound_at))) {
    throw new Error('The 24-hour customer service window is closed. Reply on the source platform or use an approved template.');
  }
  return account;
}

export async function prepareUpload(m: Member, workspaceId: string, p: { conversationId: string; size: number; type: string }) {
  const c = await getConversation(m, workspaceId, p.conversationId);
  const account = await assertCanReply(workspaceId, c);
  const problem = validateMedia({ size: p.size, type: p.type }, account.platform, c.kind);
  if (problem) throw new Error(problem);
  const path = `${workspaceId}/${c.id}/${crypto.randomUUID()}`;
  return { data: checked(await db.storage.from('message-media').createSignedUploadUrl(path)) };
}

export async function sendReply(m: Member, workspaceId: string, p: { conversationId: string; text?: string; mediaPath?: string; operationId: string }) {
  const c = await getConversation(m, workspaceId, p.conversationId);
  const account = await assertCanReply(workspaceId, c);

  const text = String(p.text ?? '').trim();
  if (text.length > 4000 || (!text && !p.mediaPath)) throw new Error('Enter a reply or attach a file');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.operationId ?? '')) throw new Error('Invalid operation ID');

  // ---- Idempotency: has this exact operation already been attempted? ----
  const { data: prior } = await db.from('send_operations').select('status, result, error')
    .eq('workspace_id', workspaceId).eq('operation_id', p.operationId).maybeSingle();
  if (prior) {
    if (prior.status === 'sent') return { ...(prior.result as object), replayed: true };
    if (prior.status === 'failed') throw new Error(`That attempt failed (${prior.error ?? 'rejected'}). Nothing was sent; try again.`);
    throw new Error('That reply is still in progress or needs reconciliation. Check the source platform before retrying.');
  }

  // ---- Attachment (uploaded by the browser via a signed URL) ----
  let attachment: { path: string; type: string } | undefined;
  let mediaUrl: string | undefined;
  if (p.mediaPath) {
    if (!p.mediaPath.startsWith(`${workspaceId}/${c.id}/`)) throw new Error('Attachment access denied');
    const blob = checked(await db.storage.from('message-media').download(p.mediaPath));
    const problem = validateMedia(blob, account.platform, c.kind);
    if (problem) throw new Error(problem);
    attachment = { path: p.mediaPath, type: blob.type };
    mediaUrl = checked(await db.storage.from('message-media').createSignedUrl(p.mediaPath, 900)).signedUrl;
  }

  // ---- Claim the lock. The unique index rejects a second unresolved send. ----
  const claim = await db.from('send_operations').insert({
    workspace_id: workspaceId, operation_id: p.operationId, conversation_id: c.id, user_id: m.user_id, status: 'sending',
  });
  if (claim.error) throw new Error('A reply is already in progress or needs reconciliation. Check the source platform before retrying.');

  let dispatched = false;
  try {
    const secret = await loadSecret(account.id);
    const token: string = account.platform === 'youtube' ? await googleAccessToken(account.id) : secret.access_token;
    const v = graphVersion();
    let result: any;

    if (account.platform === 'youtube') {
      dispatched = true;
      result = await provider('https://www.googleapis.com/youtube/v3/comments?part=snippet', token, {
        method: 'POST', body: JSON.stringify({ snippet: { parentId: c.external_thread_id, textOriginal: text } }),
      });
    } else if (account.platform === 'whatsapp') {
      const type = attachment ? attachment.type.split('/')[0] : 'text';
      if (type === 'audio' && text) throw new Error('Send an audio note and text as separate replies.');
      const media = attachment ? { link: mediaUrl, ...(text && type !== 'audio' ? { caption: text } : {}) } : null;
      dispatched = true;
      result = await provider(graphUrl(v, messagesPath(account)), token, {
        method: 'POST',
        body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: c.recipient_id, type, ...(media ? { [type]: media } : { text: { body: text } }) }),
      });
    } else {
      if (attachment && text) throw new Error('Send this media and text as separate replies.');
      let path: string;
      let body: unknown;
      if (c.kind === 'comment') {
        path = `${c.external_thread_id}/${account.platform === 'instagram' ? 'replies' : 'comments'}`;
        body = { message: text };
      } else {
        path = messagesPath(account);
        const message = attachment ? { attachment: { type: attachment.type.split('/')[0], payload: { url: mediaUrl } } } : { text };
        body = { recipient: { id: c.recipient_id }, message, ...(account.platform === 'facebook' ? { messaging_type: 'RESPONSE' } : {}) };
      }
      dispatched = true;
      result = await provider(graphUrl(v, path), token, { method: 'POST', body: JSON.stringify(body) });
    }

    const id: string | undefined = result.id || result.message_id || result.messages?.[0]?.id;
    if (!id) throw new ProviderError('Provider returned no message confirmation.', true);

    // The provider confirmed delivery: record that FIRST. Everything after is bookkeeping.
    checked(await db.from('send_operations').update({ status: 'sent', result: { id }, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId).eq('operation_id', p.operationId));
    try {
      await ingestMessage({
        workspaceId, account, kind: c.kind, threadId: c.external_thread_id, messageId: id, direction: 'outbound', author: m.name,
        content: text, attachments: attachment ? [attachment] : [], sentAt: new Date(),
      });
      await db.from('messages').update({ delivery_status: 'sent' }).eq('account_id', account.id).eq('external_message_id', id);
    } catch { /* The webhook echo / next sync will import the message. */ }
    return { id };
  } catch (e) {
    // Unknown outcome = we dispatched and either did not get a clear provider answer, or the answer was a 5xx/timeout.
    const uncertain = dispatched && (!(e instanceof ProviderError) || e.ambiguous);
    await db.from('send_operations').update({
      status: uncertain ? 'uncertain' : 'failed', error: e instanceof Error ? e.message.slice(0, 300) : 'Send failed', updated_at: new Date().toISOString(),
    }).eq('workspace_id', workspaceId).eq('operation_id', p.operationId);
    if (uncertain) await db.from('conversations').update({ uncertain_reply: true }).eq('id', c.id);
    if (e instanceof ProviderError && e.kind === 'auth') await markAccountError(account.id, e.message);
    throw e;
  }
}
