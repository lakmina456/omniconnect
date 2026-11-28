// Server-only plumbing shared by every Edge Function: environment, the
// service-role database client, CORS and caller authentication.

import { createClient } from 'npm:@supabase/supabase-js@2';

export function env(key: string): string {
  const value = Deno.env.get(key);
  if (!value) throw new Error(`Server setup required: ${key}`);
  return value;
}
export const optionalEnv = (key: string): string | undefined => Deno.env.get(key) || undefined;

/** Service-role client: bypasses RLS. Never exposed to browsers. */
export const db = createClient(
  env('SUPABASE_URL'),
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

export const appOrigin = () => env('APP_ORIGIN').replace(/\/$/, '');
export const graphVersion = () => optionalEnv('META_GRAPH_VERSION') ?? 'v26.0';
/** Must match the redirect URI registered with Meta/Google exactly. */
export const oauthRedirectUri = () => `${appOrigin()}/oauth/callback`;

export const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('APP_ORIGIN') || 'http://localhost:5173',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Vary: 'Origin',
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

/** Unwrap a Supabase result or throw its error. */
export function checked<T extends { error: any; data: any }>(result: T): NonNullable<T['data']> {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

export interface Member {
  user_id: string;
  role: 'admin' | 'marketing' | 'agent' | 'analyst';
  name: string;
  email: string;
}

/**
 * Authenticate the caller from the bearer JWT and confirm workspace membership.
 * The functions are deployed with verify_jwt=false (so webhooks can reach them),
 * which makes THIS check the sole gate for browser-initiated actions.
 */
export async function member(request: Request, workspaceId: string, roles?: Member['role'][]): Promise<Member> {
  const token = request.headers.get('Authorization')?.replace(/^Bearer /i, '');
  if (!token) throw new Error('Sign in first');
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new Error('Session expired. Sign in again.');
  const { data: row } = await db
    .from('workspace_members').select('user_id, role, name, email')
    .eq('workspace_id', workspaceId).eq('user_id', data.user.id).maybeSingle();
  if (!row) throw new Error('Workspace access denied');
  if (roles && !roles.includes(row.role)) throw new Error('Your role does not permit this action');
  return row as Member;
}
