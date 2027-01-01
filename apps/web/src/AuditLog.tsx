import type { AuditEvent, AuditPage, AuditVerification, UserName } from '@military/api';
import { useDeferredValue, useEffect, useState } from 'react';
import { type AdminWorkspace, type Me, request, useLoad } from './api.ts';

interface Filters {
  workspaceId: string;
  person: { subject: string; displayName: string } | undefined;
  action: string;
  from: string;
  to: string;
}

const PAGE = 100;
const NO_FILTERS: Filters = { workspaceId: '', person: undefined, action: '', from: '', to: '' };

/** Plain words for the actions the server records. Others are shown as recorded. */
const ACTIONS: Record<string, string> = {
  'access.denied': 'Access refused',
  'artifact.exported': 'Exported',
  'artifact.references_changed': 'References changed',
  'artifact.version_restored': 'Version restored',
  'artifact.version_saved': 'Version saved',
  'auth.notice_accepted': 'Sign-in notice accepted',
  'auth.refused': 'Sign-in refused',
  'auth.signed_in': 'Signed in',
  'auth.signed_out': 'Signed out',
  'caveat.added': 'Caveat added',
  'caveat.removed': 'Caveat removed',
  'comment.added': 'Comment added',
  'comment.reopened': 'Comment reopened',
  'comment.resolved': 'Comment resolved',
  'decision.recorded': 'Decision recorded',
  'member.removed': 'Member removed',
  'member.set': 'Member role set',
  'object.created': 'Item created',
  'object.deleted': 'Item deleted',
  'plan.action_run': 'Plan step action run',
  'plan.item_added': 'Item added to plan',
  'plan.item_removed': 'Item removed from plan',
  'plan.role_set': 'Plan role set',
  'plan.step_status': 'Plan step status set',
  'process.saved': 'Planning process saved',
  'relationship.created': 'Link added',
  'relationship.removed': 'Link removed',
  'review.opinion': 'Review opinion',
  'review.submitted': 'Submitted for review',
  'session.ended': 'Session ended',
  'session.ended_by_admin': 'Sessions ended by an administrator',
  'type.saved': 'Type saved',
  'user.clearance_changed': 'Clearance changed',
  'user.disabled': 'Person disabled',
  'user.enabled': 'Person enabled',
  'user.roles_changed': 'Roles changed',
  'workspace.created': 'Workspace created',
  'workspace.settings': 'Workspace settings changed',
};
const actionLabel = (action: string) => ACTIONS[action] ?? action;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A date picked in the browser's time zone, as the instant the day starts. */
const startOf = (date: string, days = 0) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y!, m! - 1, d! + days).toISOString();
};

function query(filters: Filters, before?: number) {
  const params = new URLSearchParams({ limit: String(PAGE) });
  if (filters.workspaceId) params.set('workspaceId', filters.workspaceId);
  if (filters.person) params.set('person', filters.person.subject);
  if (filters.action) params.set('action', filters.action);
  if (filters.from) params.set('from', startOf(filters.from));
  // The "to" day is included.
  if (filters.to) params.set('to', startOf(filters.to, 1));
  if (before !== undefined) params.set('before', String(before));
  return `/admin/audit?${params}`;
}

