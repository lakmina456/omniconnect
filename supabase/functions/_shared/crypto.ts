// AES-256-GCM encryption for provider tokens stored in channel_credentials.
//
// The key (TOKEN_ENCRYPTION_KEY, 32 random bytes, base64) lives only in Edge
// Function secrets, never in the database or the browser. The account id is bound
// in as additional authenticated data, so a ciphertext copied onto another
// account's row fails to decrypt.
//
// Format: v1.<iv b64>.<ciphertext+tag b64>

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function importKey(keyB64: string): Promise<CryptoKey> {
  const raw = fromB64(keyB64);
  if (raw.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(value: unknown, keyB64: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(aad) },
    await importKey(keyB64),
    encoder.encode(JSON.stringify(value)),
  );
  return `v1.${toB64(iv)}.${toB64(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret<T = unknown>(token: string, keyB64: string, aad: string): Promise<T> {
  const [version, iv, ciphertext] = token.split('.');
  if (version !== 'v1' || !iv || !ciphertext) throw new Error('Unsupported credential format');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(iv), additionalData: encoder.encode(aad) },
    await importKey(keyB64),
    fromB64(ciphertext),
  );
  return JSON.parse(decoder.decode(plain)) as T;
}
