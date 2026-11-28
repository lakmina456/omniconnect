// Connected accounts and their encrypted credentials.

import { db, env, checked } from './db.ts';
import { encryptSecret, decryptSecret } from './crypto.ts';

export type Platform = 'facebook' | 'instagram' | 'whatsapp' | 'youtube';

export interface AccountRow {
  id: string;
  workspace_id: string;
  platform: Platform;
  external_id: string;
  parent_external_id: string | null;
  name: string;
  status: 'connected' | 'disconnected' | 'error';
  is_sandbox: boolean;
  capabilities: { comments?: boolean; messages?: boolean; reply?: boolean };
}

export interface SaveAccountInput {
  workspaceId: string;
  platform: Platform;
  externalId: string;
  name: string;
  parentExternalId?: string;
  isSandbox?: boolean;
  metaUserId?: string;
  connectedBy: string;
  /** Provider token material. Encrypted before it touches the database. */
  secret: Record<string, unknown>;
  tokenExpiresAt?: Date | null;
}

export const capabilitiesFor = (platform: Platform) => ({
  comments: platform !== 'whatsapp',
  messages: platform !== 'youtube',
  reply: true,
});

export async function saveAccount(input: SaveAccountInput): Promise<string> {
  const account = checked(
    await db.from('connected_accounts').upsert({
      workspace_id: input.workspaceId,
      platform: input.platform,
      external_id: input.externalId,
      name: input.name,
      parent_external_id: input.parentExternalId ?? null,
      is_sandbox: input.isSandbox ?? false,
      meta_user_id: input.metaUserId ?? null,
      connected_by: input.connectedBy,
      status: 'connected',
      last_error: null,
      capabilities: capabilitiesFor(input.platform),
    }, { onConflict: 'workspace_id,platform,external_id' }).select('id').single(),
  );
  checked(
    await db.from('channel_credentials').upsert({
      account_id: account.id,
      workspace_id: input.workspaceId,
      secret_ciphertext: await encryptSecret(input.secret, env('TOKEN_ENCRYPTION_KEY'), account.id),
      token_expires_at: input.tokenExpiresAt?.toISOString() ?? null,
      updated_at: new Date().toISOString(),
    }),
  );
  return account.id as string;
}

export async function getAccount(workspaceId: string, accountId: string): Promise<AccountRow> {
  const { data } = await db.from('connected_accounts').select('*').eq('workspace_id', workspaceId).eq('id', accountId).maybeSingle();
  if (!data) throw new Error('Account not found');
  return data as AccountRow;
}

export async function loadSecret<T = Record<string, any>>(accountId: string): Promise<T> {
  const row = checked(await db.from('channel_credentials').select('secret_ciphertext').eq('account_id', accountId).single());
  return decryptSecret<T>(row.secret_ciphertext, env('TOKEN_ENCRYPTION_KEY'), accountId);
}

export async function updateSecret(accountId: string, secret: Record<string, unknown>, tokenExpiresAt?: Date | null) {
  checked(
    await db.from('channel_credentials').update({
      secret_ciphertext: await encryptSecret(secret, env('TOKEN_ENCRYPTION_KEY'), accountId),
      token_expires_at: tokenExpiresAt?.toISOString() ?? null,
      updated_at: new Date().toISOString(),
    }).eq('account_id', accountId),
  );
}

/** Surface a broken connection (e.g. revoked token) in the UI instead of failing silently. */
export async function markAccountError(accountId: string, message: string) {
  await db.from('connected_accounts').update({ status: 'error', last_error: message }).eq('id', accountId);
}

export async function disconnectAccount(workspaceId: string, accountId: string) {
  checked(await db.from('channel_credentials').delete().eq('account_id', accountId).eq('workspace_id', workspaceId));
  checked(await db.from('connected_accounts').update({ status: 'disconnected', last_error: null }).eq('id', accountId).eq('workspace_id', workspaceId));
}
