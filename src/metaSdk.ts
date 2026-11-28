// Facebook JS SDK + WhatsApp Embedded Signup (v4) helpers.
//
// Embedded Signup returns two things that arrive separately:
//   1. a `message` event ("WA_EMBEDDED_SIGNUP") carrying the new WABA id + phone number id
//   2. the FB.login() callback carrying a short-lived authorization CODE
// We wait for both, then hand them to the Edge Function, which exchanges the code
// server-side. No token ever exists in the browser.

declare global {
  interface Window { FB?: any; fbAsyncInit?: () => void }
}

export interface SignupEvent {
  type: 'FINISH' | 'CANCEL' | 'ERROR';
  wabaId?: string;
  phoneNumberId?: string;
  step?: string;
  message?: string;
}

/** Parse one window `message` event. Returns null for anything that is not Embedded Signup from facebook.com. */
export function parseEmbeddedSignupMessage(origin: string, raw: unknown): SignupEvent | null {
  let host: string;
  try { host = new URL(origin).hostname; } catch { return null; }
  if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return null; // never trust other origins
  let data: any = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return null; }
  }
  if (!data || data.type !== 'WA_EMBEDDED_SIGNUP') return null;
  if (String(data.event).startsWith('FINISH')) {
    return { type: 'FINISH', wabaId: data.data?.waba_id ? String(data.data.waba_id) : undefined, phoneNumberId: data.data?.phone_number_id ? String(data.data.phone_number_id) : undefined };
  }
  if (data.event === 'CANCEL') return { type: 'CANCEL', step: data.data?.current_step };
  if (data.event === 'ERROR') return { type: 'ERROR', message: data.data?.error_message };
  return null;
}

let sdk: Promise<any> | null = null;

export function loadFacebookSdk(appId: string, version: string): Promise<any> {
  if (sdk) return sdk;
  sdk = new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB);
    };
    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => { sdk = null; reject(new Error('Could not load the Facebook SDK. Disable content blockers and try again.')); };
    document.body.appendChild(script);
  });
  return sdk;
}

export interface SignupResult { code: string; wabaId: string; phoneNumberId: string }

export async function launchWhatsAppSignup(cfg: { appId: string; version: string; configId: string }): Promise<SignupResult> {
  const FB = await loadFacebookSdk(cfg.appId, cfg.version);
  return new Promise<SignupResult>((resolve, reject) => {
    let code: string | null = null;
    let session: { wabaId: string; phoneNumberId: string } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;

    const cleanup = () => { finished = true; window.removeEventListener('message', onMessage); if (timer) clearTimeout(timer); };
    const settle = () => { if (code && session && !finished) { cleanup(); resolve({ code, ...session }); } };

    const onMessage = (e: MessageEvent) => {
      const event = parseEmbeddedSignupMessage(e.origin, e.data);
      if (!event) return;
      if (event.type === 'FINISH' && event.wabaId && event.phoneNumberId) { session = { wabaId: event.wabaId, phoneNumberId: event.phoneNumberId }; settle(); }
      else if (event.type === 'CANCEL') { cleanup(); reject(new Error(`WhatsApp signup was cancelled${event.step ? ` at step ${event.step}` : ''}.`)); }
      else if (event.type === 'ERROR') { cleanup(); reject(new Error(event.message || 'WhatsApp signup reported an error.')); }
    };
    window.addEventListener('message', onMessage);

    FB.login((response: any) => {
      if (!response.authResponse?.code) { cleanup(); reject(new Error('WhatsApp signup was not completed.')); return; }
      code = response.authResponse.code;
      settle();
      // The session-info message normally arrives within moments of the callback.
      if (!finished) timer = setTimeout(() => { cleanup(); reject(new Error('Meta did not return the WhatsApp account details. Please try again.')); }, 20000);
    }, { config_id: cfg.configId, response_type: 'code', override_default_response_type: true, extras: { setup: {} } });
  });
}
