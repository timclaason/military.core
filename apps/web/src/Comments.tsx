import type { Marking } from '@military/domain';
import { type FormEvent, useState } from 'react';
import { type Comment, type Me, type Member, call, routes } from './api.ts';
import { Mark, type PendingComment } from '@military/react';

export type { PendingComment };

const when = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')}Z`;

function Compose({ objectId, members, threadId, pending, label, onDone, onCancel }: {
  objectId: string;
  members: Member[];
  threadId?: string;
  pending?: PendingComment | undefined;
  label: string;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [body, setBody] = useState('');
  const [decision, setDecision] = useState(false);
  const [mentions, setMentions] = useState<string[]>([]);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await call(routes.addComment, {
        params: { id: objectId },
        body: { body, kind: decision ? 'decision' : 'comment', mentions, threadId, anchor: pending?.anchor, quote: pending?.quote },
      });
      setBody('');
      setDecision(false);
      setMentions([]);
      setError('');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <form onSubmit={submit} className="compose">
      {pending && <blockquote>{pending.quote}</blockquote>}
      <textarea aria-label={label} placeholder={label} required rows={2} autoFocus={!!pending} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="compose-row">
        <select
          aria-label="Notify someone"
          value=""
          onChange={(e) => e.target.value && setMentions([...mentions, e.target.value])}
        >
          <option value="">Notify…</option>
          {members.filter((m) => !mentions.includes(m.userId)).map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
        </select>
        {mentions.map((id) => {
          const member = members.find((m) => m.userId === id);
          return (
            <button key={id} type="button" aria-label={`Do not notify ${member?.displayName}`} onClick={() => setMentions(mentions.filter((m) => m !== id))}>
              {member?.displayName} ×
            </button>
          );
        })}
        <label className="inline">
          <input type="checkbox" checked={decision} onChange={(e) => setDecision(e.target.checked)} /> Record as a decision
        </label>
        <button className="primary">{threadId ? 'Reply' : 'Comment'}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
      {mentions.length > 0 && <p className="muted">People who cannot see this item will not be notified.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

const Entry = ({ comment, marking }: { comment: Comment; marking: Marking }) => (
  <div className="comment">
    <p className="muted">
      {comment.kind === 'decision' && <strong className="decision">Decision</strong>} {comment.author},{' '}
      <time dateTime={comment.createdAt}>{when(comment.createdAt)}</time>{' '}
      {JSON.stringify(comment.marking) !== JSON.stringify(marking) && <Mark marking={comment.marking} />}
    </p>
    <p className="comment-body">{comment.body}</p>
  </div>
);

export function Comments({ objectId, marking, comments, members, me, canEdit, pending, onPendingDone, onShow, onChanged }: {
  objectId: string;
  marking: Marking;
  comments: Comment[];
  members: Member[];
  me: Me;
  canEdit: boolean;
  pending?: PendingComment | undefined;
  onPendingDone?: () => void;
  onShow?: (anchor: string) => void;
  onChanged: () => void;
}) {
  const [replying, setReplying] = useState<string>();
  const [showResolved, setShowResolved] = useState(false);
  const [error, setError] = useState('');
  const threads = comments.filter((c) => !c.threadId);
  const resolvedCount = threads.filter((t) => t.resolvedAt).length;
  const others = members.filter((m) => m.subject !== me.subject);
  const done = () => { setReplying(undefined); onPendingDone?.(); onChanged(); };
  const resolve = (thread: Comment) =>
    call(routes.setResolved, { params: { id: thread.id }, body: { resolved: !thread.resolvedAt } })
      .then(() => { setError(''); onChanged(); }, (e: Error) => setError(e.message));

  return (
    <section>
      <h3>Comments</h3>
      {error && <p className="error" role="alert">{error}</p>}
      {pending && (
        <Compose
          key={pending.anchor}
          objectId={objectId}
          members={others}
          pending={pending}
          label="Comment on this"
          onDone={done}
          onCancel={() => { pending.cancel(); onPendingDone?.(); }}
        />
      )}
      {threads.filter((t) => showResolved || !t.resolvedAt).map((thread) => (
        <div key={thread.id} className="thread">
          {thread.quote && (
            <blockquote>
              {onShow && thread.anchor ? <button type="button" className="link" onClick={() => onShow(thread.anchor!)}>{thread.quote}</button> : thread.quote}
            </blockquote>
          )}
          <Entry comment={thread} marking={marking} />
          {comments.filter((c) => c.threadId === thread.id).map((c) => <Entry key={c.id} comment={c} marking={marking} />)}
          {thread.resolvedAt && <p className="muted">Resolved by {thread.resolvedBy}, {when(thread.resolvedAt)}</p>}
          {canEdit && (replying === thread.id ? (
            <Compose objectId={objectId} members={others} threadId={thread.id} label="Reply" onDone={done} onCancel={() => setReplying(undefined)} />
          ) : (
            <p className="actions">
              <button type="button" onClick={() => setReplying(thread.id)}>Reply</button>
              <button type="button" onClick={() => resolve(thread)}>{thread.resolvedAt ? 'Reopen' : 'Resolve'}</button>
            </p>
          ))}
        </div>
      ))}
      {threads.length === 0 && !pending && <p className="muted">None yet.</p>}
      {resolvedCount > 0 && (
        <button type="button" className="link" onClick={() => setShowResolved(!showResolved)}>
          {showResolved ? 'Hide resolved' : `Show ${resolvedCount} resolved`}
        </button>
      )}
      {canEdit && !pending && !replying && <Compose objectId={objectId} members={others} label="Add a comment" onDone={done} />}
    </section>
  );
}
