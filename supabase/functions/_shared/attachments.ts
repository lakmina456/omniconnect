// Pure helpers for inbound media handling (unit-tested).

export { MAX_MEDIA_BYTES } from './media.ts';

export interface SavedAttachment {
  path?: string;
  type: string;
  blocked?: boolean;
}

/** Media is only ever fetched from Meta's own CDN hosts (SSRF protection). */
const ALLOWED_MEDIA_HOSTS = ['facebook.com', 'fbcdn.net', 'fbsbx.com', 'cdninstagram.com', 'whatsapp.net'];

export function isAllowedMediaUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    return ALLOWED_MEDIA_HOSTS.some((domain) => url.hostname === domain || url.hostname.endsWith('.' + domain));
  } catch {
    return false;
  }
}

/**
 * True when a stored message already holds every attachment (saved or deliberately
 * blocked), so a duplicate webhook delivery does not download the media again.
 */
export function attachmentsComplete(existing: SavedAttachment[] | null | undefined, expected: number): boolean {
  if (expected === 0) return true;
  return Array.isArray(existing) && existing.length === expected && existing.every((a) => Boolean(a.path || a.blocked));
}

export function requireMediaResponse(response: Response): void {
  if (!response.ok || !response.body) throw new Error('Media download failed; retry webhook delivery');
}
