import { useEffect, useState, type ReactNode } from 'react';

// Public pages required for Meta App Review: privacy policy, terms and a data
// deletion status page. They are served without sign-in at /privacy, /terms and
// /data-deletion.

const contact = (import.meta.env.VITE_CONTACT_EMAIL as string | undefined) || 'privacy@your-domain.example';
const updated = '28 November 2026';

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="center-card" style={{ maxWidth: 780, margin: '6vh auto' }}>
      <a href="/">← OmniConnect</a>
      <h1>{title}</h1>
      <small>Last updated {updated}</small>
      <div style={{ lineHeight: 1.7 }}>{children}</div>
    </main>
  );
}

export function Privacy() {
  return (
    <Page title="Privacy Policy">
      <p>OmniConnect is a shared inbox that lets a business read and reply to customer messages and comments from Facebook Pages, Instagram professional accounts, WhatsApp Business and YouTube in one place.</p>
      <h2>What we collect</h2>
      <ul>
        <li><strong>Account data:</strong> your name, email address and sign-in identifier when you register or use "Continue with Facebook".</li>
        <li><strong>Channel authorization:</strong> when a workspace administrator connects a channel, Meta or Google returns an access token and identifiers (Page, Instagram or WhatsApp business account ids, app-scoped user id). Tokens are encrypted on our servers and are never exposed to browsers.</li>
        <li><strong>Customer conversations:</strong> messages, comments, attachments, display names and timestamps that customers send to the connected channels, so your team can read and reply.</li>
        <li><strong>Workspace activity:</strong> assignments, internal notes, saved replies and an audit log of administrative actions.</li>
      </ul>
      <h2>How we use it</h2>
      <p>Only to provide the inbox: displaying conversations to authorized members of the same workspace, sending replies you write, and keeping a record of actions. We do not sell data, use it for advertising or share it between workspaces. Access inside a workspace is limited by role (administrator, marketing, support agent, analyst) and enforced in the database.</p>
      <h2>Retention and deletion</h2>
      <p>Data is kept while a channel stays connected. Disconnecting a channel deletes its stored tokens. You can ask us to delete your data at any time: remove the app in your Facebook settings (Settings and privacy, Apps and websites) and Meta notifies us automatically, or email {contact}. Deletion removes the connected accounts, their conversations, messages and attachments. See <a href="/data-deletion">data deletion</a>.</p>
      <h2>Third parties</h2>
      <p>We use Meta platforms (Facebook, Instagram, WhatsApp), Google (YouTube), Supabase (database, authentication, storage) and Vercel (hosting). Their own policies also apply to data they process.</p>
      <h2>Security</h2>
      <p>Data is encrypted in transit; provider tokens are encrypted at rest with a key held outside the database; tenant isolation is enforced by row-level security; webhooks are verified by cryptographic signature.</p>
      <h2>Contact</h2>
      <p>{contact}</p>
    </Page>
  );
}

export function Terms() {
  return (
    <Page title="Terms of Service">
      <p>By using OmniConnect you agree to these terms.</p>
      <ul>
        <li>You may connect only channels you own or are authorized to manage, and you are responsible for the content you send through them.</li>
        <li>You must comply with the terms and messaging policies of Meta (including the WhatsApp Business and Instagram policies) and Google/YouTube, including the 24-hour customer-service messaging window.</li>
        <li>You must not use the service to send spam, unlawful or abusive content, or to access data you are not entitled to.</li>
        <li>The service is provided as is. Availability depends on third-party platforms and their approval, rate limits and permissions.</li>
        <li>We may suspend workspaces that violate these terms. You may stop using the service and request deletion of your data at any time.</li>
      </ul>
      <p>Contact: {contact}</p>
    </Page>
  );
}

export function DataDeletion() {
  const code = new URLSearchParams(location.search).get('code');
  const [status, setStatus] = useState<'loading' | 'completed' | 'pending' | 'not_found' | 'error'>(code ? 'loading' : 'not_found');
  useEffect(() => {
    if (!code) return;
    const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '';
    fetch(`${base}/functions/v1/meta-data-deletion?code=${encodeURIComponent(code)}`)
      .then((r) => r.json()).then((j) => setStatus(j.status ?? 'error')).catch(() => setStatus('error'));
  }, [code]);
  return (
    <Page title="Data deletion">
      {code ? (
        <>
          <p>Confirmation code: <code>{code}</code></p>
          <p role="status">{status === 'loading' ? 'Checking status…' : status === 'completed' ? 'Your data has been deleted: connected accounts, tokens, conversations, messages and attachments linked to your Meta account were removed.' : status === 'pending' ? 'Your request was received and is being processed.' : status === 'not_found' ? 'We could not find a request with that code.' : 'The status could not be loaded. Try again later or contact us.'}</p>
        </>
      ) : (
        <>
          <p>To delete the data OmniConnect holds about you:</p>
          <ol>
            <li>Open Facebook, then Settings and privacy, Settings, Apps and websites.</li>
            <li>Select OmniConnect and choose Remove, tick "Delete posts, videos or events" if offered, and confirm. Meta sends us a deletion request and we erase your connected accounts, tokens, conversations and messages automatically.</li>
            <li>You will receive a confirmation code and a link to this page to check the status.</li>
          </ol>
          <p>Or email {contact} from the address you registered with.</p>
        </>
      )}
    </Page>
  );
}
