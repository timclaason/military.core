import { type Level, type WorkspaceRole, WORKSPACE_ROLES } from '@military/domain';
import { type FormEvent, type ReactNode, useDeferredValue, useEffect, useState } from 'react';
import { Mark, useVocabulary } from '@military/react';
import { type AdminPerson, type AdminWorkspace, type Caveat, type Me, call, routes, useLoad } from './api.ts';
import type { AdminSection } from './route.ts';
import { AuditPage } from './AuditLog.tsx';
import { TypesPage } from './Types.tsx';

/** A workspace kind's label from the vocabulary; a kind it lacks is shown by its key. */
function KindLabel({ kind }: { kind: string }) {
  return <>{useVocabulary().workspaceKind(kind)?.label ?? kind.replace(/_/g, ' ')}</>;
}

export interface AdminRights {
  people: boolean;
  workspaces: boolean;
  caveats: boolean;
  types: boolean;
  groups: boolean;
  audit: boolean;
}

/** Who sees which screen. The server checks every change again. */
export function adminRights(me: Me, workspaces: { role: string | null; parentId: string | null }[]): AdminRights {
  const workspaceAdmin = workspaces.some((w) => w.role === 'admin');
  return {
    people: me.isSystemAdmin || me.isSecurityOfficer,
    workspaces: me.isSystemAdmin || workspaceAdmin,
    caveats: me.isSecurityOfficer,
    // Types belong to a workspace, so only its admins change them.
    types: workspaceAdmin,
    // Groups belong to an organisation, a top-level workspace, and its admins manage them.
    groups: me.isSystemAdmin || workspaces.some((w) => w.role === 'admin' && w.parentId === null),
    audit: me.isSystemAdmin || workspaceAdmin,
  };
}

const LABELS: Record<AdminSection, string> = { people: 'People', workspaces: 'Workspaces', groups: 'Groups', caveats: 'Caveats', types: 'Types', audit: 'Audit log' };

export function AdminPage({ me, rights, section, item, go, onWorkspacesChanged }: {
  me: Me;
  rights: AdminRights;
  section: AdminSection;
  item: string | undefined;
  go: (section: AdminSection, item?: string, replace?: boolean) => void;
  onWorkspacesChanged: () => void;
}) {
  const allowed = (Object.keys(LABELS) as AdminSection[]).filter((s) => rights[s]);
  const shown = allowed.includes(section) ? section : allowed[0];
  useEffect(() => {
    if (shown && shown !== section) go(shown, undefined, true);
  }, [shown, section, go]);
  if (!shown) return <main className="notice">You do not administer anything.</main>;
  return (
    <>
      <nav aria-label="Administration" className="tabs admin-tabs">
        {allowed.map((s) => (
          <button key={s} type="button" aria-current={s === shown ? 'page' : undefined} onClick={() => go(s)}>{LABELS[s]}</button>
        ))}
      </nav>
      <main className="single admin">
        {shown === 'people' && <People me={me} selected={item} onSelect={(id) => go('people', id)} />}
        {shown === 'workspaces' && <Workspaces me={me} selected={item} onSelect={(id) => go('workspaces', id)} onChanged={onWorkspacesChanged} />}
        {shown === 'groups' && <Groups me={me} orgId={item} onOrg={(id) => go('groups', id, true)} />}
        {shown === 'caveats' && <Caveats />}
        {shown === 'types' && <TypesPage workspaceId={item} onWorkspace={(id) => go('types', id, true)} />}
        {shown === 'audit' && <AuditPage me={me} />}
      </main>
    </>
  );
}

/** Shows a server refusal next to the form that caused it. */
function useAction() {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>, then?: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      then?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, run };
}

function Problem({ error }: { error: string | undefined }) {
  return error ? <p className="error" role="alert">{error}</p> : null;
}

