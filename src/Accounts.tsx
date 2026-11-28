import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApp } from './state';
import { call, meta } from './supabase';
import { launchWhatsAppSignup, loadFacebookSdk } from './metaSdk';
import { Modal } from './Modal';
import { platforms, labels, type Platform } from './types';

export const OAUTH_SESSION_KEY = 'omni-oauth';

const sha256Hex = async (value: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (b) => b.toString(16).padStart(2, '0')).join('');

interface Candidate { id: string; name: string; detail?: string }

const DESCRIPTIONS: Record<Platform, string> = {
  facebook: 'Page messages (Messenger) and comments. You choose which Pages to connect after authorizing with Facebook.',
  instagram: 'Instagram professional account DMs and comments, discovered through your linked Facebook Pages.',
  whatsapp: 'WhatsApp Business Cloud API through Meta Embedded Signup. Replies follow the 24-hour customer service window.',
  youtube: 'Channel comments and replies through Google OAuth.',
  tiktok: 'Business Messaging requires TikTok approval and is not available yet.',
};

export function Accounts() {
  const a = useApp();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ pendingId: string; platform: Platform; candidates: Candidate[] } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const isAdmin = a.role === 'admin';
  const canSync = ['admin', 'marketing'].includes(a.role);
  const connected = params.get('connected');

  // Preload the Facebook SDK so the Embedded Signup popup opens straight from the click (popup blockers).
  useEffect(() => {
    if (meta.appId && meta.whatsappConfigId) loadFacebookSdk(meta.appId, meta.graphVersion).catch(() => undefined);
  }, []);

  // Returning from Meta with ?pending=<id>: show the "confirm which assets to connect" step.
  const pendingId = params.get('pending');
  useEffect(() => {
    if (!pendingId || a.demo || !a.workspaceId) return;
    let active = true;
    call('getPendingConnection', { workspaceId: a.workspaceId, pendingId })
      .then((p) => { if (active) { setPending(p); setSelected(p.candidates.length === 1 ? [p.candidates[0].id] : []); } })
      .catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [pendingId, a.workspaceId, a.demo]);

  async function startOAuth(platform: Platform) {
    if (a.demo) { a.setToast('Exit the demo and sign in to connect a real channel.'); return; }
    setBusy(platform); setError('');
    try {
      // The nonce stays in THIS tab; only its hash goes to the server, binding the OAuth state to this browser.
      const nonce = crypto.getRandomValues(new Uint8Array(32)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
      sessionStorage.setItem(OAUTH_SESSION_KEY, JSON.stringify({ workspaceId: a.workspaceId, nonce }));
      const result = await a.action('startOAuth', { platform, nonceHash: await sha256Hex(nonce) });
      location.assign(result.url);
    } catch (e) { setError((e as Error).message); setBusy(''); }
  }

  async function connectWhatsApp() {
    if (a.demo) { a.setToast('Exit the demo and sign in to connect a real channel.'); return; }
    setBusy('whatsapp'); setError('');
    try {
      const signup = await launchWhatsAppSignup({ appId: meta.appId, version: meta.graphVersion, configId: meta.whatsappConfigId });
      await a.action('connectWhatsApp', { ...signup });
      a.setToast('WhatsApp number connected.');
      window.dispatchEvent(new Event('smm-refresh'));
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  async function connectSandbox() {
    if (a.demo) { a.setToast('Exit the demo and sign in to connect a real channel.'); return; }
    setBusy('sandbox'); setError('');
    try {
      await a.action('connectWhatsAppSandbox', {});
      a.setToast('Meta sandbox test number connected.');
      window.dispatchEvent(new Event('smm-refresh'));
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  async function confirm() {
    if (!pending) return;
    setBusy('confirm'); setError('');
    try {
      const r = await a.action('confirmConnection', { pendingId: pending.pendingId, selectedIds: selected });
      a.setToast(`${r.connected} account${r.connected === 1 ? '' : 's'} connected.`);
      setPending(null);
      setParams({}, { replace: true });
      window.dispatchEvent(new Event('smm-refresh'));
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  async function sync(accountId: string) {
    setBusy(accountId);
    try {
      const r = await a.action('syncAccount', { accountId });
      a.setToast(`Sync complete: ${r.imported ?? r.changed ?? 0} items checked.`);
    } catch { /* toast already shown */ } finally { setBusy(''); }
  }

  const whatsappReady = Boolean(meta.appId && meta.whatsappConfigId);

  return (
    <main className="page">
      <div className="page-heading">
        <div><h1>Connected accounts</h1><p>Connect your channels with their official login flows. Provider tokens are stored encrypted on the server and never reach the browser.</p></div>
      </div>

      {!isAdmin && !a.demo && <p className="notice" role="status">Only workspace administrators can connect or disconnect channels. You can still sync history if you are a manager.</p>}
      {connected && <p className="notice" role="status">Connected {connected} account{connected === '1' ? '' : 's'}.</p>}
      {error && <p className="error notice" role="alert">{error}</p>}

      <div className="account-grid">
        {platforms.map((platform) => {
          const list = a.accounts.filter((account) => account.platform === platform);
          const unavailable = platform === 'tiktok';
          return (
            <section className="card account-card" key={platform} aria-label={labels[platform]}>
              <h2>{labels[platform]}</h2>
              <p>{DESCRIPTIONS[platform]}</p>

              {list.map((account) => (
                <div className="connected-account" key={account.id}>
                  <strong>{account.name}</strong>
                  <span className="pill">{account.status}</span>
                  {account.isSandbox && <span className="pill" title="Meta test number: messages only reach numbers added as test recipients">Sandbox test number</span>}
                  {account.error && <p className="error" role="alert">{account.error} {account.status === 'error' && 'Reconnect this account.'}</p>}
                  {canSync && account.status === 'connected' && platform !== 'whatsapp' && (
                    <button disabled={!!busy} onClick={() => sync(account.id)}>{busy === account.id ? 'Syncing…' : 'Sync history'}</button>
                  )}
                  <button disabled={a.demo || !!busy || !isAdmin} onClick={async () => {
                    if (!confirmDialog(`Disconnect ${account.name}? Existing conversations will remain.`)) return;
                    setBusy(account.id);
                    try { await a.action('disconnectAccount', { accountId: account.id }); } catch { /* toast */ } finally { setBusy(''); }
                  }}>Disconnect</button>
                </div>
              ))}

              {platform === 'whatsapp' ? (
                <>
                  <button className="primary" disabled={!!busy || !isAdmin || !whatsappReady} onClick={connectWhatsApp}>
                    {busy === 'whatsapp' ? 'Opening WhatsApp signup…' : 'Connect WhatsApp via Meta'}
                  </button>
                  {!whatsappReady && <small role="status">Embedded Signup is not configured (set VITE_META_APP_ID and VITE_META_WHATSAPP_CONFIG_ID).</small>}
                  <button disabled={!!busy || !isAdmin} onClick={connectSandbox}>{busy === 'sandbox' ? 'Connecting…' : 'Use Meta sandbox test number'}</button>
                  <small>Sandbox fallback: full Embedded Signup needs Meta Tech Provider verification. The sandbox number lets messaging be tested end to end before that.</small>
                </>
              ) : (
                <button className="primary" disabled={!!busy || !isAdmin || unavailable} onClick={() => startOAuth(platform)}>
                  {unavailable ? 'Not available yet' : busy === platform ? 'Opening authorization…' : `Connect ${labels[platform]}`}
                </button>
              )}
            </section>
          );
        })}
      </div>

      <p className="data-footnote">Facebook, Instagram and WhatsApp messages arrive through signed webhooks and appear instantly. YouTube is checked once a minute while this tab is open. Platform approval, permissions and quotas still apply.</p>

      {pending && (
        <Modal title={pending.platform === 'instagram' ? 'Choose Instagram accounts to connect' : 'Choose Facebook Pages to connect'} onClose={() => { setPending(null); setParams({}, { replace: true }); }}>
          <p>Meta authorized access to the assets below. Only the ones you select will be connected to this workspace.</p>
          <div role="group" aria-label="Accounts available to connect">
            {pending.candidates.map((c) => (
              <label key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <input type="checkbox" checked={selected.includes(c.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, c.id] : s.filter((x) => x !== c.id)))} />
                <span><strong>{c.name}</strong>{c.detail && <small style={{ display: 'block' }}>{c.detail}</small>}</span>
              </label>
            ))}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={!selected.length || busy === 'confirm'} onClick={confirm}>
            {busy === 'confirm' ? 'Connecting…' : `Connect ${selected.length || ''} selected`}
          </button>
        </Modal>
      )}
    </main>
  );
}

const confirmDialog = (message: string) => window.confirm(message);
