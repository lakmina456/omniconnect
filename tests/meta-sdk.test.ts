import { describe, it, expect } from 'vitest';
import { parseEmbeddedSignupMessage } from '../src/metaSdk';

const finish = JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: '106540352242922', waba_id: '524126980791429', business_id: '1' } });

describe('Embedded Signup window messages', () => {
  it('extracts WABA and phone number ids from a FINISH event on facebook.com', () => {
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', finish)).toEqual({ type: 'FINISH', wabaId: '524126980791429', phoneNumberId: '106540352242922' });
    expect(parseEmbeddedSignupMessage('https://business.facebook.com', finish)?.type).toBe('FINISH');
  });
  it('accepts object payloads as well as JSON strings and the other FINISH variants', () => {
    const obj = { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', data: { waba_id: '1', phone_number_id: '2' } };
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', obj)).toMatchObject({ type: 'FINISH', wabaId: '1' });
  });
  it('ignores messages from any other origin (an attacker page cannot inject ids)', () => {
    for (const origin of ['https://evil.com', 'https://facebook.com.evil.com', 'https://notfacebook.com', 'http://evil.test', 'null', '']) {
      expect(parseEmbeddedSignupMessage(origin, finish), origin).toBeNull();
    }
  });
  it('reports cancel (with step) and error events', () => {
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE_NUMBER_SETUP' } })).toEqual({ type: 'CANCEL', step: 'PHONE_NUMBER_SETUP' });
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: { error_message: 'boom' } })).toEqual({ type: 'ERROR', message: 'boom' });
  });
  it('ignores unrelated or malformed messages', () => {
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', 'not json')).toBeNull();
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', { type: 'OTHER' })).toBeNull();
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', null)).toBeNull();
    expect(parseEmbeddedSignupMessage('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'UNKNOWN' })).toBeNull();
  });
});