function Reason({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>Reason <span className="muted">(kept in the audit log)</span></label>
      <input id={id} value={value} required maxLength={1000} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

const when = (at: string | null) => (at ? new Date(at).toLocaleString() : 'Never');

// People

function People({ me, selected, onSelect }: { me: Me; selected: string | undefined; onSelect: (id: string | undefined) => void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'waiting' | 'disabled'>('all');
  const q = useDeferredValue(query.trim());
  const people = useLoad(
    () => call(routes.people, { query: { filter, q: q || undefined } }),
    [q, filter],
  );
  const caveats = useLoad(() => call(routes.caveats), []);
  // The open person stays open when the search no longer shows them, so a change can be finished.
  const listed = people.data?.find((p) => p.id === selected);
  const [outside, setOutside] = useState<AdminPerson>();
  useEffect(() => {
    if (!selected || !people.data || listed || outside?.id === selected) return;
    let current = true;
    call(routes.people).then((all) => {
      const found = all.find((p) => p.id === selected);
      if (current && found) setOutside(found);
    }, () => undefined);
    return () => {
      current = false;
    };
  }, [selected, people.data, listed, outside]);
  const open = listed ?? (outside?.id === selected ? outside : undefined);

  return (
    <div className="admin-split">
      <section aria-labelledby="people-heading">
        <h2 id="people-heading">People</h2>
        <div className="tools admin-tools">
          <input type="search" aria-label="Find people by name, ID or email" placeholder="Find by name, ID or email" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="all">Everyone</option>
            <option value="waiting">Waiting for access</option>
            <option value="disabled">Disabled</option>
          </select>
        </div>
        {people.error && <p className="error" role="alert">{people.error}</p>}
        {!people.data ? <p>Loading…</p> : people.data.length === 0 ? <p className="muted">No one matches.</p> : (
          <ul className="admin-list" aria-label="People">
            {people.data.map((p) => (
              <li key={p.id}>
                <button type="button" className="item" aria-current={p.id === selected ? 'true' : undefined} onClick={() => onSelect(p.id)}>
                  <span>
                    {p.displayName}{p.id === me.id && <span className="muted"> (you)</span>}
                    <span className="admin-sub">{p.subject}</span>
                  </span>
                  <Mark marking={p} />
                  {p.disabled && <span className="badge">Disabled</span>}
                  {!p.disabled && p.workspaces.length === 0 && <span className="badge badge-in_review">Waiting</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {people.data?.length === 500 && <p className="muted">Showing the first 500. Search to narrow the list.</p>}
      </section>
      {open ? (
        <PersonPanel
          key={open.id}
          me={me}
          person={open}
          caveats={caveats.data ?? []}
          onChanged={() => { setOutside(undefined); people.reload(); }}
          onClose={() => onSelect(undefined)}
        />
      ) : <p className="muted admin-empty">Choose someone to see and change their access.</p>}
    </div>
  );
}

function PersonPanel({ me, person, caveats, onChanged, onClose }: {
  me: Me;
  person: AdminPerson;
  caveats: Caveat[];
  onChanged: () => void;
  onClose: () => void;
}) {
  const self = person.id === me.id;
  return (
    <section className="admin-detail" aria-labelledby="person-heading">
      <div className="page-head">
        <h2 id="person-heading">{person.displayName}</h2>
        <button type="button" className="quiet" onClick={onClose}>Close</button>
      </div>
      <dl className="facts">
        <dt>ID</dt><dd><code className="user-id">{person.subject}</code></dd>
        {person.email && <><dt>Email</dt><dd>{person.email}</dd></>}
        <dt>Clearance</dt><dd><Mark marking={person} /></dd>
        <dt>Roles</dt><dd>{[person.isSystemAdmin && 'System administrator', person.isSecurityOfficer && 'Security officer'].filter(Boolean).join(', ') || 'None'}</dd>
        <dt>Last signed in</dt><dd>{when(person.lastSignInAt)}</dd>
        <dt>Open sessions</dt><dd>{person.openSessions}</dd>
        <dt>Status</dt><dd>{person.disabled ? 'Disabled' : 'Active'}</dd>
      </dl>
      {self && <p className="admin-note" role="note">This is you. No one changes their own access, so someone else must make any change here.</p>}

      <h3>Workspaces</h3>
      {person.workspaces.length === 0 ? <p className="muted">Not a member of any workspace yet.</p> : (
        <ul className="rows">
          {person.workspaces.map((w) => <li key={w.id}><span>{w.name}</span><span className="muted">{w.role}</span></li>)}
        </ul>
      )}

      {!self && me.isSecurityOfficer && <ClearanceForm me={me} person={person} caveats={caveats} onChanged={onChanged} />}
      {!self && me.isSystemAdmin && <RolesForm person={person} onChanged={onChanged} />}
      {!self && me.isSystemAdmin && <AccountActions person={person} onChanged={onChanged} />}
    </section>
  );
}

function ClearanceForm({ me, person, caveats, onChanged }: { me: Me; person: AdminPerson; caveats: Caveat[]; onChanged: () => void }) {
  const [level, setLevel] = useState<Level>(person.level);
  const [held, setHeld] = useState(person.caveats);
  const [reason, setReason] = useState('');
  const { error, busy, run } = useAction();
  // No one grants what they lack, but anyone can keep or take away what the person already has.
  const { levelNames } = useVocabulary();
  const top = Math.max(levelNames.indexOf(me.level), levelNames.indexOf(person.level));
  const names = [...new Set([...caveats.map((c) => c.name), ...person.caveats])].sort();
  const describe = new Map(caveats.map((c) => [c.name, c.description]));
  const changed = level !== person.level || [...held].sort().join() !== [...person.caveats].sort().join();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(() => call(routes.setClearance, { params: { id: person.id }, body: { level, caveats: held, reason } }), () => { setReason(''); onChanged(); });
  };
  return (
    <form className="panel" onSubmit={submit} aria-labelledby="clearance-heading">
      <h3 id="clearance-heading">Clearance</h3>
      <div className="field">
        <label htmlFor="clearance-level">Level</label>
        <select id="clearance-level" value={level} onChange={(e) => setLevel(e.target.value as Level)}>
          {levelNames.slice(0, top + 1).map((l) => <option key={l}>{l}</option>)}
        </select>
      </div>
      <fieldset className="plain field">
        <legend>Caveats</legend>
        {names.length === 0 && <p className="muted">No caveats are in the list yet.</p>}
        {names.map((name) => {
          const has = held.includes(name);
          const grantable = person.caveats.includes(name) || me.caveats.includes(name);
          return (
            <label key={name} className="admin-check">
              <input
                type="checkbox"
                checked={has}
                disabled={!has && !grantable}
                onChange={(e) => setHeld(e.target.checked ? [...held, name] : held.filter((c) => c !== name))}
              />
              <span>{name}{describe.get(name) && <span className="muted"> · {describe.get(name)}</span>}{!grantable && !has && <span className="muted"> · you do not hold this</span>}</span>
            </label>
          );
        })}
      </fieldset>
      <p className="muted">You can grant a level or caveat only if you hold it yourself.</p>
      <Reason id="clearance-reason" value={reason} onChange={setReason} />
      <Problem error={error} />
      <button type="submit" className="primary" disabled={busy || !changed || !reason.trim()}>Save clearance</button>
    </form>
  );
}

function RolesForm({ person, onChanged }: { person: AdminPerson; onChanged: () => void }) {
  const [admin, setAdmin] = useState(person.isSystemAdmin);
  const [officer, setOfficer] = useState(person.isSecurityOfficer);
  const [reason, setReason] = useState('');
  const { error, busy, run } = useAction();
  const changed = admin !== person.isSystemAdmin || officer !== person.isSecurityOfficer;
  return (
    <form
      className="panel"
      aria-labelledby="roles-heading"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => call(routes.setRoles, { params: { id: person.id }, body: { isSystemAdmin: admin, isSecurityOfficer: officer, reason } }), () => { setReason(''); onChanged(); });
      }}
    >
      <h3 id="roles-heading">Roles</h3>
      <label className="admin-check">
        <input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
        <span>System administrator <span className="muted">· creates top-level workspaces, names workspace admins, manages people</span></span>
      </label>
      <label className="admin-check">
        <input type="checkbox" checked={officer} onChange={(e) => setOfficer(e.target.checked)} />
        <span>Security officer <span className="muted">· grants clearance and caveats, up to their own, and keeps the list of caveats</span></span>
      </label>
      <Reason id="roles-reason" value={reason} onChange={setReason} />
      <Problem error={error} />
      <button type="submit" className="primary" disabled={busy || !changed || !reason.trim()}>Save roles</button>
    </form>
  );
}

function AccountActions({ person, onChanged }: { person: AdminPerson; onChanged: () => void }) {
  return (
    <section className="panel" aria-labelledby="account-heading">
      <h3 id="account-heading">Account</h3>
      <Confirmed
        label={person.disabled ? 'Enable' : 'Disable'}
        explain={person.disabled ? 'They can sign in again.' : 'They are signed out at once and cannot sign in. Their work and history stay.'}
        action={(reason) => call(routes.setDisabled, { params: { id: person.id }, body: { disabled: !person.disabled, reason } })}
        onDone={onChanged}
      />
      {person.openSessions > 0 && (
        <Confirmed
          label="End sessions"
          explain="Signs them out everywhere, as when a device is lost. They can sign in again."
          action={(reason) => call(routes.endSessions, { params: { id: person.id }, body: { reason } })}
          onDone={onChanged}
        />
      )}
    </section>
  );
}

/** An action that asks for a reason before it runs. */
function Confirmed({ label, explain, action, onDone }: { label: string; explain: string; action: (reason: string) => Promise<unknown>; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const { error, busy, run } = useAction();
  const id = `reason-${label.toLowerCase().replace(/\W+/g, '-')}`;
  if (!asking) {
    return (
      <div className="admin-action">
        <button type="button" onClick={() => setAsking(true)}>{label}</button>
        <span className="muted">{explain}</span>
      </div>
    );
  }
  return (
    <form
      className="admin-action admin-confirm"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => action(reason), () => { setAsking(false); setReason(''); onDone(); });
      }}
    >
      <p>{explain}</p>
      <Reason id={id} value={reason} onChange={setReason} />
      <Problem error={error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={busy || !reason.trim()}>{label}</button>
        <button type="button" onClick={() => setAsking(false)}>Cancel</button>
      </div>
    </form>
  );
}

// Workspaces

function Workspaces({ me, selected, onSelect, onChanged }: {
  me: Me;
  selected: string | undefined;
  onSelect: (id: string | undefined) => void;
  onChanged: () => void;
}) {
  const list = useLoad(() => call(routes.adminWorkspaces), []);
  const [creating, setCreating] = useState(false);
  const changed = () => { list.reload(); onChanged(); };
  const all = list.data ?? [];
  const open = all.find((w) => w.id === selected);
  const children = (parent: string | null) => all.filter((w) => w.parentId === parent);
  const tree = (parent: string | null): ReactNode => {
    const rows = children(parent);
    if (rows.length === 0) return null;
    return (
      <ul className={parent ? 'admin-tree-children' : 'admin-list'}>
        {rows.map((w) => (
          <li key={w.id}>
            <button type="button" className="item" aria-current={w.id === selected ? 'true' : undefined} onClick={() => onSelect(w.id)}>
              <span>{w.name}<span className="admin-sub"><KindLabel kind={w.kind} /> · {w.members} {w.members === 1 ? 'member' : 'members'}</span></span>
              {w.role === null && <span className="badge">Not a member</span>}
            </button>
            {tree(w.id)}
          </li>
        ))}
      </ul>
    );
  };
  return (
    <div className="admin-split">
      <section aria-labelledby="workspaces-heading">
        <div className="page-head">
          <h2 id="workspaces-heading">Workspaces</h2>
          {me.isSystemAdmin && !creating && <button type="button" onClick={() => setCreating(true)}>New workspace</button>}
        </div>
        {creating && (
          <CreateWorkspace
            parent={undefined}
            onDone={(id) => { setCreating(false); changed(); if (id) onSelect(id); }}
          />
        )}
        {list.error && <p className="error" role="alert">{list.error}</p>}
        {!list.data ? <p>Loading…</p> : all.length === 0 ? <p className="muted">No workspaces yet.</p> : tree(null)}
      </section>
      {open ? (
        <WorkspacePanel key={open.id} me={me} workspace={open} onChanged={changed} onSelect={onSelect} />
      ) : <p className="muted admin-empty">Choose a workspace to manage its members.</p>}
    </div>
  );
}

function CreateWorkspace({ parent, onDone }: { parent: AdminWorkspace | undefined; onDone: (id?: string) => void }) {
  const [name, setName] = useState('');
  const { workspaceKinds } = useVocabulary();
  const [kind, setKind] = useState(() => {
    const preferred = parent ? 'planning_team' : 'organization';
    return workspaceKinds.some((k) => k.key === preferred) ? preferred : workspaceKinds[0]!.key;
  });
  const { error, busy, run } = useAction();
  return (
    <form
      className="panel"
      aria-label={parent ? `New workspace in ${parent.name}` : 'New workspace'}
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const made = await call(routes.createWorkspace, { body: { name: name.trim(), kind, ...(parent && { parentId: parent.id }) } });
          onDone(made.id);
        });
      }}
    >
      <h3>{parent ? `New workspace in ${parent.name}` : 'New top-level workspace'}</h3>
      <div className="field">
        <label htmlFor="ws-name">Name</label>
        <input id="ws-name" value={name} required maxLength={200} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="ws-kind">Kind</label>
        <select id="ws-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {workspaceKinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
        </select>
      </div>
      <p className="muted">You become its first admin.</p>
      <Problem error={error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={busy || !name.trim()}>Create</button>
        <button type="button" onClick={() => onDone()}>Cancel</button>
      </div>
    </form>
  );
}

function WorkspacePanel({ me, workspace, onChanged, onSelect }: {
  me: Me;
  workspace: AdminWorkspace;
  onChanged: () => void;
  onSelect: (id: string) => void;
}) {
  const isAdmin = workspace.role === 'admin';
  const [creating, setCreating] = useState(false);
  return (
    <section className="admin-detail" aria-labelledby="workspace-heading">
      <div className="page-head">
        <h2 id="workspace-heading">{workspace.name}</h2>
        <span className="muted"><KindLabel kind={workspace.kind} /></span>
      </div>
      {isAdmin ? (
        <>
          <Members me={me} workspace={workspace} onChanged={onChanged} />
          <SelfApproval workspace={workspace} onChanged={onChanged} />
          {creating ? (
            <CreateWorkspace parent={workspace} onDone={(id) => { setCreating(false); onChanged(); if (id) onSelect(id); }} />
          ) : (
            <p><button type="button" onClick={() => setCreating(true)}>New workspace inside {workspace.name}</button></p>
          )}
        </>
      ) : (
        <NameAdmin me={me} workspace={workspace} onChanged={onChanged} />
      )}
    </section>
  );
}

function Members({ me, workspace, onChanged }: { me: Me; workspace: AdminWorkspace; onChanged: () => void }) {
  const members = useLoad(() => call(routes.members, { params: { id: workspace.id } }), [workspace.id]);
  const { error, busy, run } = useAction();
  const set = (subject: string, role: WorkspaceRole | null) =>
    run(() => call(routes.setMember, { params: { id: workspace.id }, body: { subject, role } }), () => { members.reload(); onChanged(); });
  const list = members.data ?? [];
  return (
    <section className="panel admin-wide" aria-labelledby="members-heading">
      <h3 id="members-heading">Members</h3>
      {members.error && <p className="error" role="alert">{members.error}</p>}
      {!members.data ? <p>Loading…</p> : (
        <ul className="rows" aria-label="Members">
          {list.map((m) => (
            <li key={m.userId}>
              <span>{m.displayName}{m.subject === me.subject && <span className="muted"> (you)</span>} <span className="admin-sub">{m.subject}</span></span>
              <select aria-label={`Role for ${m.displayName}`} value={m.role} disabled={busy} onChange={(e) => set(m.subject, e.target.value as WorkspaceRole)}>
                {WORKSPACE_ROLES.map((r) => <option key={r}>{r}</option>)}
              </select>
              <button type="button" disabled={busy} onClick={() => set(m.subject, null)} aria-label={`Remove ${m.displayName}`}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <Problem error={error} />
      <AddPerson
        label="Add a member"
        exclude={list.map((m) => m.subject)}
        roles={WORKSPACE_ROLES}
        onAdd={(subject, role) => set(subject, role)}
        busy={busy}
      />
    </section>
  );
}

/** A system administrator who is not a member sees the admins and can name another, but nothing inside. */
function NameAdmin({ me, workspace, onChanged }: { me: Me; workspace: AdminWorkspace; onChanged: () => void }) {
  const { error, busy, run } = useAction();
  return (
    <section className="panel admin-wide" aria-labelledby="admins-heading">
      <h3 id="admins-heading">Admins</h3>
      <p className="muted">You are not a member, so you cannot see inside this workspace. As a system administrator you can name its admins, for example when they have all left. Someone else must name you.</p>
      {workspace.admins.length === 0 ? <p>This workspace has no admins.</p> : (
        <ul className="rows" aria-label="Admins">
          {workspace.admins.map((a) => <li key={a.subject}><span>{a.displayName} <span className="admin-sub">{a.subject}</span></span></li>)}
        </ul>
      )}
      <Problem error={error} />
      {me.isSystemAdmin && (
        <AddPerson
          label="Name an admin"
          exclude={[...workspace.admins.map((a) => a.subject), me.subject]}
          roles={['admin']}
          busy={busy}
          onAdd={(subject) => run(() => call(routes.setMember, { params: { id: workspace.id }, body: { subject, role: 'admin' } }), onChanged)}
        />
      )}
    </section>
  );
}

/** Finds a person by name, ID or email. The directory gives names and IDs only. */
function AddPerson({ label, exclude, roles, onAdd, busy, action }: {
  label: string;
  exclude: string[];
  /** The button's text when there is one role to give. */
  action?: string;
  roles: readonly WorkspaceRole[];
  onAdd: (subject: string, role: WorkspaceRole) => void;
  busy: boolean;
}) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<{ subject: string; displayName: string }>();
  const [role, setRole] = useState(roles[0]!);
  const q = useDeferredValue(query.trim());
  const found = useLoad(
    () => (q.length >= 2 ? call(routes.directory, { query: { q } }) : Promise.resolve([])),
    [q],
  );
  const matches = (found.data ?? []).filter((p) => !exclude.includes(p.subject));
  const id = `add-${label.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <form
      className="admin-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!picked) return;
        onAdd(picked.subject, role);
        setPicked(undefined);
        setQuery('');
      }}
    >
      <h4>{label}</h4>
      {picked ? (
        <p>
          {picked.displayName} <span className="admin-sub">{picked.subject}</span>{' '}
          <button type="button" className="link" onClick={() => setPicked(undefined)}>Change</button>
        </p>
      ) : (
        <>
          <label htmlFor={id} className="visually-hidden">Find a person</label>
          <input id={id} type="search" placeholder="Find by name, ID or email" value={query} onChange={(e) => setQuery(e.target.value)} />
          {q.length >= 2 && found.data && (
            matches.length === 0 ? <p className="muted">No one else matches.</p> : (
              <ul className="admin-matches" aria-label="Matching people">
                {matches.map((p) => (
                  <li key={p.subject}>
                    <button type="button" className="item" onClick={() => setPicked(p)}>
                      <span>{p.displayName}<span className="admin-sub">{p.subject}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          )}
        </>
      )}
      <div className="actions">
        {roles.length > 1 && (
          <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
            {roles.map((r) => <option key={r}>{r}</option>)}
          </select>
        )}
        <button type="submit" className="primary" disabled={busy || !picked}>{roles.length > 1 ? 'Add' : (action ?? 'Name as admin')}</button>
      </div>
    </form>
  );
}

function SelfApproval({ workspace, onChanged }: { workspace: AdminWorkspace; onChanged: () => void }) {
  const { error, busy, run } = useAction();
  return (
    <section className="panel" aria-labelledby="approval-heading">
      <h3 id="approval-heading">Review</h3>
      <label className="admin-check">
        <input
          type="checkbox"
          checked={workspace.allowSelfApproval}
          disabled={busy}
          onChange={(e) => run(() => call(routes.setWorkspaceSettings, { params: { id: workspace.id }, body: { allowSelfApproval: e.target.checked } }), onChanged)}
        />
        <span>Let the person who submitted an item approve it <span className="muted">· for small teams with one approver</span></span>
      </label>
      <Problem error={error} />
    </section>
  );
}

// Caveats

function Caveats() {
  const list = useLoad(() => call(routes.caveats), []);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const { error, busy, run } = useAction();
  return (
    <div className="page-wide">
      <h2>Caveats</h2>
      <p className="muted">The caveats people can be granted and items can carry, such as NOFORN or REL TO USA, GBR. A caveat in use, by anyone or anything including history, cannot be removed.</p>
      {list.error && <p className="error" role="alert">{list.error}</p>}
      {!list.data ? <p>Loading…</p> : list.data.length === 0 ? <p className="muted">No caveats yet.</p> : (
        <ul className="rows admin-caveats" aria-label="Caveats">
          {list.data.map((c) => (
            <li key={c.name}>
              <span><strong>{c.name}</strong>{c.description && <span className="muted"> · {c.description}</span>}</span>
              {c.inUse ? <span className="muted">In use</span> : (
                <button type="button" disabled={busy} aria-label={`Remove ${c.name}`} onClick={() => run(() => call(routes.removeCaveat, { params: { name: c.name } }), list.reload)}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="panel"
        aria-labelledby="caveat-heading"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => call(routes.addCaveat, { body: { name, description } }), () => { setName(''); setDescription(''); list.reload(); });
        }}
      >
        <h3 id="caveat-heading">Add a caveat</h3>
        <div className="field">
          <label htmlFor="caveat-name">Name <span className="muted">(capital letters, digits, spaces, commas and hyphens)</span></label>
          <input id="caveat-name" value={name} required maxLength={61} onChange={(e) => setName(e.target.value.toUpperCase())} />
        </div>
        <div className="field">
          <label htmlFor="caveat-description">What it means</label>
          <input id="caveat-description" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <Problem error={error} />
        <button type="submit" className="primary" disabled={busy || !name.trim()}>Add caveat</button>
      </form>
    </div>
  );
}

// Groups

/** An organisation's groups, which plans can be shared with. */
function Groups({ me, orgId, onOrg }: { me: Me; orgId: string | undefined; onOrg: (id: string) => void }) {
  const list = useLoad(() => call(routes.adminWorkspaces), []);
  const orgs = (list.data ?? []).filter((w) => w.parentId === null && (me.isSystemAdmin || w.role === 'admin'));
  const org = orgs.find((o) => o.id === orgId) ?? orgs[0];
  useEffect(() => {
    if (org && org.id !== orgId) onOrg(org.id);
  }, [org, orgId, onOrg]);
  const groups = useLoad(async () => (org ? call(routes.groups, { query: { orgId: org.id } }) : []), [org?.id]);
  const { error, busy, run } = useAction();
  const [name, setName] = useState('');
  if (list.error) return <Problem error={list.error} />;
  if (!list.data) return <p>Loading…</p>;
  if (!org) return <p className="muted">You do not administer an organisation.</p>;
  return (
    <section className="page-wide" aria-labelledby="groups-heading">
      <header className="admin-head">
        <h2 id="groups-heading">Groups</h2>
        {orgs.length > 1 && (
          <select aria-label="Organisation" value={org.id} onChange={(e) => onOrg(e.target.value)}>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        )}
      </header>
      <p className="muted">
        Groups are named sets of people in {org.name}. A plan shared with a group reaches everyone in it, and changes to the group change who can see the plan.
      </p>
      <form className="add-link" onSubmit={(e) => { e.preventDefault(); void run(() => call(routes.createGroup, { body: { orgId: org.id, name: name.trim() } }), () => { setName(''); groups.reload(); }); }}>
        <input aria-label="New group name" placeholder="For example, Logistics cell" value={name} required maxLength={300} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={busy || !name.trim()}>Create group</button>
      </form>
      <Problem error={error ?? groups.error} />
      {(groups.data ?? []).length === 0 && <p className="muted">No groups yet.</p>}
      {(groups.data ?? []).map((g) => (
        <section key={g.id} className="panel" aria-labelledby={`group-${g.id}`}>
          <header className="admin-head">
            <h3 id={`group-${g.id}`}>{g.name} <span className="muted">· {g.members.length} {g.members.length === 1 ? 'person' : 'people'}</span></h3>
            <button type="button" className="link quiet" disabled={busy}
              onClick={() => { if (confirm(`Delete the group "${g.name}"? Plans shared with it will no longer reach its members through it.`)) void run(() => call(routes.deleteGroup, { params: { id: g.id } }), groups.reload); }}>
              Delete group
            </button>
          </header>
          <ul className="rows">
            {g.members.map((m) => (
              <li key={m.subject}>
                <span>{m.displayName} <span className="admin-sub">{m.subject}</span></span>
                <button type="button" className="link quiet" disabled={busy} aria-label={`Remove ${m.displayName} from ${g.name}`}
                  onClick={() => void run(() => call(routes.setGroupMember, { params: { id: g.id }, body: { subject: m.subject, member: false } }), groups.reload)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <AddPerson
            label={`Add to ${g.name}`}
            exclude={g.members.map((m) => m.subject)}
            roles={['viewer']}
            action="Add to group"
            busy={busy}
            onAdd={(subject) => run(() => call(routes.setGroupMember, { params: { id: g.id }, body: { subject, member: true } }), groups.reload)}
          />
        </section>
      ))}
    </section>
  );
}
