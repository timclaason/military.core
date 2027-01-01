import { type FieldDef, type Level, type Marking, type ObjectData, type Vocabulary, formatField, formatMarking } from '@military/domain';
import ms from 'milsymbol';
import type { CSSProperties } from 'react';
import { useVocabulary } from './context.tsx';

/** A level the vocabulary lacks is shown in neutral colours. */
const UNKNOWN = { background: '#595959', color: '#fff' };

/** The level's colours from the vocabulary, and a class such as `level-top-secret` for styling of your own. */
function levelLook(vocabulary: Vocabulary, level: Level): { className: string; style: CSSProperties } {
  const { background, color } = vocabulary.level(level) ?? UNKNOWN;
  return { className: `level-${level.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, style: { background, color } };
}

export function Mark({ marking }: { marking: Marking }) {
  const { className, style } = levelLook(useVocabulary(), marking.level);
  return <span className={`mark ${className}`} style={style}>{formatMarking(marking)}</span>;
}

export function Banner({ marking }: { marking: Marking }) {
  const { className, style } = levelLook(useVocabulary(), marking.level);
  return (
    <div className={`banner ${className}`} style={style} role="note" aria-label="Highest marking on this page">
      {formatMarking(marking)}
    </div>
  );
}

/** Draws a MIL-STD-2525 symbol. `anchor` is the pixel that belongs on the unit's position. */
export function symbolFor(code: unknown, size: number): { url: string; anchor: { x: number; y: number } } | undefined {
  if (typeof code !== 'string' || !code) return undefined;
  const symbol = new ms.Symbol(code, { size });
  return symbol.isValid() ? { url: symbol.toDataURL(), anchor: symbol.getAnchor() } : undefined;
}

export function UnitSymbol({ code, size = 22 }: { code: unknown; size?: number }) {
  const symbol = symbolFor(code, size);
  return symbol ? <img className="symbol" src={symbol.url} alt="" /> : null;
}

export function MarkingInput({ value, onChange, holder }: { value: Marking; onChange: (m: Marking) => void; holder: Marking }) {
  const allowed = useVocabulary().levelsUpTo(holder.level);
  return (
    <fieldset className="marking">
      <legend>Marking</legend>
      <select
        aria-label="Classification level"
        value={value.level}
        onChange={(e) => onChange({ ...value, level: e.target.value as Level })}
      >
        {allowed.map((level) => (
          <option key={level}>{level}</option>
        ))}
      </select>
      {holder.caveats.map((caveat) => (
        <label key={caveat} className="inline">
          <input
            type="checkbox"
            checked={value.caveats.includes(caveat)}
            onChange={(e) =>
              onChange({
                ...value,
                caveats: e.target.checked ? [...value.caveats, caveat] : value.caveats.filter((c) => c !== caveat),
              })
            }
          />
          {caveat}
        </label>
      ))}
    </fieldset>
  );
}

function Control({ field, id, value, onChange }: { field: FieldDef; id: string; value: unknown; onChange: (v: unknown) => void }) {
  const text = value === undefined || value === null ? '' : String(value);
  switch (field.kind) {
    case 'longtext':
      return <textarea id={id} rows={3} value={text} onChange={(e) => onChange(e.target.value)} />;
    case 'enum':
      return (
        <select id={id} value={text} onChange={(e) => onChange(e.target.value)}>
          <option value="">Not set</option>
          {field.options?.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    case 'boolean':
      return <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case 'number':
      return (
        <input
          id={id}
          type="number"
          step="any"
          value={text}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.valueAsNumber)}
        />
      );
    case 'geometry':
      return value ? (
        <div className="actions">
          <span id={id}>{formatField(field, value)}</span>
          <button type="button" onClick={() => onChange(undefined)}>Remove shape</button>
        </div>
      ) : <span id={id} className="muted">None. Open a map to draw it.</span>;
    case 'datetime': {
      const time = Date.parse(text);
      return (
        <input
          id={id}
          type="datetime-local"
          value={Number.isNaN(time) ? '' : new Date(time).toISOString().slice(0, 16)}
          onChange={(e) => onChange(e.target.value ? `${e.target.value}Z` : undefined)}
        />
      );
    }
    default:
      return <input id={id} value={text} onChange={(e) => onChange(e.target.value)} />;
  }
}

export function Fields({ fields, data, onChange, errors }: {
  fields: FieldDef[];
  data: ObjectData;
  onChange: (data: ObjectData) => void;
  errors: Record<string, string>;
}) {
  return fields
    .filter((f) => !f.retired)
    .map((field) => {
      const id = `field-${field.key}`;
      return (
        <div key={field.key} className="field">
          <label htmlFor={id}>
            {field.label}
            {field.kind === 'datetime' && ' (Zulu)'}
            {field.required && ' (required)'}
          </label>
          <Control field={field} id={id} value={data[field.key]} onChange={(v) => onChange({ ...data, [field.key]: v })} />
          {errors[field.key] && <p className="error">{`${field.label} ${errors[field.key]}`}</p>}
        </div>
      );
    });
}
