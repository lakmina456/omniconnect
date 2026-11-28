// Auth-only screens for the OmniConnect assessment build.
//
// Owns the user-visible surface area that lives before the app shell: sign in,
// sign up, password recovery, workspace bootstrap, loading, and membership
// error retry. Every async call goes through the typed helpers in `./auth`
// (which already return user-safe error messages via `mapAuthError`).

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Eye, EyeOff, LogOut, RefreshCw } from 'lucide-react';
import {
  PASSWORD_MIN_LENGTH,
  signIn,
  signUp,
  resendSignup,
  resetPassword,
  updatePassword,
  googleSignIn,
  facebookSignIn,
  signOut,
  mapAuthError,
  parseAuthUrlError,
} from './auth';
import { useApp } from './state';
import { liveReady, call } from './supabase';
import { platforms, labels } from './types';
import { Brand, Footer } from './Brand';
import './auth-ui.css';

/* -------------------------------------------------------------------------- *
 * Shared pieces                                                               *
 * -------------------------------------------------------------------------- */

/** Only show Google sign-in when the Google provider is enabled in Supabase Auth. */
const GOOGLE_SIGN_IN_ENABLED = import.meta.env.VITE_ENABLE_GOOGLE_SIGNIN === 'true';

const emailSchema = z
  .string()
  .trim()
  .email('Enter a valid email address.');

const signInSchema = z.object({
  email: emailSchema,
  // Existing users: do not enforce a min length (it would silently block
  // legacy accounts that pre-date today's password policy).
  password: z.string().min(1, 'Enter your password.'),
});

const signUpSchema = z.object({
  email: emailSchema,
  password: z.string().min(PASSWORD_MIN_LENGTH, 'Use at least 8 characters.'),
  // Optional: empty / whitespace-only is fine; otherwise keep the trimmed name.
  fullName: z
    .string()
    .trim()
    .max(80, 'Keep your name under 80 characters.')
    .optional()
    .or(z.literal('')),
});

const recoverySchema = z
  .object({
    password: z.string().min(PASSWORD_MIN_LENGTH, 'Use at least 8 characters.'),
    confirm: z.string(),
  })
  .refine((data) => data.password === data.confirm, {
    path: ['confirm'],
    message: "Passwords don't match.",
  });

type SignFormValues = { email: string; password: string; fullName?: string };
type RecoveryFormValues = { password: string; confirm: string };

function AuthLegalFooter() {
  return (
    <p className="auth-legal">
      <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a>
    </p>
  );
}

function PlatformMark({ platform }: { platform: (typeof platforms)[number] }) {
  // Tiny inline mark so we don't depend on main.tsx's internal PlatformIcon.
  const marks: Record<string, string> = { whatsapp: '◔', facebook: 'f', instagram: '◎', tiktok: '♪', youtube: '▶' };
  return (
    <span aria-label={labels[platform]} className={`platform ${platform}`}>
      {marks[platform]}
    </span>
  );
}

/* -------------------------------------------------------------------------- *
 * SignIn                                                                      *
 * -------------------------------------------------------------------------- */

