// Authentication adapter for the OmniConnect assessment build.
//
// Wraps Supabase Auth so UI components (AuthScreens, Shell, Settings) talk to a
// small, stable surface that never leaks raw server errors. All async helpers
// throw an Error whose `message` is already run through `mapAuthError` so that
// callers can safely surface `(e as Error).message` to users.

import type { Session, User as SupabaseUser } from '@supabase/supabase-js';
import { supabase } from './supabase';

export const PASSWORD_MIN_LENGTH = 8;

/** localStorage key for the last-selected workspace id. */
export const WORKSPACE_STORAGE_KEY = 'smm-workspace';

export type User = { uid: string; email?: string; displayName: string };

export const appUser = (u: SupabaseUser): User => ({
  uid: u.id,
  email: u.email,
  displayName: u.user_metadata?.full_name || u.email?.split('@')[0] || 'Team member',
});

/** Contexts narrow the fallback copy so we can give a helpful sentence even when
 *  the server error is unmapped. */
export type AuthContext = 'signin' | 'signup' | 'reset' | 'recovery' | 'oauth' | 'signout' | 'resend' | 'update';

export type SignUpResult = {
  session: Session | null;
  needsConfirmation: boolean;
  /** Supabase returns `user.identities = []` for addresses that already exist
   *  when email confirmation is on. We surface this neutrally to the UI so it
   *  shows "check your inbox" instead of enumerating accounts. */
  fakeSuccess: boolean;
};

/**
 * Clear the persisted workspace selection.
 *
 * Call this after a successful `signOut()` (and on SIGNED_OUT in AppProvider).
 * Auth helpers do not own all app lifecycle cleanup — the UI / state layer
 * should invoke this so a fresh session never inherits another user's workspace.
 */
export function clearWorkspaceStorage(): void {
  try {
    localStorage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    /* storage disabled / private mode */
  }
}

/** Build a safe, human-friendly sentence from an unknown error. Never returns
 *  the raw provider message — that string can leak stack traces, email
 *  addresses or internal identifiers. */
export function mapAuthError(err: unknown, context: AuthContext = 'signin'): string {
  const anyErr = err as { message?: unknown; name?: unknown; code?: unknown; status?: unknown } | null | undefined;
  const rawMessage = typeof anyErr?.message === 'string' ? anyErr.message : '';
  const name = typeof anyErr?.name === 'string' ? anyErr.name : '';
  const code = typeof anyErr?.code === 'string' ? anyErr.code : '';
  const status = typeof anyErr?.status === 'number' ? anyErr.status : 0;
  const haystack = `${rawMessage} ${name} ${code}`.toLowerCase();

  const has = (needle: string) => haystack.includes(needle);

  // --- Network / fetch failures ----------------------------------------------
  // `TypeError: Failed to fetch` is how browsers surface offline, DNS and CORS
  // failures. Match name too since the message varies by browser.
  if (name === 'TypeError' || has('failed to fetch') || has('networkerror') || has('network request failed')) {
    return 'Network problem. Check your connection and try again.';
  }

  // --- Rate limiting ---------------------------------------------------------
  if (status === 429 || has('rate limit') || has('too many')) {
    return 'Too many attempts. Please wait a minute and try again.';
  }

  // --- Credentials -----------------------------------------------------------
  if (has('invalid login credentials') || has('invalid_credentials') || has('invalid grant')) {
    return "Email or password doesn't match our records.";
  }
  if (has('email not confirmed') || has('email_not_confirmed')) {
    return 'Please confirm your email first. You can resend the confirmation below.';
  }

  // --- Sign-up specific ------------------------------------------------------
  if (has('user already registered') || has('user_already_exists') || has('email_exists') || has('already been registered')) {
    // Neutral phrasing: never confirm whether an address is on file.
    return 'An account with this email may already exist. Try signing in or resetting your password.';
  }
  if (has('password should be at least') || has('weak_password') || has('password is too short')) {
    return `Please choose a stronger password (at least ${PASSWORD_MIN_LENGTH} characters).`;
  }

  // --- Session / recovery link states ----------------------------------------
  if (has('auth session missing') || has('session_not_found')) {
    return 'Your session has expired. Please sign in again.';
  }
  if (has('provider is not enabled') || has('provider is disabled') || has('provider_disabled')) {
    return "This sign-in method isn't enabled yet.";
  }
  // PKCE flow: either the code verifier cookie/localStorage is gone (user
  // switched browsers), or the one-time code was already redeemed.
  if (has('code verifier') || has('pkce') || has('code_verifier')) {
    return 'This sign-in link is no longer valid. Please request a new one.';
  }
  if ((has('otp') || has('recovery')) && (has('expired') || has('invalid'))) {
    return 'This password reset link has expired. Request a new one.';
  }

  // --- Context-specific fallbacks --------------------------------------------
  // Important: we never return `rawMessage` verbatim.
  switch (context) {
    case 'signin': return "Couldn't sign you in. Please try again.";
    case 'signup': return "Couldn't create your account. Please try again.";
    case 'reset':  return "Couldn't start the password reset. Please try again.";
    case 'recovery':
    case 'update': return "Couldn't update your password. Please try again.";
    case 'oauth':  return "Couldn't complete the sign-in. Please try again.";
    case 'resend': return "Couldn't resend the confirmation email. Please try again in a minute.";
    case 'signout': return "Couldn't fully sign out. Your local session was cleared.";
    default:       return 'Something went wrong. Please try again.';
  }
}

