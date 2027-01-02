/** Who a plan is shared with, and for its managers, changing that. */
import type { PlanSharing, ShareCandidates } from '@military/api';
import type { WorkspaceRole } from '@military/domain';
import { useDeferredValue, useState } from 'react';
import { type Me, call, routes, useLoad } from './api.ts';

export const SHARE_ROLE: Record<WorkspaceRole, string> = { viewer: 'Can view', editor: 'Can edit', admin: 'Can manage' };
const KIND: Record<PlanSharing['grants'][number]['kind'], string> = { user: 'Person', group: 'Group', workspace: 'Workspace' };
const NONE: ShareCandidates = { people: [], groups: [], workspaces: [] };

/** A short description of who can see the plan, for its header. */
export function sharingSummary(sharing: PlanSharing, me: Me): string {
  const others = sharing.people.filter((p) => p.userId !== me.id).length;
  if (others === 0) return 'Private: only you';
  return `Shared with ${others} ${others === 1 ? 'other person' : 'other people'}`;
}

type Grantee = { user: string } | { group: string } | { workspace: string };

export function SharingPanel({ sharing, me, onChanged }: { sharing: PlanSharing; me: Me; onChanged: () => void }) {
  const canManage = sharing.role === 'admin';
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<WorkspaceRole>('viewer');
  const [error, setError] = useState('');
  const q = useDeferredValue(query.trim());
  const found = useLoad(
    async () => (canManage && q.length >= 2 ? call(routes.shareCandidates, { params: { id: sharing.planId }, query: { q } }) : NONE),
    [sharing.planId, canManage, q],
  );
  const set = (grantee: Grantee, to: WorkspaceRole | null) =>
    call(routes.share, { params: { id: sharing.planId }, body: { ...grantee, role: to } }).then(
      () => { setError(''); setQuery(''); onChanged(); },
      (e: Error) => setError(e.message),
    );
  const granteeOf = (g: PlanSharing['grants'][number]): Grantee =>
    g.kind === 'user' ? { user: g.detail ?? '' } : g.kind === 'group' ? { group: g.granteeId } : { workspace: g.granteeId };
  const shared = new Set(sharing.grants.map((g) => `${g.kind}:${g.kind === 'user' ? g.detail : g.granteeId}`));
  const candidates = found.data ?? NONE;
  const offers: { key: string; label: string; kind: string; grantee: Grantee }[] = [
    ...candidates.people.filter((p) => !shared.has(`user:${p.subject}`)).map((p) => ({ key: `u:${p.subject}`, label: p.displayName, kind: 'Person', grantee: { user: p.subject } })),
    ...candidates.groups.filter((g) => !shared.has(`group:${g.id}`)).map((g) => ({ key: `g:${g.id}`, label: g.name, kind: 'Group', grantee: { group: g.id } })),
    ...candidates.workspaces.filter((w) => !shared.has(`workspace:${w.id}`)).map((w) => ({ key: `w:${w.id}`, label: w.name, kind: 'Workspace', grantee: { workspace: w.id } })),
  ];

  return (
    <details className="people sharing">
      <summary>Sharing: {sharingSummary(sharing, me)} <span className="muted">· you {SHARE_ROLE[sharing.role].toLowerCase()}</span></summary>
      <h4>Shared with</h4>
      <ul className="rows">
        {sharing.grants.map((g) => (
          <li key={g.id}>
            <span>
              {g.name} <span className="muted">{KIND[g.kind]}{g.kind === 'workspace' ? ', each member up to their role there' : ''}</span>
            </span>
            {canManage ? (
              <>
                <select aria-label={`Role for ${g.name}`} value={g.role} onChange={(e) => void set(granteeOf(g), e.target.value as WorkspaceRole)}>
                  {(['viewer', 'editor', 'admin'] as const).map((r) => <option key={r} value={r}>{SHARE_ROLE[r]}</option>)}
                </select>
                <button type="button" className="link quiet" aria-label={`Stop sharing with ${g.name}`} onClick={() => void set(granteeOf(g), null)}>Remove</button>
              </>
            ) : <span className="muted">{SHARE_ROLE[g.role]}</span>}
          </li>
        ))}
      </ul>
      {canManage && (
        <div className="share-add">
          <div className="add-link">
            <input type="search" aria-label="Find people, groups or workspaces" placeholder="Share with a person, group or workspace" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select aria-label="Role to give" value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
              {(['viewer', 'editor', 'admin'] as const).map((r) => <option key={r} value={r}>{SHARE_ROLE[r]}</option>)}
            </select>
          </div>
          {q.length >= 2 && offers.length === 0 && !found.error && <p className="muted">No one else in the organisation matches.</p>}
          {offers.length > 0 && (
            <ul className="rows">
              {offers.map((o) => (
                <li key={o.key}>
                  <span>{o.label} <span className="muted">{o.kind}</span></span>
                  <button type="button" onClick={() => void set(o.grantee, role)}>Share</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <details>
        <summary>Who has access ({sharing.people.length})</summary>
        <ul className="rows">
          {sharing.people.map((p) => (
            <li key={p.userId}><span>{p.displayName}</span><span className="muted">{SHARE_ROLE[p.role]}</span></li>
          ))}
        </ul>
        <p className="muted">Everyone sees only what their clearance allows.</p>
      </details>
    </details>
  );
}
