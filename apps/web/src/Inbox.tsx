import type { Marking } from '@military/domain';
import { useEffect, useState } from 'react';
import { Mark, useLive } from '@military/react';
import { type Notification, type Waiting, request, useLoad } from './api.ts';
import { WaitingList } from './Review.tsx';

/** One shared value, so that effects do not see a new empty list on every render. */
const NONE: Notification[] = [];
const NOTHING: Waiting[] = [];
const NO_MARKINGS: Marking[] = [];

const EVENT: Record<string, string> = {
  submitted: 'asked for your review of',
  approved: 'approved',
  sent_back: 'sent back',
  revoked: 'withdrew the approval of',
  changed: 'changed',
};
const said = (n: Notification) =>
  n.event ? EVENT[n.event] ?? 'updated the review of' : n.reason === 'mention' ? 'mentioned you on' : 'replied on';

export function Inbox({ onOpen, onItems }: {
  /** `planId` opens the item in its plan, for review notices. */
  onOpen: (workspaceId: string, objectId: string, planId?: string) => void;
  /** Reports the markings of what is on screen, for the page marking. */
  onItems: (markings: Marking[]) => void;
}) {
  const live = useLive();
  const [shown, setShown] = useState(false);
  const { data = NONE, reload } = useLoad(() => request<Notification[]>('GET', '/inbox'), []);
  const { data: waiting = NOTHING, reload: reloadWaiting } = useLoad(() => request<Waiting[]>('GET', '/reviews/waiting'), []);
  useEffect(
    () => live.subscribe((e) => { if (e.t === 'inbox' || e.t === 'changed') { reload(); reloadWaiting(); } }),
    [live, reload, reloadWaiting],
  );
  useEffect(
    () => onItems(shown ? [...data, ...waiting].flatMap((n) => [n.marking, n.object.marking]) : NO_MARKINGS),
    [shown, data, waiting, onItems],
  );
  const unread = data.filter((n) => !n.read);
  const read = (ids: string[]) => request('POST', '/inbox/read', { ids }).then(reload, () => {});
  return (
    <div className="inbox">
      <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>
        Inbox{unread.length > 0 && ` (${unread.length} new)`}{waiting.length > 0 && ` · ${waiting.length} waiting`}
      </button>
      {shown && (
        <div className="inbox-panel" role="region" aria-label="Inbox">
          <WaitingList items={waiting} onOpen={(w) => { setShown(false); onOpen(w.object.workspaceId, w.object.id, w.plan.id); }} />
          {data.length === 0 && waiting.length === 0 && <p className="muted">Mentions, replies and reviews will appear here.</p>}
          {waiting.length > 0 && data.length > 0 && <h3 className="inbox-head">Notices</h3>}
          <ul className="rows">
            {data.map((n) => (
              <li key={n.id}>
                <span>
                  {!n.read && <strong>New. </strong>}
                  {n.event !== 'changed' && <>{n.author} {said(n)}{' '}</>}
                  <button
                    type="button"
                    className="link"
                    onClick={() => { void read([n.id]); setShown(false); onOpen(n.object.workspaceId, n.object.id, n.planId ?? undefined); }}
                  >
                    {n.object.title}
                  </button>
                  {n.event === 'changed' && <> changed since it was approved{n.author && <> (a change by {n.author})</>}.</>}
                  <span className="muted"> {n.body.slice(0, 140)}</span>
                </span>
                <Mark marking={n.marking} />
              </li>
            ))}
          </ul>
          {unread.length > 0 && <button type="button" onClick={() => read(unread.map((n) => n.id))}>Mark all read</button>}
        </div>
      )}
    </div>
  );
}
