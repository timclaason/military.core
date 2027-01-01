import type { UserName } from '@military/api';
import type { Marking, ObjectType, Vocabulary } from '@military/domain';
import { type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { AdminPage, adminRights } from './Admin.tsx';
import { AccountMenu, SessionEnded, SessionKeeper, SignInPage, takeSignInMessage } from './Account.tsx';
import {
  type AuthSettings, type Me, type PlanObject, type SessionInfo, type Workspace,
  RequestError, client, devUser, request, sessionEvents, setAuthMode, useLoad,
} from './api.ts';
import { CreateObject, Detail } from './Detail.tsx';
import { Inbox } from './Inbox.tsx';
import { PlanHome, PlansPage } from './Plans.tsx';
import { type AdminSection, type Route, useLocation } from './route.ts';
import { LiveClient, loadVocabulary } from '@military/client';
import { Banner, Mark, MilitaryProvider, type Plan, PlanContext, UnitSymbol, useLive, useVocabulary } from '@military/react';

const PAGE = 500;

export function App() {
  const settings = useLoad(() => request<AuthSettings>('GET', '/auth/config'), []);
  if (settings.error) return <main className="notice" role="alert">Cannot reach the API: {settings.error}</main>;
  if (!settings.data) return <main className="notice">Loading…</main>;
  setAuthMode(settings.data.mode);
  return settings.data.mode === 'dev' ? <DevApp /> : <SignedInApp notice={settings.data.notice} />;
}

/** Single sign-on: the session cookie identifies the person. */
function SignedInApp({ notice }: { notice: string | null }) {
  const [message] = useState(takeSignInMessage);
  const [ended, setEnded] = useState(false);
  const [session, setSession] = useState<SessionInfo>();
  useEffect(() => {
    const end = () => setEnded(true);
    sessionEvents.addEventListener('ended', end);
    return () => sessionEvents.removeEventListener('ended', end);
  }, []);
  const me = useLoad(async () => {
    try {
      const found = await request<Me>('GET', '/me');
      setSession(await request<SessionInfo>('GET', '/session'));
      return found;
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) return null;
      throw error;
    }
  }, []);
  if (me.error) return <main className="notice" role="alert">Cannot reach the API: {me.error}</main>;
  if (me.data === undefined) return <main className="notice">Loading…</main>;
  if (me.data === null) return <SignInPage notice={notice} message={message} />;
  return (
    <>
      {/* Kept on screen but out of reach when the session ends, so saved work stays visible and nothing more is typed. */}
      <div className="app-frame" inert={ended || undefined}>
        <Session key={me.data.id} switcher={<AccountMenu me={me.data} session={session} />} />
      </div>
      {session && !ended && <SessionKeeper initial={session} onInfo={setSession} />}
      {ended && <SessionEnded notice={notice} />}
    </>
  );
}

function DevApp() {
  const users = useLoad(() => request<UserName[]>('GET', '/dev/users'), []);
  const [subject, setSubject] = useState(devUser.get());
  if (users.error) return <main className="notice" role="alert">Cannot reach the API: {users.error}</main>;
  if (!users.data) return <main className="notice">Loading…</main>;
  if (users.data.length === 0) {
    return <main className="notice">No users yet. Stop the server, run <code>npm run seed</code>, then start it again.</main>;
  }
  const current = users.data.find((u) => u.subject === subject)?.subject ?? users.data[0]!.subject;
  devUser.set(current);
  const switcher = (
    <>
      <label>
        Signed in as{' '}
        <select value={current} onChange={(e) => { devUser.set(e.target.value); setSubject(e.target.value); }}>
          {users.data.map((u) => <option key={u.subject} value={u.subject}>{u.displayName}</option>)}
        </select>
      </label>
      <span className="dev-warning" role="note">Development sign-in: anyone can act as anyone</span>
    </>
  );
  // The key discards everything the previous user could see.
  return <Session key={current} switcher={switcher} />;
}

function Session({ switcher }: { switcher: ReactNode }) {
  // Levels, types and processes are the server's; nothing is shown until they are known.
  const vocabulary = useLoad(() => loadVocabulary(client), []);
  if (vocabulary.error) return <main className="notice" role="alert">Cannot load the server's terms: {vocabulary.error}</main>;
  if (!vocabulary.data) return <main className="notice">Loading…</main>;
  return <SessionView switcher={switcher} vocabulary={vocabulary.data} />;
}

