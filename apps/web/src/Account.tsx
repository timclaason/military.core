/** Signing in, the account menu, and keeping a session open while someone is using the app. */
import { formatMarking } from '@military/domain';
import { useEffect, useRef, useState } from 'react';
import { type Me, type SessionInfo, request, sessionEvents } from './api.ts';

const MESSAGES: Record<string, string> = {
  signed_out: 'You have signed out.',
  ended: 'Your session has ended. Sign in again to continue.',
  failed: 'Sign-in did not complete. Try again, or ask your administrator if it keeps failing.',
  disabled: 'Your account is disabled. Ask your administrator.',
  notice: 'Accept the notice to sign in.',
};

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Reads and removes the sign-in outcome the server put in the address, so a reload does not show it again. */
export function takeSignInMessage(): string | undefined {
  const url = new URL(location.href);
  const code = url.searchParams.get('signin');
  if (!code) return undefined;
  url.searchParams.delete('signin');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  return MESSAGES[code] ?? MESSAGES.failed;
}

export function SignInPage({ notice, message }: { notice: string | null; message?: string | undefined }) {
  const [accepted, setAccepted] = useState(false);
  const returnTo = location.pathname + location.hash;
  const href = `/auth/login?returnTo=${encodeURIComponent(returnTo)}${notice ? '&accept=1' : ''}`;
  return (
    <main className="sign-in" aria-labelledby="sign-in-title">
      <h1 id="sign-in-title">military.core</h1>
      {message && <p role="status" className="sign-in-message">{message}</p>}
      {notice && (
        <section className="sign-in-notice" aria-label="Notice">
          <p className="sign-in-notice-text">{notice}</p>
          <label>
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> I have read and accept this notice
          </label>
        </section>
      )}
      {notice && !accepted
        ? <button type="button" className="primary" disabled>Sign in</button>
        : <a className="button primary" href={href}>Sign in</a>}
    </main>
  );
}

/** Shown over the app when the session ends, so nothing more is typed and what was saved stays on screen. */
export function SessionEnded({ notice }: { notice: string | null }) {
  const button = useRef<HTMLDivElement>(null);
  useEffect(() => button.current?.querySelector<HTMLElement>('a, button')?.focus(), []);
  return (
    <div className="session-ended" role="alertdialog" aria-modal="true" aria-labelledby="sign-in-title" ref={button}>
      <SignInPage notice={notice} message={MESSAGES.ended} />
    </div>
  );
}

export async function signOut(): Promise<void> {
  const { redirect } = await request<{ redirect: string }>('POST', '/auth/logout');
  location.assign(redirect);
}

export function AccountMenu({ me, session }: { me: Me; session: SessionInfo | undefined }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="account">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{me.displayName}</button>
      {open && (
        <div className="account-panel" role="region" aria-label="Your account">
          <p><strong>{me.displayName}</strong></p>
          <p>Access: {formatMarking(me)}</p>
          <p className="muted">
            {session?.previousSignInAt ? `Last signed in ${when(session.previousSignInAt)}` : 'This is your first sign-in.'}
          </p>
          <button type="button" onClick={() => void signOut().catch((e: Error) => setError(e.message))}>Sign out</button>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}

/** How long before the idle limit the warning appears. */
const WARN_MS = 2 * 60_000;
/** Activity is reported at most this often. */
const PING_MS = 60_000;

/**
 * Keeps the session open while the person is typing or clicking, and warns before it ends. Background refreshes do
 * not count, so a page left open still times out.
 */
export function SessionKeeper({ initial, onInfo }: { initial: SessionInfo; onInfo: (info: SessionInfo) => void }) {
  const [info, setInfo] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const lastPing = useRef(Date.now());
  const update = (next: SessionInfo) => {
    setInfo(next);
    onInfo(next);
  };
  const ping = () => {
    lastPing.current = Date.now();
    void request<SessionInfo>('POST', '/session/activity').then(update, () => {});
  };
  useEffect(() => {
    const active = () => { if (Date.now() - lastPing.current > PING_MS) ping(); };
    window.addEventListener('keydown', active, true);
    window.addEventListener('pointerdown', active, true);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.removeEventListener('keydown', active, true);
      window.removeEventListener('pointerdown', active, true);
      clearInterval(timer);
    };
  });

  const idleLeft = info.idleExpiresAt ? new Date(info.idleExpiresAt).getTime() - now : Infinity;
  const hardLeft = info.expiresAt ? new Date(info.expiresAt).getTime() - now : Infinity;
  const left = Math.min(idleLeft, hardLeft);
  // Changes made by the person also keep the session open, so the server is asked before warning.
  const checked = useRef(0);
  useEffect(() => {
    if (left > WARN_MS || now - checked.current < 30_000) return;
    checked.current = now;
    void request<SessionInfo>('GET', '/session').then(update, () => {});
  });
  useEffect(() => {
    if (left <= 0) sessionEvents.dispatchEvent(new Event('ended'));
  }, [left]);
  if (left > WARN_MS || left <= 0) return null;
  const seconds = Math.ceil(left / 1000);
  const text = seconds > 60 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
  const atLimit = hardLeft <= idleLeft;
  return (
    <div className="session-warning" role="alertdialog" aria-labelledby="session-warning-text">
      <p id="session-warning-text">
        {atLimit
          ? `Your session reaches its time limit in ${text}. Sign in again afterwards to continue.`
          : `You will be signed out in ${text} because there has been no activity.`}
      </p>
      {!atLimit && <button type="button" className="primary" onClick={ping}>Stay signed in</button>}
    </div>
  );
}