export function AuditPage({ me }: { me: Me }) {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const workspaces = useLoad(() => request<AdminWorkspace[]>('GET', '/admin/workspaces'), []);
  const actions = useLoad(() => request<string[]>('GET', '/admin/audit/actions'), []);
  const readable = (workspaces.data ?? []).filter((w) => me.isSystemAdmin || w.role === 'admin');
  const [page, setPage] = useState<AuditPage>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const key = JSON.stringify(filters);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(undefined);
    request<AuditPage>('GET', query(filters)).then(
      (found) => {
        if (!current) return;
        setPage(found);
        setMore(found.events.length === PAGE);
      },
      (e: Error) => current && setError(e.message),
    ).finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
    // The key stands for the filters.
  }, [key]);

  const older = async () => {
    if (!page) return;
    setLoading(true);
    try {
      const found = await request<AuditPage>('GET', query(filters, page.events.at(-1)?.id));
      setPage({
        events: [...page.events, ...found.events],
        titles: { ...page.titles, ...found.titles },
        people: { ...page.people, ...found.people },
      });
      setMore(found.events.length === PAGE);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const filtered = key !== JSON.stringify(NO_FILTERS);

  return (
    <div className="page-wide audit">
      <div className="page-head">
        <h2>Audit log</h2>
        <span className="muted">
          {me.isSystemAdmin ? 'Every event in this deployment.' : 'Events in the workspaces you administer.'} Titles are shown only for items you can see.
        </span>
      </div>
      {me.isSystemAdmin && <ChainCheck />}
      <form className="audit-filters" aria-label="Filters" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label htmlFor="audit-workspace">Workspace</label>
          <select id="audit-workspace" value={filters.workspaceId} onChange={(e) => setFilters({ ...filters, workspaceId: e.target.value })}>
            <option value="">{me.isSystemAdmin ? 'All, including sign-ins and access' : 'All of yours'}</option>
            {readable.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </div>
        <PersonFilter value={filters.person} onChange={(person) => setFilters({ ...filters, person })} />
        <div className="field">
          <label htmlFor="audit-action">Action</label>
          <select id="audit-action" value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })}>
            <option value="">Any</option>
            {(actions.data ?? []).map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="audit-from">From</label>
          <input id="audit-from" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="audit-to">To</label>
          <input id="audit-to" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
        </div>
        {filtered && <button type="button" className="link audit-clear" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>}
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {!page ? <p>Loading…</p> : page.events.length === 0 ? <p className="muted">No events match.</p> : (
        <div className="audit-scroll">
          <table className="audit-table">
            <thead>
              <tr><th scope="col">Event</th><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">What</th><th scope="col">Workspace</th><th scope="col">Details</th></tr>
            </thead>
            <tbody>
              {page.events.map((e) => (
                <tr key={e.id}>
                  <td className="muted">#{e.id}</td>
                  <td><time dateTime={e.at}>{new Date(e.at).toLocaleString()}</time></td>
                  <td>{e.actor ? <>{e.actor.displayName}<span className="admin-sub">{e.actor.subject}</span></> : <span className="muted">System</span>}</td>
                  <td>{actionLabel(e.action)}<span className="admin-sub">{e.action}</span></td>
                  <td><Target event={e} page={page} /></td>
                  <td>{e.workspace?.name ?? <span className="muted">None</span>}</td>
                  <td><Details detail={e.detail} page={page} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more && <p><button type="button" disabled={loading} onClick={() => void older()}>Load older events</button></p>}
    </div>
  );
}

/** What the event was about: an item's title when the reader can see it, otherwise its ID. */
function Target({ event, page }: { event: AuditEvent; page: AuditPage }) {
  const { resourceType: type, resourceId: id } = event;
  if (type === 'user') return <>{page.people[id] ?? <code>{id}</code>}<span className="admin-sub">person</span></>;
  if (type === 'workspace') return <span className="muted">This workspace</span>;
  const item = page.titles[id];
  if (item) return <>{item.title}<span className="admin-sub">{type}</span></>;
  return (
    <>
      <code className="audit-id">{ID.test(id) ? id.slice(0, 8) : id}</code>
      <span className="admin-sub">{type}{ID.test(id) && ' · not shown to you, or deleted'}</span>
    </>
  );
}

/** The recorded detail, with IDs of people and items the reader can see named. */
function Details({ detail, page }: { detail: Record<string, unknown>; page: AuditPage }) {
  const entries = Object.entries(detail);
  if (entries.length === 0) return null;
  const show = (value: unknown): string => {
    if (typeof value === 'string') return (ID.test(value) && (page.titles[value]?.title ?? page.people[value])) || value;
    if (value && typeof value === 'object' && 'level' in value) {
      const m = value as { level: string; caveats?: string[] };
      return [m.level, ...(m.caveats ?? [])].join('//');
    }
    return JSON.stringify(value);
  };
  return (
    <dl className="audit-detail">
      {entries.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{show(v)}</dd></div>
      ))}
    </dl>
  );
}

function PersonFilter({ value, onChange }: { value: Filters['person']; onChange: (p: Filters['person']) => void }) {
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const found = useLoad(
    () => (q.length >= 2 ? request<UserName[]>('GET', `/directory?q=${encodeURIComponent(q)}&includeDisabled=true`) : Promise.resolve([])),
    [q],
  );
  if (value) {
    return (
      <div className="field">
        <span className="audit-label">Person</span>
        <p className="audit-picked">
          {value.displayName}{' '}
          <button type="button" className="link" aria-label={`Clear person ${value.displayName}`} onClick={() => onChange(undefined)}>Clear</button>
        </p>
      </div>
    );
  }
  return (
    <div className="field audit-person">
      <label htmlFor="audit-person">Person <span className="muted">(did it, or had it done)</span></label>
      <input id="audit-person" type="search" placeholder="Name, ID or email" value={text} onChange={(e) => setText(e.target.value)} />
      {q.length >= 2 && found.data && found.data.length > 0 && (
        <ul className="admin-matches audit-matches" aria-label="Matching people">
          {found.data.map((p) => (
            <li key={p.subject}>
              <button type="button" className="item" onClick={() => { onChange(p); setText(''); }}>
                <span>{p.displayName}<span className="admin-sub">{p.subject}</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Recomputes the hash chain. A system administrator's check of the whole log. */
function ChainCheck() {
  const [result, setResult] = useState<{ ok: boolean; checked: number; firstBadId?: string; at: Date }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setResult({ ...(await request<AuditVerification>('GET', '/audit/verify')), at: new Date() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={`panel audit-chain${result ? (result.ok ? ' audit-ok' : ' audit-broken') : ''}`} aria-labelledby="chain-heading">
      <h3 id="chain-heading">Chain check</h3>
      <p className="muted">
        Each event carries a hash of the one before it. The check recomputes every hash, so it finds events that were changed or removed from the middle. It cannot tell if the newest events were removed.
      </p>
      {result && (
        <p role="status" className="audit-result">
          {result.ok
            ? `Intact: all ${result.checked.toLocaleString()} events checked, ${result.at.toLocaleTimeString()}.`
            : `Broken at event #${result.firstBadId}: it was changed, or the event just before it was removed. The ${result.checked.toLocaleString()} events before it are intact.`}
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : result ? 'Check again' : 'Check the chain'}</button>
    </section>
  );
}
