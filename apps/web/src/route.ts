import { useCallback, useEffect, useState } from 'react';

/** Where someone is in the app. Kept in the address so Back, Forward and reloading work. */
export type Route =
  | { page: 'plans' }
  | { page: 'plan'; plan: string; step?: string | undefined; item?: string | undefined }
  | { page: 'browse'; item?: string | undefined }
  | { page: 'admin'; section: AdminSection; item?: string | undefined };

export const ADMIN_SECTIONS = ['people', 'workspaces', 'groups', 'caveats', 'types', 'audit'] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number];

export interface Location {
  workspace?: string | undefined;
  route: Route;
}

const ID = /^[0-9a-f-]{36}$/;
const KEY = /^[a-z][a-z0-9_]{0,62}$/;

export function parse(hash: string): Location {
  const [workspace, page, ...rest] = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const id = (s: string | undefined) => (s && (ID.test(s) || s === 'new') ? s : undefined);
  // Administration belongs to no workspace: #/admin/<section>/<id>.
  if (workspace === 'admin') {
    const section = ADMIN_SECTIONS.find((s) => s === page) ?? 'people';
    return { route: { page: 'admin', section, item: rest[0] && ID.test(rest[0]) ? rest[0] : undefined } };
  }
  const ws = workspace && ID.test(workspace) ? workspace : undefined;
  if (page === 'browse') return { workspace: ws, route: { page: 'browse', item: id(rest[0]) } };
  if (page === 'plans' && rest[0] && ID.test(rest[0])) {
    const step = rest[1] && KEY.test(rest[1]) ? rest[1] : undefined;
    return { workspace: ws, route: { page: 'plan', plan: rest[0], step, item: rest[2] === 'items' ? id(rest[3]) : undefined } };
  }
  return { workspace: ws, route: { page: 'plans' } };
}

export function format(workspace: string, route: Route): string {
  if (route.page === 'admin') return `#/admin/${route.section}${route.item ? `/${route.item}` : ''}`;
  const base = `#/${workspace}`;
  if (route.page === 'browse') return `${base}/browse${route.item ? `/${route.item}` : ''}`;
  if (route.page === 'plan') {
    // An item opened from outside the plan, such as from the inbox, waits for the plan to name its step.
    const step = route.step ?? (route.item ? '_' : '');
    return `${base}/plans/${route.plan}${step ? `/${step}` : ''}${step && route.item ? `/items/${route.item}` : ''}`;
  }
  return `${base}/plans`;
}

export function useLocation(): [Location, (workspace: string, route: Route, replace?: boolean) => void] {
  const [location, setLocation] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const changed = () => setLocation(parse(window.location.hash));
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const go = useCallback((workspace: string, route: Route, replace = false) => {
    const hash = format(workspace, route);
    if (hash !== window.location.hash) {
      if (replace) history.replaceState(null, '', hash);
      else history.pushState(null, '', hash);
    }
    setLocation(parse(hash));
    window.scrollTo(0, 0);
  }, []);
  return [location, go];
}
