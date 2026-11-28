import { useEffect, useState } from 'react';
import { call, supabase } from './supabase';
import { OAUTH_SESSION_KEY } from './Accounts';

// Meta / Google redirect here (/oauth/callback?code=...&state=...). The code is
// forwarded to the `social` Edge Function, which exchanges it server-side. This page
// never sees a token. StrictMode runs effects twice in dev, but the state is
// single-use, so the exchange is guarded to run exactly once per page load.
let started: Promise<void> | null = null;

async function finish(): Promise<string> {
  const query = new URLSearchParams(location.search);
  const denied = query.get('error');
  if (denied) throw new Error(query.get('error_description') || (denied === 'access_denied' ? 'Authorization was cancelled.' : 'Authorization failed.'));

  const ctx = JSON.parse(sessionStorage.getItem(OAUTH_SESSION_KEY) || 'null') as { workspaceId: string; nonce: string } | null;
  sessionStorage.removeItem(OAUTH_SESSION_KEY); // single use on the client too
  if (!ctx) throw new Error('This authorization was not started from this browser tab. Return to Connected accounts and try again.');
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Your session expired. Sign in and connect the account again.');

  const result = await call('finishOAuth', { workspaceId: ctx.workspaceId, state: query.get('state'), code: query.get('code'), nonce: ctx.nonce });
  return result.pendingId ? `pending=${result.pendingId}` : `connected=${result.connected}`;
}

export function OAuthReturn() {
  const [error, setError] = useState('');
  useEffect(() => {
    started ??= finish().then((next) => { location.replace(`/#/accounts?${next}`); }).catch((e) => { setError(e.message); });
  }, []);
  return (
    <div className="center-card" role="status">
      <h1>{error ? 'Connection could not be completed' : 'Finishing connection…'}</h1>
      {error ? <><p className="error" role="alert">{error}</p><a className="primary" style={{ display: 'inline-block', padding: '10px 16px', borderRadius: 7 }} href="/#/accounts">Back to connected accounts</a></> : <p>Securely exchanging the authorization on the server.</p>}
    </div>
  );
}
