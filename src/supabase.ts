import { createClient } from '@supabase/supabase-js';

const env = import.meta.env;

/** Only PUBLIC configuration lives in the browser: project URL + publishable (anon) key. */
export const configured = !!(env.VITE_SUPABASE_URL && env.VITE_SUPABASE_PUBLISHABLE_KEY);
export const liveReady = configured;

export const supabase = configured
  ? createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
    })
  : null;

/** Public Meta identifiers needed by the JS SDK. The app SECRET never leaves the server. */
export const meta = {
  appId: (env.VITE_META_APP_ID as string | undefined) || '',
  graphVersion: (env.VITE_META_GRAPH_VERSION as string | undefined) || 'v26.0',
  whatsappConfigId: (env.VITE_META_WHATSAPP_CONFIG_ID as string | undefined) || '',
};

/** Actions that run as audited SQL functions (role checks enforced in the database). */
const DATABASE_ACTIONS = ['createWorkspace', 'updateWorkspace', 'updateConversation', 'saveTemplate', 'addNote', 'markNotification', 'manageMember', 'releaseSendLock'];

export class ActionError extends Error {
  /** True when no response arrived at all (timeout / offline): the outcome is unknown, so retries must reuse the same operation id. */
  network = false;
}

export async function call<T = any>(name: string, data: unknown): Promise<T> {
  if (!supabase) throw new Error('Supabase is not configured.');

  if (DATABASE_ACTIONS.includes(name)) {
    const { data: result, error } = await supabase.rpc('app_action', { action: name, payload: data });
    if (error) throw new ActionError(error.message);
    window.dispatchEvent(new Event('smm-refresh'));
    return result as T;
  }

  const { data: result, error } = await supabase.functions.invoke('social', { body: { action: name, ...(data as object) } });
  if (error) {
    const failure = new ActionError(error.message);
    try {
      failure.message = (await error.context.json()).error || error.message; // server answered: read its message
    } catch {
      failure.network = true; // no readable answer
    }
    throw failure;
  }
  if (result?.error) throw new ActionError(result.error);
  if (name !== 'syncAccount' || result?.changed > 0 || result?.imported > 0) window.dispatchEvent(new Event('smm-refresh'));
  return result as T;
}
