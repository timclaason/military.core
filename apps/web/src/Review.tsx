import { type Marking, type ObjectType, type Opinion, type PlanRole, PLAN_ROLES, formatMarking } from '@military/domain';
import { type FormEvent, useEffect, useState } from 'react';
import {
  type ApprovalState, type BaselineState, type Me, type PlanPerson, type Review, type Waiting, type Workspace,
  call, routes, useLoad,
} from './api.ts';
import { Mark } from '@military/react';

const ROLE_LABEL: Record<PlanRole, string> = { owner: 'Owner', approver: 'Approver', reviewer: 'Reviewer' };
const LABEL: Record<ApprovalState, string> = {
  draft: 'Not submitted',
  in_review: 'In review',
  approved: 'Approved',
  changes_requested: 'Changes requested',
  revoked: 'Approval withdrawn',
};
const when = (iso: string | null) => (iso ? `${iso.slice(0, 16).replace('T', ' ')}Z` : '');

/**
 * Where an item's approval stands: in review if a review is open, otherwise approved if an approval stands,
 * otherwise the latest outcome. Matches the server's rule for plans.
 */
export function approvalOf(reviews: Review[], objectId: string): { state: ApprovalState; review?: Review } {
  const mine = reviews.filter((r) => r.objectId === objectId);
  const open = mine.find((r) => r.state === 'in_review');
  if (open) return { state: 'in_review', review: open };
  const approved = mine.find((r) => r.state === 'approved');
  if (approved) return { state: 'approved', review: approved };
  const last = mine.find((r) => r.state === 'changes_requested' || r.state === 'revoked');
  return last ? { state: last.state as ApprovalState, review: last } : { state: 'draft' };
}

export function ApprovalBadge({ state, changed }: { state: ApprovalState; changed?: boolean | undefined }) {
  if (state === 'draft') return null;
  const text = state === 'approved' && changed ? 'Changed since approval' : LABEL[state];
  return <span className={`badge badge-${changed && state === 'approved' ? 'changed' : state}`}>{text}</span>;
}

export const rolesOf = (people: PlanPerson[], me: Me) => new Set(people.filter((p) => p.subject === me.subject).map((p) => p.role));

