/** The app's connection to its own server. The client itself is @military/client; this sets up how it signs in. */
import type { AuthSettings } from '@military/api';
import { type CallArgs, type Route, createClient } from '@military/client';

// The API's types are defined once, in @military/api; they are re-exported here for the app's components.
export type {
  AdminPerson, AdminWorkspace, ApprovalState, AuthSettings, BaselineState, Caveat, Comment, Impact, Me, Member, Notification,
  PlanObject, PlanOutput, PlanPerson, PlanStep, PlanSummary, PlanView, Related, Review, ReviewChanges, Revision, SessionInfo,
  Version, Waiting, Workspace,
} from '@military/api';
export { RequestError, routes } from '@military/client';
export { useLoad } from '@military/react';

const USER_KEY = 'military.dev-user';
export const devUser = {
  get: () => localStorage.getItem(USER_KEY),
  set: (subject: string) => localStorage.setItem(USER_KEY, subject),
};

/** How people sign in: development sign-in picks a user; single sign-on uses the session cookie. */
let authMode: AuthSettings['mode'] = 'dev';
export const setAuthMode = (mode: AuthSettings['mode']) => (authMode = mode);

/** Fires when the server says the session has ended, so the page can ask the person to sign in again. */
export const sessionEvents = new EventTarget();

export const client = createClient({
  credentials: () => (authMode === 'dev' ? { kind: 'dev', user: devUser.get } : { kind: 'cookie' }),
  onSignedOut: () => sessionEvents.dispatchEvent(new Event('ended')),
});

/** Sends a request to a route in the table from @military/api: `call(routes.object, { params: { id } })`. */
export const call = client.call;

/** Saves a file through the browser, since a plain link could not carry the sign-in header. */
export async function download<R extends Route>(route: R, ...input: CallArgs<R>): Promise<void> {
  const { blob, filename } = await client.download(route, ...input);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename ?? 'export';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
