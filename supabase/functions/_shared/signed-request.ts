// Parser for Meta `signed_request` values, used by the deauthorize and
// data-deletion callbacks: "<base64url signature>.<base64url JSON payload>".
// The signature is HMAC-SHA256 of the *encoded payload string* keyed by the app secret.

const encoder = new TextEncoder();

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export interface SignedRequestPayload {
  algorithm: string;
  user_id?: string;
  issued_at?: number;
  expires?: number;
  [key: string]: unknown;
}

export async function parseSignedRequest(signedRequest: string, appSecret: string): Promise<SignedRequestPayload | null> {
  const parts = signedRequest.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const key = await crypto.subtle.importKey('raw', encoder.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('HMAC', key, base64UrlDecode(parts[0]), encoder.encode(parts[1]));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]))) as SignedRequestPayload;
    return payload.algorithm?.toUpperCase() === 'HMAC-SHA256' ? payload : null;
  } catch {
    return null;
  }
}