function SessionView({ switcher, vocabulary }: { switcher: ReactNode; vocabulary: Vocabulary }) {
  const session = useLoad(
    async () => ({ me: await request<Me>('GET', '/me'), workspaces: await request<Workspace[]>('GET', '/workspaces') }),
    [],
  );
  const [location, go] = useLocation();
  const [pageMarking, setMarking] = useState(vocabulary.lowestMarking);
  const [notices, setNotices] = useState<Marking[]>([]);
  const [live] = useState(() => new LiveClient({ client }));
  useEffect(() => {
    live.start();
    // Closing the tab would lose edits the server has not stored yet, so the browser asks first.
    const warn = (event: BeforeUnloadEvent) => live.unsaved && event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      live.stop();
    };
  }, [live]);
  const marking = vocabulary.combineMarkings([pageMarking, ...notices]);
  const list = session.data?.workspaces ?? [];
  const workspace = list.find((w) => w.id === location.workspace) ?? list.find((w) => w.kind === 'exercise') ?? list[0];
  // An address without a workspace keeps its page in the default workspace; one for another workspace does not.
  const route = !location.workspace || workspace?.id === location.workspace ? location.route : ({ page: 'plans' } as const);
  const admin = route.page === 'admin' ? route : undefined;
  // Puts the workspace in the address, so the first Back press does not leave a blank page.
  useEffect(() => {
    if (!admin && workspace && workspace.id !== location.workspace) go(workspace.id, route, true);
  }, [admin, workspace, location.workspace, route, go]);
  // Administration shows no planning content, so the banner carries only what notices carry.
  useEffect(() => {
    if (admin) setMarking(vocabulary.lowestMarking);
  }, [admin, vocabulary]);
  const rights = session.data && adminRights(session.data.me, list);
  const administers = rights && (rights.people || rights.workspaces || rights.caveats);
  const goAdmin = useCallback(
    (section: AdminSection, item?: string, replace?: boolean) => go('', { page: 'admin', section, item }, replace),
    [go],
  );

  return (
    <MilitaryProvider client={client} vocabulary={vocabulary} live={live}>
      <Banner marking={marking} />
      <header className="top">
        <h1>military.core</h1>
        {workspace && (
          <label>
            Workspace{' '}
            <select value={workspace.id} onChange={(e) => go(e.target.value, { page: 'plans' })}>
              {list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
        )}
        {administers && (
          <button type="button" aria-current={admin ? 'page' : undefined} onClick={() => goAdmin('people')}>Administration</button>
        )}
        <Inbox
          onItems={setNotices}
          onOpen={(workspaceId, id, plan) => go(workspaceId, plan ? { page: 'plan', plan, item: id } : { page: 'browse', item: id })}
        />
        {switcher}
      </header>
      {session.error && <p className="error notice" role="alert">{session.error}</p>}
      {session.data && rights && admin && (
        <AdminPage
          me={session.data.me}
          rights={rights}
          section={admin.section}
          item={admin.item}
          go={goAdmin}
          onWorkspacesChanged={session.reload}
        />
      )}
      {session.data && !admin && !workspace && (
        administers ? (
          <main className="notice">
            <h2>You are not in any workspace yet</h2>
            <p>Open <button type="button" className="link" onClick={() => goAdmin(rights.workspaces ? 'workspaces' : 'people')}>Administration</button> to set up workspaces and people.</p>
          </main>
        ) : (
          <main className="notice">
            <h2>Your account is set up, but you have no access yet</h2>
            <p>An administrator needs to add you to a workspace. Give them this ID:</p>
            <p><code className="user-id">{session.data.me.subject}</code></p>
          </main>
        )
      )}
      {session.data && route.page !== 'admin' && workspace && (
        <Workbench
          key={workspace.id}
          me={session.data.me}
          workspace={workspace}
          route={route}
          go={(next, replace) => go(workspace.id, next, replace)}
          onMarking={setMarking}
        />
      )}
      <Banner marking={marking} />
    </MilitaryProvider>
  );
}

