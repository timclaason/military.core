import { isArtifact } from '@military/content';
import { useId, useState } from 'react';
import { fieldsOf, usePlan } from './plan.ts';

/** Chooses one value of one plan item. */
export function ValuePicker({ action, onPick, onCancel }: {
  action: string;
  onPick: (objectId: string, field: string) => void;
  onCancel: () => void;
}) {
  const plan = usePlan();
  const [id, setId] = useState('');
  const [field, setField] = useState('title');
  const base = useId();
  const object = plan.objects.find((o) => o.id === id);
  return (
    <form className="picker" onSubmit={(e) => { e.preventDefault(); onPick(id, field); }}>
      <label htmlFor={`${base}i`}>Plan item</label>
      <select id={`${base}i`} required autoFocus value={id} onChange={(e) => { setId(e.target.value); setField('title'); }}>
        <option value="">Choose an item</option>
        {plan.types.filter((t) => !isArtifact(t.key)).map((t) => {
          const items = plan.objects.filter((o) => o.type === t.key);
          return items.length > 0 && (
            <optgroup key={t.key} label={t.label}>
              {items.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
            </optgroup>
          );
        })}
      </select>
      <label htmlFor={`${base}f`}>Value</label>
      <select id={`${base}f`} value={field} onChange={(e) => setField(e.target.value)}>
        <option value="title">Title</option>
        {object && fieldsOf(plan, object.type).filter((f) => !f.retired).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
      </select>
      <button className="primary">{action}</button>
      <button type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}
