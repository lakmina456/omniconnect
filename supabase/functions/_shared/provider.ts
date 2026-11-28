// Thin wrapper around fetch() for provider APIs (Meta Graph, Google).
//
// `ambiguous` is the key idea for send safety: if a POST times out or the provider
// answers 5xx, we cannot know whether the message was delivered. Callers treat an
// ambiguous failure as "uncertain" and never resend automatically.

export class ProviderError extends Error {
  constructor(
    message: string,
    public ambiguous = false,
    public kind: 'auth' | 'quota' | 'rejected' | 'timeout' | 'server' = 'rejected',
  ) {
    super(message);
  }
}

export async function provider(url: string, token: string, init: RequestInit = {}): Promise<any> {
  const isPost = (init.method ?? 'GET').toUpperCase() === 'POST';
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
      signal: AbortSignal.timeout(18000),
    });
  } catch {
    throw new ProviderError('Provider timeout. Check the source platform before retrying.', isPost, 'timeout');
  }

  const body = await response.json().catch(() => ({}));
  const failed = !response.ok || body.error || (body.code && body.code !== 0);
  if (!failed) return body;

  const metaCode = body.error?.code;
  const quota = response.status === 429 || body.error?.errors?.some((e: any) => /quota|rateLimit/i.test(e.reason)) || [4, 17, 32, 613].includes(metaCode);
  if (quota) throw new ProviderError('Platform quota or rate limit reached. Try later.', false, 'quota');
  // 401 or Meta OAuthException 190 = token expired/revoked.
  if (response.status === 401 || metaCode === 190) throw new ProviderError('Authorization expired. Reconnect this account.', false, 'auth');
  const serverSide = response.status >= 500;
  throw new ProviderError(
    `Provider request rejected (${response.status}). Check permissions and account eligibility.`,
    isPost && serverSide,
    serverSide ? 'server' : 'rejected',
  );
}
