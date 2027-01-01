import { FIELD_KINDS, type FieldDef, type FieldKind, type ObjectType, schemaEvolutionProblems } from '@military/domain';
import { useEffect, useState } from 'react';
import { type AdminWorkspace, RequestError, request, useLoad } from './api.ts';

const KIND_LABELS: Record<FieldKind, string> = {
  text: 'Short text',
  longtext: 'Long text',
  number: 'Number',
  boolean: 'Yes or no',
  enum: 'Choice from a list',
  datetime: 'Date and time',
  mgrs: 'MGRS coordinate',
  geometry: 'Shape on the map',
  sidc: 'Unit symbol code',
};

/** A field as edited: choices as text, one per line, and whether it is already stored. */
interface Draft {
  key: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  retired: boolean;
  options: string;
  saved: boolean;
  /** Set once someone types a key, so the label stops changing it. */
  keyTouched: boolean;
}

const TYPE_KEY = /^[a-z][a-z0-9_]{0,62}$/;
const FIELD_KEY = /^[a-z][a-zA-Z0-9_]{0,62}$/;

const words = (label: string) => label.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
/** "Fuel state" becomes fuel_state for a type. */
export const typeKeyFor = (label: string) => words(label).join('_').toLowerCase().replace(/^[^a-z]+/, '').slice(0, 63);
/** "Fuel state" becomes fuelState for a field. */
export const fieldKeyFor = (label: string) =>
  words(label).map((w, i) => (i === 0 ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase())).join('').replace(/^[^a-z]+/, '').slice(0, 63);

const toDraft = (f: FieldDef): Draft => ({
  key: f.key, label: f.label, kind: f.kind, required: f.required ?? false, retired: f.retired ?? false,
  options: (f.options ?? []).join('\n'), saved: true, keyTouched: true,
});
const choices = (text: string) => [...new Set(text.split('\n').map((o) => o.trim()).filter(Boolean))];
const toField = (d: Draft): FieldDef => ({
  key: d.key,
  label: d.label.trim(),
  kind: d.kind,
  ...(d.required && { required: true }),
  ...(d.kind === 'enum' && { options: choices(d.options) }),
  ...(d.retired && { retired: true }),
});