function requireSupabase() {
  if (!supabase) throw new Error('Supabase is not configured.');
  return supabase;
}

export async function signIn(email: string, password: string): Promise<Session | null> {
  const client = requireSupabase();
  try {
    const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw error;
    return data.session;
  } catch (err) {
    throw new Error(mapAuthError(err, 'signin'));
  }
}

/**
 * Register a new account. On success the UI should treat `fakeSuccess` / a
 * missing session as a neutral "If this email can be registered, you'll get a
 * confirmation message" outcome — never confirm whether the address exists.
 */
export async function signUp(email: string, password: string, fullName?: string): Promise<SignUpResult> {
  const client = requireSupabase();
  if (!password || password.length < PASSWORD_MIN_LENGTH) {
    throw new Error(mapAuthError({ message: 'password should be at least 8' }, 'signup'));
  }
  try {
    const { data, error } = await client.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: location.origin + location.pathname,
        data: fullName && fullName.trim() ? { full_name: fullName.trim() } : undefined,
      },
    });
    if (error) throw error;

    const user = data.user as (SupabaseUser & { identities?: unknown[] }) | null;
    const needsConfirmation = !data.session && !!user;
    // Supabase returns identities=[] when the address is already registered
    // and email confirmation is enabled. We pass that fact to the UI so it can
    // show a neutral "check your inbox" message without leaking enumeration.
    const fakeSuccess = Array.isArray(user?.identities) && (user!.identities as unknown[]).length === 0;

    return { session: data.session, needsConfirmation, fakeSuccess };
  } catch (err) {
    throw new Error(mapAuthError(err, 'signup'));
  }
}

export async function resendSignup(email: string): Promise<void> {
  const client = requireSupabase();
  try {
    const { error } = await client.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    if (error) throw error;
  } catch (err) {
    throw new Error(mapAuthError(err, 'resend'));
  }
}

export async function updatePassword(password: string): Promise<void> {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new Error(mapAuthError({ message: 'password should be at least 8' }, 'update'));
  }
  const client = requireSupabase();
  try {
    const { error } = await client.auth.updateUser({ password });
    if (error) throw error;
  } catch (err) {
    throw new Error(mapAuthError(err, 'update'));
  }
}

export async function resetPassword(email: string): Promise<void> {
  const client = requireSupabase();
  try {
    const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
      // `?recovery=1` is a fallback for the legacy App gate; B primarily drives
      // recovery off the Supabase PASSWORD_RECOVERY event.
      redirectTo: location.origin + location.pathname + '?recovery=1',
    });
    if (error) throw error;
  } catch (err) {
    throw new Error(mapAuthError(err, 'reset'));
  }
}