function Workbench({ me, workspace, route, go, onMarking }: {
  me: Me;
  workspace: Workspace;
  route: Exclude<Route, { page: 'admin' }>;
  go: (route: Route, replace?: boolean) => void;
  onMarking: (m: Marking) => void;
}) {
  const [query, setQuery] = useState('');
  const q = useDeferredValue(query.trim());
  const selected = route.page === 'browse' ? route.item : undefined;
  const setSelected = useCallback(
    (id: string | undefined) => {
      if (route.page === 'plan') go({ ...route, item: id });
      else go({ page: 'browse', item: id });
    },
    [route, go],
  );
  // The marking of what the open page shows beyond the workspace list.
  const vocabulary = useVocabulary();
  const [detail, setDetail] = useState(vocabulary.lowestMarking);
  const routeKey = JSON.stringify(route);
  useEffect(() => setDetail(vocabulary.lowestMarking), [routeKey, vocabulary]);
  const types = useLoad(() => request<ObjectType[]>('GET', `/workspaces/${workspace.id}/types`), [workspace.id]);
  const all = useLoad(() => request<PlanObject[]>('GET', `/objects?workspaceId=${workspace.id}&limit=${PAGE}`), [workspace.id]);
  const found = useLoad(
    async () =>
      q ? request<PlanObject[]>('GET', `/objects?workspaceId=${workspace.id}&limit=${PAGE}&q=${encodeURIComponent(q)}`) : null,
    [workspace.id, q],
  );

  // Items outside the loaded list, such as ones in another workspace. `null` means not visible.
  const [extra, setExtra] = useState<Map<string, PlanObject | null>>(new Map());
  const want = useCallback((ids: string[]) => {
    for (const id of ids) {
      request<PlanObject>('GET', `/objects/${id}`).then(
        (o) => setExtra((m) => new Map(m).set(id, o)),
        () => setExtra((m) => new Map(m).set(id, null)),
      );
    }
  }, []);
  const live = useLive();
  const { reload: reloadAll } = all;
  const { reload: reloadFound } = found;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = live.subscribe((event) => {
      if (event.t !== 'changed') return;
      // Changes often come in bursts.
      timer ??= setTimeout(() => {
        timer = undefined;
        reloadAll();
        reloadFound();
        setExtra(new Map());
      }, 150);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [live, reloadAll, reloadFound]);

  const objects = useMemo(() => all.data ?? [], [all.data]);
  const typeList = types.data;
  const plan = useMemo<Plan>(() => {
    const byId = new Map(objects.map((o) => [o.id, o]));
    return { types: typeList ?? [], objects, want, select: setSelected, find: (id) => byId.get(id) ?? extra.get(id) };
  }, [objects, typeList, extra, want, setSelected]);
  const visible = q ? (found.data ?? []) : objects;
  const page = vocabulary.combineMarkings([...objects.map((o) => o.marking), ...[...extra.values()].flatMap((o) => (o ? [o.marking] : [])), detail]);
  const pageKey = JSON.stringify(page);
  useEffect(() => onMarking(JSON.parse(pageKey) as Marking), [pageKey, onMarking]);

  const error = types.error ?? all.error ?? found.error;
  if (error && !(types.data && all.data)) return <p className="error notice" role="alert">{error}</p>;
  if (!types.data || !all.data) return <main className="notice">Loading…</main>;
  const reload = () => { all.reload(); found.reload(); };
  const shared = { me, workspace, types: types.data, objects, onSelect: setSelected, onChanged: reload };

  const tabs = (
    <nav aria-label="Workspace" className="tabs">
      <button type="button" aria-current={route.page !== 'browse' ? 'page' : undefined} onClick={() => go({ page: 'plans' })}>Plans</button>
      <button type="button" aria-current={route.page === 'browse' ? 'page' : undefined} onClick={() => go({ page: 'browse' })}>Browse</button>
    </nav>
  );
  if (route.page !== 'browse') {
    return (
      <PlanContext value={plan}>
        {tabs}
        <main className="single">
          {route.page === 'plans' ? (
            <PlansPage
              me={me}
              workspace={workspace}
              types={types.data}
              count={objects.length}
              onOpen={(id) => go({ page: 'plan', plan: id })}
              onBrowse={() => go({ page: 'browse' })}
            />
          ) : (
            <PlanHome
              key={route.plan}
              {...shared}
              planId={route.plan}
              step={route.step}
              item={route.item}
              go={go}
              onMarking={setDetail}
            />
          )}
        </main>
      </PlanContext>
    );
  }

  return (
    <>
    {tabs}
    <main className="workbench">
      <nav aria-label="Plan items">
        <div className="tools">
          <input type="search" aria-label="Search items" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
          {workspace.role !== 'viewer' && <button className="primary" onClick={() => setSelected('new')}>New item</button>}
        </div>
        {error && <p className="error" role="alert">Could not refresh: {error}</p>}
        {visible.length === 0 && <p className="muted">{q ? 'No matches.' : 'Nothing here yet.'}</p>}
        {objects.length === PAGE && <p className="muted">Showing the first {PAGE} items. Search to find others.</p>}
        {types.data.map((type) => {
          const items = visible.filter((o) => o.type === type.key);
          return items.length > 0 && (
            <section key={type.key}>
              <h2>{type.label}</h2>
              <ul>
                {items.map((o) => (
                  <li key={o.id}>
                    <button className="item" aria-current={o.id === selected} onClick={() => setSelected(o.id)}>
                      <UnitSymbol code={o.data.sidc} />
                      <span>{o.title}</span>
                      <Mark marking={o.marking} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </nav>
      <div className="detail">
        {!selected && <p className="muted">Select an item to see its details and what depends on it.</p>}
        {selected === 'new' && <CreateObject {...shared} />}
        {selected && selected !== 'new' && (
          <PlanContext value={plan}>
            <Detail key={selected} {...shared} id={selected} onMarking={setDetail} onClose={() => setSelected(undefined)} />
          </PlanContext>
        )}
      </div>
    </main>
    </>
  );
}