export function SignIn() {
  const a = useApp();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [urlBanner, setUrlBanner] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [resetCooldownUntil, setResetCooldownUntil] = useState(0);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [oauthPending, setOauthPending] = useState<'' | 'google' | 'facebook'>('');
  const busyRef = useRef(false);
  const lastEmailRef = useRef('');

  const {
    register,
    handleSubmit,
    formState: { errors },
    getValues,
    setFocus,
    reset,
  } = useForm<SignFormValues>({
    resolver: zodResolver(mode === 'signup' ? signUpSchema : signInSchema) as any,
    mode: 'onSubmit',
  });

  useEffect(() => {
    const msg = parseAuthUrlError();
    if (msg) setUrlBanner(msg);
  }, []);

  // Clear transient feedback when the user toggles sign-in / sign-up.
  useEffect(() => {
    setError('');
    setSuccess('');
    setUnconfirmed(false);
  }, [mode]);

  async function onSubmit(values: SignFormValues) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setSuccess('');
    setUnconfirmed(false);
    const email = values.email.trim();
    try {
      if (mode === 'signin') {
        await signIn(email, values.password);
        // AppProvider's onAuthStateChange picks it up from here.
      } else {
        const result = await signUp(email, values.password, values.fullName);
        if (result.needsConfirmation || result.fakeSuccess) {
          // Neutral copy for both real pending-confirmation and "address already
          // exists" so we don't enumerate accounts.
          setSuccess('If this email can be registered, we sent a confirmation link. Already have an account? Sign in.');
        }
        // Otherwise AppProvider will pick up the fresh session.
      }
    } catch (e) {
      const msg = (e as Error).message || 'Something went wrong. Please try again.';
      setError(msg);
      if (/confirm your email/i.test(msg)) {
        setUnconfirmed(true);
        lastEmailRef.current = email;
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function onInvalid() {
    // Focus the first invalid field in DOM order.
    const order: (keyof SignFormValues)[] =
      mode === 'signup' ? ['email', 'fullName', 'password'] : ['email', 'password'];
    for (const key of order) {
      if ((errors as any)[key]) {
        try { setFocus(key); } catch { /* field may not be registered yet */ }
        return;
      }
    }
  }

  async function handleResend() {
    const email = lastEmailRef.current || (getValues('email') || '').trim();
    if (!email) {
      setError('Enter your email first to resend confirmation.');
      try { setFocus('email'); } catch {}
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await resendSignup(email);
      setSuccess("We've sent a new confirmation email.");
      setUnconfirmed(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleResetPassword() {
    const raw = (getValues('email') || '').trim();
    const parsed = emailSchema.safeParse(raw);
    if (!parsed.success) {
      setError('Enter a valid email address to reset.');
      try { setFocus('email'); } catch {}
      return;
    }
    const now = Date.now();
    if (now < resetCooldownUntil) {
      const secs = Math.ceil((resetCooldownUntil - now) / 1000);
      setError(`Please wait ${secs} seconds before requesting another email.`);
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await resetPassword(raw);
      // Neutral: never confirm whether the account exists.
      setSuccess("If an account exists for that email, we've sent a reset link.");
      setResetCooldownUntil(Date.now() + 30_000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleOAuth(provider: 'google' | 'facebook') {
    setError('');
    setSuccess('');
    setOauthPending(provider);
    setBusy(true);
    try {
      if (provider === 'google') await googleSignIn();
      else await facebookSignIn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      // The redirect usually leaves the page before this runs, but reset in
      // case the provider throws synchronously.
      setBusy(false);
      setOauthPending('');
    }
  }

  function toggleMode() {
    const next = mode === 'signin' ? 'signup' : 'signin';
    setMode(next);
    reset({ email: getValues('email') || '', password: '', fullName: '' });
  }

  return (
    <div className="auth-page">
      <div className="auth-story">
        <Brand />
        <h1>
          A little less switching.
          <br />A lot more connection.
        </h1>
        <p>One thoughtful workspace for your messages, comments, and the people behind them.</p>
        <div className="auth-preview" aria-hidden="true">
          <div className="auth-preview-head">
            <PlatformMark platform="whatsapp" />
            <strong>Unified inbox</strong>
            <span>Live</span>
          </div>
          <div className="auth-preview-bubbles">
            <p className="inbound">Hi — can you help with my order?</p>
            <p className="outbound">Of course. I have it open now.</p>
            <p className="inbound">Perfect, thank you!</p>
          </div>
        </div>
        <div className="platform-row">
          {platforms.map((p) => (
            <PlatformMark key={p} platform={p} />
          ))}
        </div>
        <small>OmniConnect · Multi-tenant social inbox</small>
      </div>
      <main className="auth-form">
        <h2>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h2>
        <p>{mode === 'signup' ? 'Set up your workspace in a couple of minutes.' : 'Your conversations are waiting for you.'}</p>

        {urlBanner && (
          <div className="notice error-banner" role="alert">
            {urlBanner}
          </div>
        )}
        {!liveReady && (
          <div className="notice">
            Live workspace setup is in progress. Explore the clearly labeled demo below.
          </div>
        )}

        <form onSubmit={handleSubmit(onSubmit, onInvalid)} noValidate>
          <label>
            Email address
            <input
              type="email"
              autoComplete="email"
              autoCapitalize="off"
              spellCheck={false}
              inputMode="email"
              placeholder="Enter Your Email"
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? 'email-err' : undefined}
              {...register('email')}
            />
          </label>
          {errors.email && (
            <small id="email-err" className="field-error" role="alert">
              {(errors.email.message as string) || 'Enter a valid email address.'}
            </small>
          )}

          {mode === 'signup' && (
            <>
              <label>
                <span>Full name <small>(optional)</small></span>
                <input
                  type="text"
                  autoComplete="name"
                  placeholder="Enter Your Full Name"
                  aria-invalid={!!errors.fullName}
                  aria-describedby={errors.fullName ? 'name-err' : undefined}
                  {...register('fullName')}
                />
              </label>
              {errors.fullName && (
                <small id="name-err" className="field-error" role="alert">
                  {(errors.fullName.message as string) || 'Enter your full name.'}
                </small>
              )}
            </>
          )}

          <label>
            Password
            <div className="password-field">
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                placeholder="Enter Your Password"
                aria-invalid={!!errors.password}
                aria-describedby={errors.password ? 'pw-err' : undefined}
                {...register('password')}
              />
              <button
                type="button"
                className="toggle-visibility"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </label>
          {errors.password && (
            <small id="pw-err" className="field-error" role="alert">
              {(errors.password.message as string) || 'Enter your password.'}
            </small>
          )}

          <button className="primary wide" disabled={!liveReady || busy} type="submit">
            {busy && !oauthPending
              ? 'Please wait…'
              : mode === 'signup'
                ? 'Create account'
                : 'Sign in'}
          </button>
        </form>

        <div className="auth-oauth">
          <button
            type="button"
            className="wide"
            disabled={!liveReady || busy}
            onClick={() => handleOAuth('facebook')}
          >
            <span className="auth-oauth-icon" aria-hidden="true">f</span>
            {oauthPending === 'facebook' ? 'Opening Facebook…' : 'Continue with Facebook'}
          </button>
          {GOOGLE_SIGN_IN_ENABLED && (
            <button
              type="button"
              className="wide"
              disabled={!liveReady || busy}
              onClick={() => handleOAuth('google')}
            >
              {oauthPending === 'google' ? 'Opening Google…' : 'Continue with Google'}
            </button>
          )}
        </div>

        <div className="inline">
          <button type="button" className="text-button" onClick={toggleMode}>
            {mode === 'signup' ? 'Already have an account?' : 'Create an account'}
          </button>
          <button
            type="button"
            className="text-button"
            disabled={!liveReady || busy}
            onClick={handleResetPassword}
          >
            Reset password
          </button>
        </div>

        {unconfirmed && (
          <div className="resend-row">
            <button type="button" disabled={busy} onClick={handleResend}>
              Resend confirmation email
            </button>
          </div>
        )}

        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {success && (
          <p role="status" className="success">
            {success}
          </p>
        )}

        <div className="divider">OR EXPLORE FIRST</div>
        <button className="wide demo-button" type="button" onClick={() => a.enterDemo(true)}>
          Open demo workspace <span>Synthetic data only</span>
        </button>

        <Footer />
        <AuthLegalFooter />
      </main>
    </div>
  );
}

/* -------------------------------------------------------------------------- *
 * PasswordRecovery                                                            *
 * -------------------------------------------------------------------------- */

export function PasswordRecovery({ onDone }: { onDone?: () => void }) {
  const a = useApp();
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors },
    setFocus,
  } = useForm<RecoveryFormValues>({
    resolver: zodResolver(recoverySchema),
    mode: 'onSubmit',
  });

  function finish() {
    if (onDone) onDone();
    else if (typeof a.setPasswordRecovery === 'function') a.setPasswordRecovery(false);
  }

  async function onSubmit(values: RecoveryFormValues) {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await updatePassword(values.password);
      // Strip the ?recovery=1 marker and any leftover hash fragments so a
      // refresh doesn't drop us back into this screen.
      try {
        history.replaceState(null, '', location.pathname + location.hash);
      } catch {
        /* history may be locked down in some embedded contexts */
      }
      if (typeof a.setPasswordRecovery === 'function') a.setPasswordRecovery(false);
      setSuccess("Password updated. You're all set.");
      setTimeout(finish, 900);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function onInvalid() {
    if (errors.password) { try { setFocus('password'); } catch {} return; }
    if (errors.confirm) { try { setFocus('confirm'); } catch {} }
  }

  async function handleCancel() {
    try {
      await signOut();
    } catch {
      /* local session is already cleared by signOut */
    }
    if (typeof a.setPasswordRecovery === 'function') a.setPasswordRecovery(false);
  }

  return (
    <div className="auth-stage">
    <div className="center-card">
      <Brand />
      <h1>Set a new password</h1>
      <p>Choose a password you haven't used before. We'll sign you back in afterwards.</p>
      <form onSubmit={handleSubmit(onSubmit, onInvalid)} noValidate>
        <label>
          New password
          <div className="password-field">
            <input
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Enter Your Password"
              aria-invalid={!!errors.password}
              aria-describedby={errors.password ? 'rec-pw-err' : undefined}
              {...register('password')}
            />
            <button
              type="button"
              className="toggle-visibility"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </label>
        {errors.password && (
          <small id="rec-pw-err" className="field-error" role="alert">
            {(errors.password.message as string) || 'Use at least 8 characters.'}
          </small>
        )}

        <label>
          Confirm password
          <input
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Enter Your Password"
            aria-invalid={!!errors.confirm}
            aria-describedby={errors.confirm ? 'rec-confirm-err' : undefined}
            {...register('confirm')}
          />
        </label>
        {errors.confirm && (
          <small id="rec-confirm-err" className="field-error" role="alert">
            {(errors.confirm.message as string) || "Passwords don't match."}
          </small>
        )}

        <button className="primary wide" disabled={busy} type="submit">
          {busy ? 'Saving…' : 'Save password'}
        </button>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {success && (
          <p role="status" className="success">
            {success}
          </p>
        )}
      </form>
      <button type="button" className="sign-out-button" onClick={handleCancel}>
        <LogOut size={16} />
        Cancel
      </button>
      <Footer />
      <AuthLegalFooter />
    </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- *
 * CreateWorkspace                                                             *
 * -------------------------------------------------------------------------- */

export function CreateWorkspace() {
  const a = useApp();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError('Workspace name must be at least 2 characters.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await call<{ id: string }>('createWorkspace', { name: trimmed });
      a.setWorkspaceId(r.id);
      // Advance the gate immediately: the fresh workspace won't appear until
      // memberships refetch.
      if (typeof a.refetchMemberships === 'function') a.refetchMemberships();
    } catch (e) {
      // Never prefer raw RPC/edge text — map to a safe sentence.
      setError(mapAuthError(e, 'signup') || 'Could not create workspace.');
    } finally {
      // P0 fix: always release the busy flag so the user can retry.
      setBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      await signOut();
    } catch (e) {
      setError(mapAuthError(e, 'signout'));
    }
  }

  return (
    <div className="auth-stage">
    <div className="center-card">
      <Brand />
      <h1>Make room for your team.</h1>
      <p>
        Create a workspace, or ask your administrator to add your signed-in email to an existing one.
      </p>
      <form onSubmit={handleSubmit} noValidate>
        <label>
          Workspace name
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError('');
            }}
            minLength={2}
            maxLength={80}
            placeholder="Enter Your Workspace Name"
            required
            aria-invalid={!!error}
          />
        </label>
        <button className="primary wide" disabled={busy || !name.trim()} type="submit">
          {busy ? 'Creating…' : 'Create workspace'}
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="button" className="sign-out-button" onClick={handleSignOut}>
        <LogOut size={16} />
        Sign out
      </button>
      <Footer />
      <AuthLegalFooter />
    </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- *
 * AuthLoading                                                                 *
 * -------------------------------------------------------------------------- */

export function AuthLoading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading auth-loading" role="status" aria-live="polite">
      <div className="auth-spinner" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

/* -------------------------------------------------------------------------- *
 * MembershipsErrorRetry                                                       *
 * -------------------------------------------------------------------------- */

export function MembershipsErrorRetry({
  error,
  onRetry,
  onSignOut,
}: {
  error: string;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  return (
    <div className="auth-stage">
    <div className="center-card">
      <Brand />
      <h1>We couldn't load your workspaces</h1>
      <p>{error || 'Something interrupted the request. Please try again.'}</p>
      <div className="inline" style={{ gap: 10, marginTop: 10 }}>
        <button type="button" className="primary" onClick={onRetry}>
          <RefreshCw size={16} />
          Retry
        </button>
        <button type="button" className="sign-out-button" onClick={onSignOut}>
          <LogOut size={16} />
          Sign out
        </button>
      </div>
      <Footer />
      <AuthLegalFooter />
    </div>
    </div>
  );
}