export async function googleSignIn(): Promise<void> {
  const client = requireSupabase();
  try {
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: location.origin + location.pathname },
    });
    if (error) throw error;
  } catch (err) {
    throw new Error(mapAuthError(err, 'oauth'));
  }
}

export async function facebookSignIn(): Promise<void> {
  const client = requireSupabase();
  try {
    // The Meta app is a Business-type app (Facebook Login for Business). Its login
    // dialog rejects a request that asks only for email/public_profile ("This app
    // needs at least one supported permission"), so sign-in also asks for the
    // read-only pages_show_list.
    const { error } = await client.auth.signInWithOAuth({
      provider: 'facebook',
      options: { redirectTo: location.origin + location.pathname, scopes: 'email,public_profile,pages_show_list' },
    });
    if (error) throw error;
  } catch (err) {
    throw new Error(mapAuthError(err, 'oauth'));
  }
}

/**
 * End the local session. Default scope is `'local'` (this browser only).
 *
 * After a successful call (or even if the server rejects), the UI / AppProvider
 * should also call `clearWorkspaceStorage()` so workspace selection does not
 * leak across accounts. AppProvider clears on SIGNED_OUT / user → null as well.
 */
export async function signOut(options?: { scope?: 'local' | 'global' }): Promise<void> {
  const scope = options?.scope ?? 'local';
  if (!supabase) {
    clearWorkspaceStorage();
    return;
  }
  try {
    const { error } = await supabase.auth.signOut({ scope });
    if (error) throw error;
  } catch (err) {
    // Still drop local workspace so a stuck session cannot pin another tenant.
    clearWorkspaceStorage();
    throw new Error(mapAuthError(err, 'signout'));
  }
  clearWorkspaceStorage();
}

/** Read `?error=…` / `#error=…` style parameters that Supabase and OAuth
 *  providers append on failure, map them to a human sentence, and strip them
 *  from the URL so a reload doesn't re-surface the same message. */
export function parseAuthUrlError(): string | null {
  const search = new URLSearchParams(location.search);
  const hashRaw = location.hash && location.hash.startsWith('#') ? location.hash.slice(1) : '';
  const hash = new URLSearchParams(hashRaw);

  const pick = (key: string) => search.get(key) ?? hash.get(key);
  const error = pick('error');
  const errorCode = pick('error_code');
  const errorDescription = pick('error_description');

  if (!error && !errorCode && !errorDescription) return null;

  // Clean the URL: strip these three params from both the query and the hash
  // fragment, preserving everything else so router state survives.
  try {
    for (const key of ['error', 'error_code', 'error_description']) {
      search.delete(key);
      hash.delete(key);
    }
    const newSearch = search.toString();
    const newHash = hash.toString();
    const newUrl =
      location.pathname +
      (newSearch ? '?' + newSearch : '') +
      (newHash ? '#' + newHash : '');
    history.replaceState(null, '', newUrl);
  } catch {
    /* ignore — URL cleanup is best-effort */
  }

  // Never surface raw error_description — attackers can craft phishing copy
  // into the URL. Map only known codes; everything else gets a generic line.
  const code = (errorCode || error || '').toLowerCase();
  if (code === 'access_denied') return 'Sign-in was cancelled.';
  if (code === 'otp_expired' || code === 'flow_state_expired' || code === 'flow_state_not_found') {
    return 'This link has expired. Please request a new one.';
  }
  if (code === 'server_error' || code === 'unexpected_failure') {
    return 'Something went wrong with the sign-in link. Please try again.';
  }
  if (code.includes('pkce') || code.includes('verifier')) {
    return 'This sign-in link is no longer valid. Please request a new one.';
  }

  // Optionally fold a decoded description into mapAuthError for known phrases,
  // but never return the description string itself.
  if (errorDescription) {
    const normalized = errorDescription.replace(/\+/g, ' ');
    let decoded = normalized;
    try { decoded = decodeURIComponent(normalized); } catch { /* keep normalized */ }
    return mapAuthError({ message: decoded, code }, 'oauth');
  }

  return 'Something went wrong with the sign-in link. Please try again.';
}