/** The people named in a plan. Owners and the plan's managers can change them. */
export function PeoplePanel({ planId, workspace, me, people, onChanged }: {
  planId: string;
  workspace: Workspace;
  me: Me;
  people: PlanPerson[];
  onChanged: () => void;
}) {
  // Owners and the plan's managers name people, from those the plan is shared with.
  const canChange = rolesOf(people, me).has('owner') || workspace.role === 'admin';
  const members = useLoad(async () => (canChange ? (await call(routes.sharing, { params: { id: planId } })).people : []), [planId, canChange]);
  const [subject, setSubject] = useState('');
  const [role, setRole] = useState<PlanRole>('reviewer');
  const reviewerCount = people.filter((p) => p.role === 'reviewer').length;
  const [error, setError] = useState('');
  const set = (body: { subject: string; role: PlanRole; assigned: boolean }) =>
    call(routes.setPlanPerson, { params: { id: planId }, body }).then(() => { setError(''); onChanged(); }, (e: Error) => setError(e.message));
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (subject) void set({ subject, role, assigned: true }).then(() => setSubject(''));
  };
  const approver = people.find((p) => p.role === 'approver');
  return (
    <details className="people">
      <summary>
        People: {people.filter((p) => p.role === 'owner').map((p) => p.displayName).join(', ')}
        {approver ? <> · approver {approver.displayName}</> : <> · <span className="warning-text">no approver named</span></>}
        {reviewerCount > 0 && <> · {reviewerCount} {reviewerCount === 1 ? 'reviewer' : 'reviewers'}</>}
      </summary>
      <ul className="rows">
        {people.map((p) => (
          <li key={`${p.role}:${p.userId}`}>
            <span>{p.displayName} <span className="muted">{ROLE_LABEL[p.role]}</span></span>
            {canChange && (
              <button type="button" className="link quiet" aria-label={`Remove ${p.displayName} as ${p.role}`} onClick={() => void set({ subject: p.subject, role: p.role, assigned: false })}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {canChange && (
        <form className="add-link" onSubmit={add}>
          <select aria-label="Person" value={subject} onChange={(e) => setSubject(e.target.value)}>
            <option value="">Name someone…</option>
            {(members.data ?? []).map((m) => <option key={m.userId} value={m.subject}>{m.displayName}</option>)}
          </select>
          <select aria-label="Role in the plan" value={role} onChange={(e) => setRole(e.target.value as PlanRole)}>
            {PLAN_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
          <button disabled={!subject}>Add</button>
        </form>
      )}
      {canChange && <p className="muted">A plan has one approver; naming another replaces them. Approvers can be workspace viewers.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </details>
  );
}

/** Where an item's approval stands, and what the reader can do about it. */
export function ReviewPanel({ planId, objectId, me, workspace, people, reviews, needsApproval, types, onChanged, onOpen, onMarkings }: {
  planId: string;
  objectId: string;
  me: Me;
  workspace: Workspace;
  people: PlanPerson[];
  reviews: Review[];
  /** The item's slot is one the process says needs approval. */
  needsApproval: boolean;
  types: ObjectType[];
  onChanged: () => void;
  onOpen: (id: string) => void;
  /** Reports the markings of what the changes view shows, for the page marking. */
  onMarkings: (markings: Marking[]) => void;
}) {
  const mine = rolesOf(people, me);
  const { state, review } = approvalOf(reviews, objectId);
  const history = reviews.filter((r) => r.objectId === objectId);
  const open = state === 'in_review' ? review : undefined;
  const approver = people.find((p) => p.role === 'approver');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [opinion, setOpinion] = useState<Opinion>('concur');
  const [error, setError] = useState('');
  const act = (sent: Promise<unknown>) =>
    sent.then(() => { setError(''); setNote(''); setReason(''); onChanged(); }, (e: Error) => setError(e.message));
  // A standing approval covers the item until it changes, so there is nothing to resubmit before then.
  const canSubmit = mine.has('owner') && workspace.role !== 'viewer' && !open && !(state === 'approved' && !review?.changed);
  const iDecide = open && open.approver.id === me.id;
  const myOpinion = open?.opinions.find((o) => o.userId === me.id);
  const snapshot = (r: Review) => `revision ${r.revision}${r.contentVersion !== null ? `, content version ${r.contentVersion}` : ''}`;

  return (
    <section className={`review review-${state}`} aria-labelledby="review-title">
      <header className="review-head">
        <h3 id="review-title">Approval</h3>
        <ApprovalBadge state={state} changed={review?.changed} />
        {state === 'draft' && <span className="muted">{needsApproval ? 'Needs the approver’s approval.' : 'Not submitted for approval.'}</span>}
      </header>

      {review && (
        <div className="review-body">
          {state === 'in_review' && (
            <p>
              Submitted by {review.submittedBy.name} on {when(review.submittedAt)} ({snapshot(review)}) for approval by {review.approver.name}.
              {review.note && <> Note: {review.note}</>}
            </p>
          )}
          {state === 'approved' && <p>Approved by {review.decidedBy?.name} on {when(review.decidedAt)} ({snapshot(review)}).{review.reason && <> {review.reason}</>}</p>}
          {state === 'changes_requested' && <p>Sent back by {review.decidedBy?.name} on {when(review.decidedAt)}: {review.reason}</p>}
          {state === 'revoked' && <p>Approval withdrawn by {review.decidedBy?.name} on {when(review.decidedAt)}: {review.reason}</p>}
          {review.changed && (
            <p className="warning-text" role="status">
              {state === 'in_review'
                ? 'This has changed since it was submitted. Approving covers the submitted version only.'
                : 'This has changed since it was approved. The approval covers the earlier version only.'}
            </p>
          )}
          {(state === 'in_review' || state === 'approved') && (
            <ChangesView key={review.id} review={review} types={types} onOpen={onOpen} onMarkings={onMarkings} />
          )}
          {state === 'in_review' && (
            <ul className="rows">
              {people.filter((p) => p.role === 'reviewer').map((p) => {
                const o = review.opinions.find((x) => x.userId === p.userId);
                return (
                  <li key={p.userId}>
                    <span>{p.displayName}: {o ? (o.opinion === 'concur' ? 'Concurs' : 'Does not concur') : <span className="muted">no opinion yet</span>}{o?.comment && <span className="muted"> · {o.comment}</span>}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {canSubmit && (
        <form className="review-act" onSubmit={(e) => { e.preventDefault(); void act(call(routes.submit, { params: { id: planId }, body: { objectId, ...(note.trim() && { note }) } })); }}>
          {approver ? (
            <>
              <input aria-label="Note for the approver" placeholder="Note for the approver (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="primary">{state === 'draft' ? `Submit to ${approver.displayName}` : `Resubmit to ${approver.displayName}`}</button>
            </>
          ) : <p className="muted">Name an approver in the plan’s People to submit this.</p>}
        </form>
      )}
      {open && (mine.has('owner') || open.submittedBy.id === me.id) && (
        <p className="actions"><button type="button" onClick={() => void act(call(routes.withdraw, { params: { id: open.id } }))}>Withdraw submission</button></p>
      )}
      {open && mine.has('reviewer') && (
        <form className="review-act" onSubmit={(e) => { e.preventDefault(); void act(call(routes.setOpinion, { params: { id: open.id }, body: { opinion, ...(note.trim() && { comment: note }) } })); }}>
          <select aria-label="Your opinion" value={opinion} onChange={(e) => setOpinion(e.target.value as Opinion)}>
            <option value="concur">Concur</option>
            <option value="non_concur">Non-concur</option>
          </select>
          <input aria-label="Comment on your opinion" placeholder="Comment (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className={myOpinion ? undefined : 'primary'}>{myOpinion ? 'Change opinion' : 'Record opinion'}</button>
        </form>
      )}
      {iDecide && (
        <form className="review-act" onSubmit={(e) => e.preventDefault()}>
          <textarea aria-label="Reason" placeholder="Reason (needed to send back)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <p className="actions">
            <button type="button" className="primary" onClick={() => void act(call(routes.decide, { params: { id: open.id }, body: { decision: 'approve', ...(reason.trim() && { reason }) } }))}>Approve</button>
            <button type="button" disabled={!reason.trim()} onClick={() => void act(call(routes.decide, { params: { id: open.id }, body: { decision: 'send_back', reason } }))}>Send back</button>
          </p>
        </form>
      )}
      {state === 'approved' && review?.approver.id === me.id && (
        <details>
          <summary>Withdraw this approval</summary>
          <form className="review-act" onSubmit={(e) => { e.preventDefault(); void act(call(routes.withdraw, { params: { id: review.id }, body: { reason } })); }}>
            <input aria-label="Reason for withdrawing" required placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button>Withdraw approval</button>
          </form>
        </details>
      )}
      {error && <p className="error" role="alert">{error}</p>}

      {history.length > 0 && (
        <details>
          <summary>History ({history.length})</summary>
          <ul className="rows">
            {history.map((r) => (
              <li key={r.id}>
                <span>
                  {when(r.submittedAt)} submitted by {r.submittedBy.name} ({snapshot(r)}):{' '}
                  {r.state === 'in_review' ? 'in review' : r.state.replace('_', ' ')}
                  {r.decidedBy && <> by {r.decidedBy.name}</>}{r.reason && <span className="muted"> · {r.reason}</span>}
                </span>
                <Mark marking={r.marking} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Reviews in progress that need the reader. */
export function WaitingList({ items, onOpen }: { items: Waiting[]; onOpen: (w: Waiting) => void }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3 className="inbox-head">Waiting for you</h3>
      <ul className="rows">
        {items.map((w) => (
          <li key={w.reviewId}>
            <span>
              {w.as === 'approver' ? 'Approve' : 'Review'}{' '}
              <button type="button" className="link" onClick={() => onOpen(w)}>{w.object.title}</button>
              <span className="muted"> in {w.plan.title}, from {w.submittedBy}</span>
            </span>
            <Mark marking={w.marking} />
          </li>
        ))}
      </ul>
    </>
  );
}

type Line = { op: 'same' | 'added' | 'removed'; text: string };
/** Keeps three unchanged lines around each change and folds the rest, so a long order shows only what moved. */
function folded(lines: Line[], context = 3): (Line | { op: 'fold'; count: number })[] {
  const near = lines.map(() => false);
  lines.forEach((l, i) => {
    if (l.op === 'same') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j += 1) near[j] = true;
  });
  const out: (Line | { op: 'fold'; count: number })[] = [];
  lines.forEach((l, i) => {
    if (near[i]) return out.push(l);
    const last = out.at(-1);
    if (last?.op === 'fold') last.count += 1;
    else out.push({ op: 'fold', count: 1 });
  });
  return out;
}

const BASELINE_ORDER: BaselineState[] = ['changed', 'added', 'removed', 'not_in_baseline', 'unchanged'];

function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return '(none)';
  if (Array.isArray(value)) return value.map(show).join(', ');
  if (typeof value === 'object') return 'level' in value ? formatMarking(value as Marking) : JSON.stringify(value);
  return String(value);
}

/** What changed since a submission or approval: fields, content, what it depends on, and for the plan, its baseline. */
function ChangesView({ review, types, onOpen, onMarkings }: {
  review: Review;
  types: ObjectType[];
  onOpen: (id: string) => void;
  onMarkings: (markings: Marking[]) => void;
}) {
  const isPlan = review.objectId === review.planId;
  const approved = review.state === 'approved';
  const [shown, setShown] = useState(false);
  // Reloaded with the review, so it follows changes made while it is open.
  const changes = useLoad(async () => (shown ? call(routes.reviewChanges, { params: { id: review.id } }) : null), [shown, review]);
  const data = changes.data;
  useEffect(() => {
    if (!data) return onMarkings([]);
    const before = data.item.fields?.find((f) => f.field === 'marking')?.before as Marking | undefined;
    onMarkings([...data.dependencies.map((d) => d.object.marking), ...(data.baseline ?? []).map((b) => b.object.marking), ...(before ? [before] : [])]);
  }, [data, onMarkings]);
  useEffect(() => () => onMarkings([]), [onMarkings]);

  if (!review.changed && !isPlan) return null;
  const summary = review.changed
    ? approved ? 'What changed since approval' : 'What changed since it was submitted'
    : approved ? 'Approved baseline' : 'Submitted baseline';
  const label = (field: string) =>
    field === 'title' ? 'Title' : field === 'marking' ? 'Marking'
      : (types.find((t) => t.key === data?.type)?.fields.find((f) => f.key === field)?.label ?? field);
  const stateLabel: Record<BaselineState, string> = {
    unchanged: 'Unchanged',
    changed: approved ? 'Changed since approval' : 'Changed since submitted',
    added: approved ? 'Added since approval' : 'Added since submitted',
    removed: 'Taken out of the plan',
    not_in_baseline: approved ? 'Not in the approved baseline' : 'Not in the submitted baseline',
  };
  const baseline = [...(data?.baseline ?? [])].sort((a, b) => BASELINE_ORDER.indexOf(a.state) - BASELINE_ORDER.indexOf(b.state));

  return (
    <details className="changes" onToggle={(e) => setShown((e.target as HTMLDetailsElement).open)}>
      <summary>{summary}</summary>
      {changes.error && <p className="error" role="alert">{changes.error}</p>}
      {shown && !data && !changes.error && <p className="muted">Loading…</p>}
      {data && (
        <div className="changes-body">
          {data.item.changed && (
            <section aria-label="This item">
              <h4>This item</h4>
              {data.item.fields === null
                ? <p className="muted">Its earlier fields are marked above your access, so they cannot be compared.</p>
                : data.item.fields.length > 0 && (
                  <table className="field-changes">
                    <thead><tr><th scope="col">Field</th><th scope="col">Then</th><th scope="col">Now</th></tr></thead>
                    <tbody>
                      {data.item.fields.map((f) => (
                        <tr key={f.field}><th scope="row">{label(f.field)}</th><td>{show(f.before)}</td><td>{show(f.after)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
              {data.item.content && (data.item.content.some((l) => l.op !== 'same')
                ? (
                  <pre className="diff" aria-label="Changes to the content">
                    {folded(data.item.content).map((l, i) => l.op === 'fold' ? (
                      <span key={i} className="diff-fold">{`… ${l.count} unchanged ${l.count === 1 ? 'line' : 'lines'}`}{'\n'}</span>
                    ) : (
                      <span key={i} className={`diff-${l.op}`}>
                        <span className="visually-hidden">{l.op === 'added' ? 'Added: ' : l.op === 'removed' ? 'Removed: ' : ''}</span>
                        {l.op === 'added' ? '+ ' : l.op === 'removed' ? '- ' : '  '}{l.text}{'\n'}
                      </span>
                    ))}
                  </pre>
                )
                : <p className="muted">The content changed, but not its text: for example, options, scores or layout. Compare its versions below.</p>)}
            </section>
          )}
          {data.dependencies.length > 0 && (
            <section aria-label="What it depends on">
              <h4>What it depends on</h4>
              <ul className="rows">
                {data.dependencies.map((d) => (
                  <li key={d.object.id}>
                    <span>
                      <button type="button" className="link" onClick={() => onOpen(d.object.id)}>{d.object.title}</button>
                      <span className="muted"> changed {when(d.changedAt)}</span>
                    </span>
                    <Mark marking={d.object.marking} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.baseline && (
            <section aria-label="Items in the plan">
              <h4>Items in the plan</h4>
              {baseline.length === 0 ? <p className="muted">The plan had no items.</p> : (
                <ul className="rows">
                  {baseline.map((b) => (
                    <li key={`${b.slot} ${b.object.id}`} className={`baseline-${b.state}`}>
                      <span>
                        {b.state === 'removed'
                          ? b.object.title
                          : <button type="button" className="link" onClick={() => onOpen(b.object.id)}>{b.object.title}</button>}
                        <span className={b.state === 'unchanged' ? 'muted' : 'warning-text'}> · {stateLabel[b.state]}</span>
                      </span>
                      <Mark marking={b.object.marking} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <p className="muted">{data.notice}</p>
        </div>
      )}
    </details>
  );
}

/** The plan's baseline in its header: who approved it, when, and how much has changed since. */
export function BaselineLine({ review, onOpen }: { review: Review | undefined; onOpen: () => void }) {
  if (!review || review.state !== 'approved') return null;
  const count = review.changes.baseline + review.changes.dependencies + (review.changes.item ? 1 : 0);
  return (
    <p className="baseline-line">
      Baseline approved by {review.decidedBy?.name} on {when(review.decidedAt)}
      {count > 0
        ? <> · <button type="button" className="link warning-text" onClick={onOpen}>{count === 1 ? '1 change' : `${count} changes`} since</button></>
        : <span className="muted"> · no changes since</span>}
    </p>
  );
}
