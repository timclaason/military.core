import type { ExportFormat } from '@military/api';
import { type ArtifactKind, isArtifact } from '@military/content';
import { Suspense, lazy, useMemo, useState } from 'react';
import { type Comment, type PlanObject, type Version, download, call, routes, useLoad } from './api.ts';
import type { Channel } from '@military/client';
import { loadCoaEditor, loadMapEditor } from './maps.ts';
import { DocumentEditor, Mark, MatrixEditor, type PendingComment, SheetEditor, useChannel, useCollaborators } from '@military/react';

/** Loaded on demand, because the map library is large. */
const MapEditor = lazy(loadMapEditor);
const CoaEditor = lazy(loadCoaEditor);
const EXPORTS: Record<ArtifactKind, ExportFormat[]> = { document: ['docx'], spreadsheet: ['xlsx', 'csv'], map: ['geojson', 'kml'], course_of_action: ['csv', 'kml'], decision_matrix: ['docx', 'xlsx'] };

function Status({ channel }: { channel: Channel }) {
  const people = useCollaborators(channel);
  const text =
    channel.status !== 'open'
      ? channel.unsaved ? 'Offline. Your edits are kept in this tab until the connection returns.' : 'Connecting…'
      : !channel.canEdit ? 'View only' : channel.unsaved ? 'Saving…' : 'Saved';
  return (
    <div className="status">
      <span role="status">{text}</span>
      {people.map((p) => <span key={p.client} className="person" style={{ background: p.color }}>{p.name}</span>)}
    </div>
  );
}

function Export({ object }: { object: PlanObject }) {
  const [error, setError] = useState('');
  const save = (format: ExportFormat) => download(routes.exportArtifact, { params: { id: object.id }, query: { format } }).then(() => setError(''), (e: Error) => setError(e.message));
  return (
    <>
      {(isArtifact(object.type) ? EXPORTS[object.type] : []).map((f) => (
        <button key={f} type="button" onClick={() => save(f)}>Export .{f}</button>
      ))}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

export function Versions({ object, versions, canEdit, onChanged }: {
  object: PlanObject;
  versions: Version[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [viewing, setViewing] = useState<number>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const preview = useLoad(
    async () => (viewing ? call(routes.versionText, { params: { id: object.id, version: viewing } }) : null),
    [object.id, viewing],
  );
  const act = (work: Promise<unknown>) => work.then(() => { setError(''); setNote(''); onChanged(); }, (e: Error) => setError(e.message));
  return (
    <section>
      <h3>Versions</h3>
      <p className="muted">A version is also saved automatically after an editing session.</p>
      {canEdit && (
        <form className="add-link" onSubmit={(e) => { e.preventDefault(); void act(call(routes.saveVersion, { params: { id: object.id }, body: { note } })); }}>
          <input aria-label="Version note" placeholder="Describe this version" required value={note} onChange={(e) => setNote(e.target.value)} />
          <button>Save version</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="rows">
        {versions.map((v) => (
          <li key={v.version}>
            <span>
              {v.version}. {v.note ?? 'Saved automatically'}{' '}
              <span className="muted">{v.authors.join(', ')}, {v.createdAt.slice(0, 16).replace('T', ' ')}Z</span>
            </span>
            <Mark marking={v.marking} />
            <button type="button" aria-expanded={viewing === v.version} aria-label={`View version ${v.version}`} onClick={() => setViewing(viewing === v.version ? undefined : v.version)}>
              {viewing === v.version ? 'Hide' : 'View'}
            </button>
            {canEdit && (
              <button type="button" aria-label={`Restore version ${v.version}`} onClick={() => act(call(routes.restoreVersion, { params: { id: object.id, version: v.version } }))}>
                Restore
              </button>
            )}
          </li>
        ))}
      </ul>
      {viewing && preview.data && <pre className="preview" aria-label={`Text of version ${viewing}`}>{preview.data.text || '(empty)'}</pre>}
      {preview.error && <p className="error" role="alert">{preview.error}</p>}
    </section>
  );
}

export function Artifact({ object, userName, comments, focus, onComment }: {
  object: PlanObject;
  userName: string;
  comments: Comment[];
  focus: { key: string } | undefined;
  onComment: (pending: PendingComment) => void;
}) {
  const channel = useChannel(object.id);
  const open = useMemo(() => new Set(comments.filter((c) => !c.threadId && !c.resolvedAt && c.anchor).map((c) => c.anchor!)), [comments]);
  if (!channel || (!channel.ready && channel.status !== 'closed')) return <p>Opening…</p>;
  if (channel.status === 'closed') return <p className="error" role="alert">You no longer have access to this content.</p>;
  return (
    <div className="artifact">
      <div className="artifact-bar">
        <Status channel={channel} />
        <Export object={object} />
      </div>
      {object.type === 'document' ? (
        <DocumentEditor channel={channel} onComment={onComment} />
      ) : object.type === 'decision_matrix' ? (
        <MatrixEditor objectId={object.id} channel={channel} commented={open} onComment={onComment} focusCell={focus} />
      ) : object.type === 'course_of_action' ? (
        <Suspense fallback={<p>Loading the map…</p>}>
          <CoaEditor objectId={object.id} channel={channel} commented={open} onComment={onComment} focusCell={focus} />
        </Suspense>
      ) : object.type === 'map' ? (
        <Suspense fallback={<p>Loading the map…</p>}>
          <MapEditor channel={channel} userName={userName} commented={open} onComment={onComment} focusCell={focus} />
        </Suspense>
      ) : (
        <SheetEditor channel={channel} commented={open} onComment={onComment} focusCell={focus} />
      )}
    </div>
  );
}