/** Custom types for one workspace. Built-in types are shown for reference and cannot be changed. */
export function TypesPage({ workspaceId, onWorkspace }: { workspaceId: string | undefined; onWorkspace: (id: string) => void }) {
  const workspaces = useLoad(() => request<AdminWorkspace[]>('GET', '/admin/workspaces'), []);
  const mine = (workspaces.data ?? []).filter((w) => w.role === 'admin');
  const current = mine.find((w) => w.id === workspaceId) ?? mine[0];
  useEffect(() => {
    if (current && current.id !== workspaceId) onWorkspace(current.id);
  }, [current, workspaceId, onWorkspace]);
  const types = useLoad(() => (current ? request<ObjectType[]>('GET', `/workspaces/${current.id}/types`) : Promise.resolve([])), [current?.id]);
  const [open, setOpen] = useState<string | 'new'>();
  useEffect(() => setOpen(undefined), [current?.id]);

  if (workspaces.error) return <p className="error notice" role="alert">{workspaces.error}</p>;
  if (!workspaces.data) return <p className="notice">Loading…</p>;
  if (!current) return <p className="notice">You are not an admin of any workspace, so there are no types for you to change.</p>;
  const custom = (types.data ?? []).filter((t) => !t.builtIn);
  const builtIn = (types.data ?? []).filter((t) => t.builtIn);
  const editing = open === 'new' ? undefined : custom.find((t) => t.key === open);
  return (
    <div className="admin-split">
      <section aria-labelledby="types-heading">
        <div className="page-head">
          <h2 id="types-heading">Types</h2>
          <button type="button" onClick={() => setOpen('new')}>New type</button>
        </div>
        <div className="field">
          <label htmlFor="types-workspace">Workspace</label>
          <select id="types-workspace" value={current.id} onChange={(e) => onWorkspace(e.target.value)}>
            {mine.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </div>
        {types.error && <p className="error" role="alert">{types.error}</p>}
        <h3 className="admin-subhead">Custom types</h3>
        {!types.data ? <p>Loading…</p> : custom.length === 0 ? <p className="muted">None yet. Items here use the built-in types.</p> : (
          <ul className="admin-list" aria-label="Custom types">
            {custom.map((t) => (
              <li key={t.key}>
                <button type="button" className="item" aria-current={t.key === open ? 'true' : undefined} onClick={() => setOpen(t.key)}>
                  <span>{t.label}<span className="admin-sub">{t.key} · {t.fields.length} {t.fields.length === 1 ? 'field' : 'fields'} · version {t.version}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <details className="admin-builtin">
          <summary>Built-in types ({builtIn.length})</summary>
          <p className="muted">These come with military.core and cannot be changed here. Add a custom type for anything they do not cover.</p>
          <ul className="rows">
            {builtIn.map((t) => (
              <li key={t.key}><span>{t.label} <span className="admin-sub">{t.fields.filter((f) => !f.retired).map((f) => f.label).join(', ') || 'No fields'}</span></span></li>
            ))}
          </ul>
        </details>
      </section>
      {open ? (
        <TypeEditor
          key={`${current.id}:${open}:${editing?.version ?? 0}`}
          workspaceId={current.id}
          type={editing}
          taken={(types.data ?? []).map((t) => t.key)}
          onSaved={(saved) => { types.reload(); setOpen(saved.key); }}
          onClose={() => setOpen(undefined)}
        />
      ) : <p className="muted admin-empty">Choose a custom type to change it, or add a new one.</p>}
    </div>
  );
}

function TypeEditor({ workspaceId, type, taken, onSaved, onClose }: {
  workspaceId: string;
  type: ObjectType | undefined;
  taken: string[];
  onSaved: (type: ObjectType) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(type?.label ?? '');
  const [key, setKey] = useState(type?.key ?? '');
  const [keyTouched, setKeyTouched] = useState(Boolean(type));
  const [fields, setFields] = useState<Draft[]>(() => type?.fields.map(toDraft) ?? []);
  const [error, setError] = useState<{ message: string; lines: string[] }>();
  const [busy, setBusy] = useState(false);
  const creating = !type;

  const typeKey = keyTouched ? key : typeKeyFor(label);
  const next = fields.map(toField);
  // The same checks the server makes, shown before saving.
  const problems = [
    ...(creating && typeKey && !TYPE_KEY.test(typeKey) ? ['The type key must start with a letter and use lowercase letters, digits and underscores'] : []),
    ...(creating && taken.includes(typeKey) ? [`There is already a type with the key "${typeKey}"`] : []),
    ...fields.flatMap((f, i) => [
      ...(!f.label.trim() ? [`Field ${i + 1} needs a label`] : []),
      ...(f.label.trim() && !FIELD_KEY.test(f.key) ? [`The key for "${f.label}" must start with a lowercase letter and use letters, digits and underscores`] : []),
      ...(f.kind === 'enum' && choices(f.options).length === 0 ? [`"${f.label || `Field ${i + 1}`}" needs at least one choice`] : []),
    ]),
    ...(new Set(fields.map((f) => f.key)).size !== fields.length ? ['Each field needs its own key'] : []),
    ...schemaEvolutionProblems(type?.fields ?? [], next),
  ];
  // Stored fields may come back with their properties in another order, so both sides are compared the same way.
  const unchanged = type && label.trim() === type.label && JSON.stringify(next) === JSON.stringify(type.fields.map((f) => toField(toDraft(f))));
  const newlyRequired = fields.some((f) => f.required && !f.retired && !type?.fields.find((o) => o.key === f.key)?.required);

  const change = (i: number, patch: Partial<Draft>) =>
    setFields((all) => all.map((f, j) => {
      if (j !== i) return f;
      const merged = { ...f, ...patch };
      if (patch.label !== undefined && !f.keyTouched && !f.saved) merged.key = fieldKeyFor(patch.label);
      return merged;
    }));
  const move = (i: number, by: number) =>
    setFields((all) => {
      const copy = [...all];
      const [field] = copy.splice(i, 1);
      copy.splice(i + by, 0, field!);
      return copy;
    });

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const saved = await request<ObjectType>('PUT', `/workspaces/${workspaceId}/types/${typeKey}`, {
        label: label.trim(), fields: next, expectedVersion: type?.version ?? 0,
      });
      onSaved(saved);
    } catch (e) {
      const lines = e instanceof RequestError ? [...e.problems, ...e.issues.map((i) => `${i.field}: ${i.message}`)] : [];
      setError({ message: (e as Error).message, lines });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="admin-detail type-editor"
      aria-labelledby="type-heading"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="page-head">
        <h2 id="type-heading">{creating ? 'New type' : type.label}</h2>
        <button type="button" className="quiet" onClick={onClose}>Close</button>
      </div>
      {!creating && (
        <p className="muted">Items already stored must stay readable, so a saved field can be retired but not removed, and keeps its kind. A list of choices can grow, but not lose a choice.</p>
      )}
      <div className="field">
        <label htmlFor="type-label">Name</label>
        <input id="type-label" value={label} required maxLength={200} onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="type-key">Key {creating ? <span className="muted">(used in the API and exports; cannot be changed later)</span> : <span className="muted">(cannot be changed)</span>}</label>
        <input
          id="type-key"
          value={typeKey}
          readOnly={!creating}
          maxLength={63}
          onChange={(e) => { setKey(e.target.value); setKeyTouched(true); }}
        />
      </div>

      <h3>Fields</h3>
      {fields.length === 0 && <p className="muted">No fields yet. Every item has a title and a marking without any.</p>}
      <ol className="type-fields" aria-label="Fields">
        {fields.map((f, i) => (
          <li key={i} className={f.retired ? 'type-field retired' : 'type-field'} aria-label={f.label || `Field ${i + 1}`}>
            <div className="type-field-row">
              <div className="field">
                <label htmlFor={`f${i}-label`}>Label</label>
                <input id={`f${i}-label`} value={f.label} maxLength={200} onChange={(e) => change(i, { label: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor={`f${i}-key`}>Key</label>
                <input id={`f${i}-key`} value={f.key} readOnly={f.saved} maxLength={63} onChange={(e) => change(i, { key: e.target.value, keyTouched: true })} />
              </div>
              <div className="field">
                <label htmlFor={`f${i}-kind`}>Kind</label>
                <select id={`f${i}-kind`} value={f.kind} disabled={f.saved} onChange={(e) => change(i, { kind: e.target.value as FieldKind })}>
                  {FIELD_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
                </select>
              </div>
            </div>
            {f.kind === 'enum' && (
              <div className="field">
                <label htmlFor={`f${i}-options`}>Choices <span className="muted">(one per line)</span></label>
                <textarea id={`f${i}-options`} rows={Math.min(8, Math.max(3, f.options.split('\n').length + 1))} value={f.options} onChange={(e) => change(i, { options: e.target.value })} />
              </div>
            )}
            <div className="type-field-row type-field-actions">
              <label className="admin-check">
                <input type="checkbox" checked={f.required} disabled={f.retired} onChange={(e) => change(i, { required: e.target.checked })} />
                <span>Required</span>
              </label>
              {f.saved && (
                <label className="admin-check">
                  <input type="checkbox" checked={f.retired} onChange={(e) => change(i, { retired: e.target.checked })} />
                  <span>Retired <span className="muted">· hidden from forms; stored values are kept</span></span>
                </label>
              )}
              <span className="type-field-move">
                <button type="button" disabled={i === 0} aria-label={`Move ${f.label || `field ${i + 1}`} up`} onClick={() => move(i, -1)}>↑</button>
                <button type="button" disabled={i === fields.length - 1} aria-label={`Move ${f.label || `field ${i + 1}`} down`} onClick={() => move(i, 1)}>↓</button>
                {!f.saved && <button type="button" onClick={() => setFields((all) => all.filter((_, j) => j !== i))}>Remove</button>}
              </span>
            </div>
          </li>
        ))}
      </ol>
      <p>
        <button
          type="button"
          onClick={() => setFields((all) => [...all, { key: '', label: '', kind: 'text', required: false, retired: false, options: '', saved: false, keyTouched: false }])}
        >
          Add a field
        </button>
      </p>
      {newlyRequired && !creating && (
        <p className="admin-note" role="note">Items saved before a field was required must have it filled in at their next edit.</p>
      )}
      {problems.length > 0 && (
        <ul className="error type-problems" aria-label="Problems">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
      {error && (
        <div className="error" role="alert">
          <p>{error.message}</p>
          {error.lines.length > 0 && <ul>{error.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy || !label.trim() || !typeKey || problems.length > 0 || unchanged}>
          {creating ? 'Create type' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}
