import type { Value } from '@military/content';
import type { ObjectType, Vocabulary } from '@military/domain';
import { createContext, useContext, useEffect } from 'react';
import type { PlanObject } from '@military/api';

export const UNAVAILABLE = '[not available to you]';

export interface Plan {
  types: ObjectType[];
  /** Everything loaded for the workspace. */
  objects: PlanObject[];
  /** `null` means the item is not visible to this person; `undefined` means it is still loading. */
  find: (id: string) => PlanObject | null | undefined;
  /** Loads items from outside the workspace list. */
  want: (ids: string[]) => void;
  select: (id: string) => void;
}
export const PlanContext = createContext<Plan | null>(null);
export function usePlan(ids: string[] = []): Plan {
  const plan = useContext(PlanContext);
  if (!plan) throw new Error('PlanContext is missing');
  const missing = ids.filter((id) => plan.find(id) === undefined).join();
  useEffect(() => {
    if (missing) plan.want(missing.split(','));
  }, [missing, plan]);
  return plan;
}

export const fieldsOf = (plan: Plan, type: string) => plan.types.find((t) => t.key === type)?.fields ?? [];

/** A field's value as text, formatted as the vocabulary says (times, for example). */
export function fieldText(vocabulary: Pick<Vocabulary, 'formatField'>, plan: Plan, object: PlanObject, field: string): string {
  if (field === 'title') return object.title;
  return vocabulary.formatField(fieldsOf(plan, object.type).find((f) => f.key === field), object.data[field]);
}

export function planValue(plan: Plan, id: string, field: string): Value | undefined {
  const object = plan.find(id);
  if (!object) return undefined;
  const value = field === 'title' ? object.title : object.data[field];
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' ? value : null;
}
