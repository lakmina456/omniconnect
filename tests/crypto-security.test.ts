import { describe, it, expect } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import { encryptSecret, decryptSecret } from '../supabase/functions/_shared/crypto';
import { verifySignature, safeEqual, replyWindow, canReply, sha256Hex, randomToken } from '../supabase/functions/_shared/security';
import { parseSignedRequest } from '../supabase/functions/_shared/signed-request';

const key = randomBytes(32).toString('base64');

describe('token encryption (AES-256-GCM)', () => {
  it('round-trips and never stores plaintext', async () => {
    const secret = { access_token: 'EAAB-very-secret', page_id: '123' };
    const blob = await encryptSecret(secret, key, 'account-1');
    expect(blob.startsWith('v1.')).toBe(true);
    expect(blob).not.toContain('EAAB');
    expect(await decryptSecret(blob, key, 'account-1')).toEqual(secret);
  });
  it('uses a fresh IV every time', async () => {
    expect(await encryptSecret({ a: 1 }, key, 'x')).not.toBe(await encryptSecret({ a: 1 }, key, 'x'));
  });
  it('is bound to the account: a ciphertext moved to another account cannot be decrypted', async () => {
    const blob = await encryptSecret({ t: 1 }, key, 'account-1');
    await expect(decryptSecret(blob, key, 'account-2')).rejects.toThrow();
  });
  it('rejects the wrong key, tampering and malformed input', async () => {
    const blob = await encryptSecret({ t: 1 }, key, 'a');
    await expect(decryptSecret(blob, randomBytes(32).toString('base64'), 'a')).rejects.toThrow();
    const parts = blob.split('.');
    parts[2] = parts[2].slice(0, -4) + 'AAAA';
    await expect(decryptSecret(parts.join('.'), key, 'a')).rejects.toThrow();
    await expect(decryptSecret('garbage', key, 'a')).rejects.toThrow();
  });
  it('refuses a key of the wrong length', async () => {
    await expect(encryptSecret({}, Buffer.from('short').toString('base64'), 'a')).rejects.toThrow(/32 bytes/);
  });
});

describe('webhook signature (x-hub-signature-256)', () => {
  const secret = 'app-secret';
  const raw = '{"object":"page","entry":[]}';
  const sig = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  it('accepts the exact raw body', async () => expect(await verifySignature(raw, sig, secret)).toBe(true));
  it('rejects a modified body, even by one character or whitespace', async () => {
    expect(await verifySignature(raw + ' ', sig, secret)).toBe(false);
    expect(await verifySignature(raw.replace('page', 'pagf'), sig, secret)).toBe(false);
  });
  it('rejects wrong secret, missing, malformed and truncated signatures', async () => {
    expect(await verifySignature(raw, sig, 'other')).toBe(false);
    expect(await verifySignature(raw, null, secret)).toBe(false);
    expect(await verifySignature(raw, 'sha1=' + sig.slice(7), secret)).toBe(false);
    expect(await verifySignature(raw, 'sha256=zz', secret)).toBe(false);
    expect(await verifySignature(raw, sig.slice(0, -2), secret)).toBe(false);
    expect(await verifySignature(raw, 'sha256=' + 'g'.repeat(64), secret)).toBe(false);
  });
});

describe('constant-time helpers', () => {
  it('safeEqual compares correctly for equal, different and different-length values', async () => {
    expect(await safeEqual('token', 'token')).toBe(true);
    expect(await safeEqual('token', 'tokeN')).toBe(false);
    expect(await safeEqual('token', 'token-longer')).toBe(false);
    expect(await safeEqual('', '')).toBe(true);
  });
  it('randomToken is URL-safe and unique; sha256Hex is stable', async () => {
    const a = randomToken(), b = randomToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('Meta signed_request (deauthorize / data deletion)', () => {
  const secret = 'app-secret';
  const b64u = (s: string | Buffer) => Buffer.from(s).toString('base64url');
  const make = (payload: object, s = secret) => {
    const body = b64u(JSON.stringify(payload));
    return b64u(createHmac('sha256', s).update(body).digest()) + '.' + body;
  };
  it('parses a valid request', async () => {
    const p = await parseSignedRequest(make({ algorithm: 'HMAC-SHA256', user_id: '218471' }), secret);
    expect(p?.user_id).toBe('218471');
  });
  it('rejects bad signatures, wrong algorithm and malformed values', async () => {
    expect(await parseSignedRequest(make({ algorithm: 'HMAC-SHA256', user_id: '1' }, 'wrong'), secret)).toBeNull();
    expect(await parseSignedRequest(make({ algorithm: 'none', user_id: '1' }), secret)).toBeNull();
    expect(await parseSignedRequest('onlyonepart', secret)).toBeNull();
    expect(await parseSignedRequest('a.b.c', secret)).toBeNull();
    expect(await parseSignedRequest('', secret)).toBeNull();
    expect(await parseSignedRequest('!!!.@@@', secret)).toBeNull();
  });
});

describe('workspace authorization and reply window', () => {
  it('restricts agents to assigned conversations; managers reply anywhere; analysts never', () => {
    expect(canReply('agent', 'u1', 'u2')).toBe(false);
    expect(canReply('agent', 'u1', 'u1')).toBe(true);
    expect(canReply('agent', 'u1', null)).toBe(false);
    expect(canReply('marketing', 'u1', 'u2')).toBe(true);
    expect(canReply('analyst', 'u1', null)).toBe(false);
    expect(canReply('owner', 'u1', null)).toBe(false);
  });
  it('enforces the exact 24h boundary and rejects future/zero timestamps', () => {
    expect(replyWindow(1000, 86401000)).toBe(false);
    expect(replyWindow(1000, 86400999)).toBe(true);
    expect(replyWindow(0)).toBe(false);
    expect(replyWindow(NaN)).toBe(false);
    expect(replyWindow(2000, 1000)).toBe(false);
  });
});
