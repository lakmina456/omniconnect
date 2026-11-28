// Pure security helpers. No Deno-specific globals, so they are unit-tested in Node.

const encoder = new TextEncoder();

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]*$/i.test(hex) || hex.length % 2 !== 0) return null;
  return new Uint8Array((hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
}

export async function sha256Hex(value: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

/** 256 bits of randomness as a URL-safe string. */
export function randomToken(bytes = 32): string {
  const buffer = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...buffer)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/**
 * Constant-time string comparison. Both values are hashed first so the comparison
 * time does not depend on the length of either input or on where they differ.
 */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * Verify Meta's `X-Hub-Signature-256` header over the RAW request body.
 * `crypto.subtle.verify` performs the MAC comparison in constant time.
 */
export async function verifySignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header?.startsWith('sha256=')) return false;
  const signature = fromHex(header.slice(7));
  if (!signature || signature.length !== 32) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(rawBody));
}

/** Meta's customer-service window: free-form replies are allowed for 24h after the customer's last message. */
export function replyWindow(lastInboundAt: number, now = Date.now()): boolean {
  return Number.isFinite(lastInboundAt) && lastInboundAt > 0 && lastInboundAt <= now && now - lastInboundAt < 24 * 3600000;
}

export function canReply(role: string, uid: string, assignedTo: string | null): boolean {
  return ['admin', 'marketing'].includes(role) || (role === 'agent' && assignedTo === uid);
}
