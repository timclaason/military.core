import { type ArtifactKind, isArtifact } from '@military/content';
import { type Marking, type ObjectType, allowsEndpoints } from '@military/domain';
import { type FormEvent, useEffect, useState } from 'react';
import { Artifact, Versions } from './Artifact.tsx';
import {
  type Me, type PlanObject, type Workspace,
  RequestError, call, routes, useLoad,
} from './api.ts';
import { Fields, Mark, MarkingInput, UnitSymbol, useLive, useVocabulary } from '@military/react';
import { type PendingComment, Comments } from './Comments.tsx';

interface Props {
  me: Me;
  workspace: Workspace;
  types: ObjectType[];
  objects: PlanObject[];
  onSelect: (id: string) => void;
  onChanged: () => void;
}

export const issueMap = (error: unknown) =>
  error instanceof RequestError ? Object.fromEntries(error.issues.map((i) => [i.field, i.message])) : {};

export function CreateObject({ me, workspace, types, objects, onSelect, onChanged, planId, initialType, defaultMarking, onCancel }: Props & {
  /** Creates the item in this plan. */
  planId?: string | undefined;
  initialType?: string | undefined;
  defaultMarking?: Marking | undefined;
  onCancel?: (() => void) | undefined;
}) {
  const vocabulary = useVocabulary();
  const creatable = types.filter((t) => t.key !== 'plan');
  const [typeKey, setTypeKey] = useState(() =>
    creatable.some((t) => t.key === initialType) ? initialType! : creatable.some((t) => t.key === 'task') ? 'task' : creatable[0]?.key ?? '',
  );
  const [title, setTitle] = useState('');
  const [data, setData] = useState({});
  const [marking, setMarking] = useState<Marking>(defaultMarking ?? vocabulary.lowestMarking);
  const [start, setStart] = useState('template:blank');
  const [error, setError] = useState<unknown>();
  const artifact = isArtifact(typeKey);
  const copies = objects.filter((o) => o.type === typeKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const base = { workspaceId: workspace.id, type: typeKey, title, marking };
    const [source, value] = start.split(':');
    try {
      const from = artifact ? { [source!]: value } : { data };
      const created = planId
        ? (await call(routes.createInPlan, { params: { id: planId }, body: { type: typeKey, title, marking, ...from } })).object
        : artifact
          ? await call(routes.createArtifact, { body: { ...base, type: typeKey as ArtifactKind, [source!]: value } })
          : await call(routes.createObject, { body: { ...base, data } });
      onChanged();
      onSelect(created.id);
    } catch (e) {
      setError(e);
    }
  }
  return (
    <form onSubmit={submit}>
      <h2>{planId ? `New ${types.find((t) => t.key === typeKey)?.label.toLowerCase() ?? 'item'} in this plan` : 'New item'}</h2>
      <div className="field">
        <label htmlFor="new-type">Type</label>
        <select id="new-type" value={typeKey} onChange={(e) => { setTypeKey(e.target.value); setData({}); setStart('template:blank'); setError(undefined); }}>
          {/* Plans are made on the Plans page, which asks for their process. */}
          {creatable.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="new-title">Title</label>
        <input id="new-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      {artifact ? (
        <div className="field">
          <label htmlFor="new-start">Start from</label>
          <select id="new-start" value={start} onChange={(e) => setStart(e.target.value)}>
            {typeKey === 'document'
              ? vocabulary.documentTemplates.map((t) => <option key={t.key} value={`template:${t.key}`}>{t.label}</option>)
              : <option value="template:blank">{typeKey === 'course_of_action' ? 'Empty timeline' : typeKey === 'decision_matrix' ? 'Common criteria' : `Blank ${typeKey}`}</option>}
            {copies.map((o) => <option key={o.id} value={`copyFrom:${o.id}`}>Copy of {o.title}</option>)}
          </select>
        </div>
      ) : (
        <Fields fields={types.find((t) => t.key === typeKey)?.fields ?? []} data={data} onChange={setData} errors={issueMap(error)} />
      )}
      <MarkingInput value={marking} onChange={setMarking} holder={me} />
      {error instanceof Error && <p className="error" role="alert">{error.message}</p>}
      <p className="actions">
        <button className="primary">Create</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </p>
    </form>
  );
}

