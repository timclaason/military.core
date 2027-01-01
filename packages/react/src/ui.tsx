import { type FieldDef, type Level, type Marking, type ObjectData, LEVELS, formatField, formatMarking } from '@military/domain';
import ms from 'milsymbol';

const levelClass = (level: Level) => `level-${level.toLowerCase().replace(' ', '-')}`;

export const Mark = ({ marking }: { marking: Marking }) => (
  <span className={`mark ${levelClass(marking.level)}`}>{formatMarking(marking)}</span>
);

export const Banner = ({ marking }: { marking: Marking }) => (
  <div className={`banner ${levelClass(marking.level)}`} role="note" aria-label="Highest marking on this page">
    {formatMarking(marking)}
  </div>
);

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
  const allowed = LEVELS.slice(0, LEVELS.indexOf(holder.level) + 1);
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