function Editor({ object: latest, me, workspace, types, onSaved, onDeleted }: Props & {
  object: PlanObject;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const vocabulary = useVocabulary();
  // The revision being edited. Other people's changes do not replace it while there are unsaved edits.
  const [object, setObject] = useState(latest);
  const [title, setTitle] = useState(object.title);
  const [data, setData] = useState(object.data);
  const [marking, setMarking] = useState(object.marking);
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>();
  const canEdit = workspace.role !== 'viewer';
  const lowering = vocabulary.isDowngrade(object.marking, marking);
  const dirty = JSON.stringify([title, data, marking]) !== JSON.stringify([object.title, object.data, object.marking]);
  const stale = latest.revision !== object.revision;
  const adopt = (next: PlanObject) => {
    setObject(next);
    setTitle(next.title);
    setData(next.data);
    setMarking(next.marking);
    setNote('');
    setError(undefined);
  };
  useEffect(() => {
    if (stale && !dirty) adopt(latest);
  }, [latest, stale, dirty]);

  async function run(work: () => Promise<unknown>, done: () => void) {
    try {
      await work();
      done();
    } catch (e) {
      setError(e);
      // Fetches the newer revision, so the choice to load it can be offered.
      if (e instanceof RequestError && e.status === 409) onSaved();
    }
  }
  const save = (event: FormEvent) => {
    event.preventDefault();
    const body = { expectedRevision: object.revision, title, data, marking, ...(note.trim() ? { note } : {}) };
    void run(async () => adopt(await call(routes.updateObject, { params: { id: object.id }, body })), onSaved);
  };
  const remove = () => {
    if (!confirm(`Delete "${object.title}"?`)) return;
    void run(() => call(routes.deleteObject, { params: { id: object.id }, query: { expectedRevision: object.revision } }), onDeleted);
  };
  return (
    <form onSubmit={save}>
      <fieldset disabled={!canEdit} className="plain">
        <div className="field">
          <label htmlFor="title">Title</label>
          <input id="title" required value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <Fields
          fields={types.find((t) => t.key === object.type)?.fields ?? []}
          data={data}
          onChange={setData}
          errors={issueMap(error)}
        />
        <MarkingInput value={marking} onChange={setMarking} holder={me} />
        <div className="field">
          <label htmlFor="note">Change note{lowering && ' (required to lower the marking)'}</label>
          <input id="note" required={lowering} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {error instanceof Error && (
          <p className="error" role="alert">
            {error.message}
          </p>
        )}
        {stale && dirty && (
          <p role="status">
            Someone else changed this while you were editing.{' '}
            <button type="button" onClick={() => adopt(latest)}>Discard my changes and load the latest</button>
          </p>
        )}
        {canEdit && (
          <p className="actions">
            <button className="primary">Save</button>
            <button type="button" onClick={remove}>Delete</button>
          </p>
        )}
      </fieldset>
    </form>
  );
}

function AddRelationship({ object, objects, onAdded }: { object: PlanObject; objects: PlanObject[]; onAdded: () => void }) {
  const [kindKey, setKindKey] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const vocabulary = useVocabulary();
  const kind = vocabulary.relationship(kindKey);
  const options = kind ? objects.filter((o) => o.id !== object.id && allowsEndpoints(kind, object.type, o.type)) : [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await call(routes.createRelationship, { body: { kind: kindKey, from: object.id, to: target } });
      setTarget('');
      setError('');
      onAdded();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <form onSubmit={submit} className="add-link">
      <select aria-label="Relationship" required value={kindKey} onChange={(e) => { setKindKey(e.target.value); setTarget(''); }}>
        <option value="">This item…</option>
        {vocabulary.relationships.filter((k) => !k.automatic).filter((k) => !k.from || k.from.includes(object.type)).map((k) => (
          <option key={k.key} value={k.key}>{k.label}</option>
        ))}
      </select>
      <select aria-label="Related item" required value={target} disabled={!kind} onChange={(e) => setTarget(e.target.value)}>
        <option value="">Choose an item</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
      </select>
      <button>Add</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

export function Detail(props: Props & { id: string; onMarking: (m: Marking) => void; onClose: () => void }) {
  const { id, workspace, objects, onSelect, onChanged, onMarking, onClose } = props;
  const vocabulary = useVocabulary();
  const { data, error, reload } = useLoad(async () => {
    const object = await call(routes.object, { params: { id } });
    const [related, impact, revisions, comments, members, versions, { role }] = await Promise.all([
      call(routes.relationships, { params: { id } }),
      call(routes.impact, { params: { id } }),
      call(routes.revisions, { params: { id } }),
      call(routes.comments, { params: { id } }),
      // The people who can see the item, to mention: those its plan is shared with, or its workspace's members.
      object.planId
        ? call(routes.sharing, { params: { id: object.planId } }).then((s) => s.people)
        : call(routes.members, { params: { id: object.workspaceId } }),
      isArtifact(object.type) ? call(routes.versions, { params: { id } }) : [],
      call(routes.itemRole, { params: { id } }),
    ]);
    return { object, related, impact, revisions, comments, members, versions, role };
  }, [id]);
  const live = useLive();
  useEffect(() => live.subscribe((e) => { if (e.t === 'changed') reload(); }), [live, reload]);
  const [pending, setPending] = useState<PendingComment>();
  const [focus, setFocus] = useState<{ key: string }>();
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    if (!data) return;
    onMarking(
      vocabulary.combineMarkings([
        data.object.marking,
        ...data.related.map((r) => r.object.marking),
        ...data.impact.affected.map((a) => a.object.marking),
        ...[...data.revisions, ...data.comments, ...data.versions].map((r) => r.marking),
      ]),
    );
  }, [data, onMarking, vocabulary]);

  if (error && !data) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p>Loading…</p>;
  const { object, related, impact, revisions, comments, members, versions, role } = data;
  // What may be done to the item follows its plan's sharing, or for an item in no plan, its workspace.
  const canEdit = role !== 'viewer';
  const changed = () => { reload(); onChanged(); };
  const act = (work: Promise<unknown>) =>
    work.then(() => { setActionError(''); changed(); }, (e: Error) => setActionError(e.message));
  const names = new Map([object, ...impact.affected.map((a) => a.object)].map((o) => [o.id, o.title]));
  const itemButton = (o: PlanObject) => (
    <button type="button" className="link" onClick={() => onSelect(o.id)}>{o.title}</button>
  );

  const editor = <Editor {...props} workspace={{ ...workspace, role }} object={object} onSaved={changed} onDeleted={() => { onChanged(); onClose(); }} />;

  return (
    <article>
      <header className="detail-head">
        <UnitSymbol code={object.data.sidc} size={36} />
        <h2>{object.title}</h2>
        <Mark marking={object.marking} />
      </header>
      {actionError && <p className="error" role="alert">{actionError}</p>}
      {isArtifact(object.type) ? (
        <>
          <Artifact object={object} userName={props.me.displayName} comments={comments} focus={focus} onComment={(p) => { pending?.cancel(); setPending(p); }} />
          <details>
            <summary>{object.type === 'course_of_action' ? 'Title, concept, status and marking' : 'Title, summary and marking'}</summary>
            {editor}
          </details>
        </>
      ) : editor}

      <Comments
        objectId={id}
        marking={object.marking}
        comments={comments}
        members={members}
        me={props.me}
        canEdit={canEdit}
        pending={pending}
        onPendingDone={() => setPending(undefined)}
        onShow={(anchor) => {
          if (object.type !== 'document') setFocus({ key: anchor });
          else document.querySelector(`[data-comment="${CSS.escape(anchor)}"]`)?.scrollIntoView({ block: 'center' });
        }}
        onChanged={changed}
      />
      {isArtifact(object.type) && <Versions object={object} versions={versions} canEdit={canEdit} onChanged={changed} />}

      <section>
        <h3>Relationships</h3>
        {related.length === 0 && <p className="muted">None yet.</p>}
        <ul className="rows">
          {related.map((r) => {
            const label = vocabulary.relationship(r.kind)?.label ?? r.kind;
            return (
              <li key={r.id}>
                <span>{r.direction === 'out' ? <>This {label} {itemButton(r.object)}</> : <>{itemButton(r.object)} {label} this</>}</span>
                <Mark marking={r.object.marking} />
                {canEdit && !vocabulary.relationship(r.kind)?.automatic && (
                  <button type="button" aria-label={`Remove relationship with ${r.object.title}`} onClick={() => act(call(routes.removeRelationship, { params: { id: r.id } }))}>
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {canEdit && <AddRelationship key={object.id} object={object} objects={objects} onAdded={changed} />}
      </section>

      <section>
        <h3>If this changes, review</h3>
        {impact.affected.length === 0 && <p className="muted">Nothing depends on this item.</p>}
        <ul className="rows">
          {impact.affected.map((a) => (
            <li key={a.object.id}>
              <span>
                {itemButton(a.object)}{' '}
                <span className="muted">
                  {a.depth === 1 ? 'directly' : `through ${names.get(a.via.objectId) ?? 'another item'}`}
                </span>
              </span>
              <Mark marking={a.object.marking} />
            </li>
          ))}
        </ul>
        <p className="muted">{impact.notice}</p>
      </section>

      <section>
        <h3>{isArtifact(object.type) ? 'Title and marking history' : 'History'}</h3>
        <ul className="rows">
          {revisions.map((r) => (
            <li key={r.revision}>
              <span>
                {r.revision}. {r.title}{' '}
                <span className="muted">
                  {r.author}, <time dateTime={r.createdAt}>{r.createdAt.slice(0, 16).replace('T', ' ')}Z</time>
                  {r.note && `: ${r.note}`}
                </span>
              </span>
              <Mark marking={r.marking} />
              {canEdit && r.revision !== object.revision && (
                <button
                  type="button"
                  aria-label={`Restore revision ${r.revision}`}
                  onClick={() => act(call(routes.restoreRevision, { params: { id }, body: { revision: r.revision, expectedRevision: object.revision } }))}
                >
                  Restore
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}
