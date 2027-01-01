export interface RelationshipKind {
  key: string;
  /** Reads as "<from> <label> <to>". */
  label: string;
  /** Allowed type keys. Omitted means any type, including custom ones. */
  from?: string[];
  to?: string[];
  /** Which end is affected when the other end changes. */
  affects: 'from' | 'to';
  acyclic?: boolean;
  /** Kept up to date by the application, so people cannot add or remove it directly. */
  automatic?: boolean;
  /** Where people change an automatic relationship instead, such as "the document". */
  changedIn?: string;
}

export const RELATIONSHIP_KINDS: RelationshipKind[] = [
  { key: 'supports', label: 'supports', to: ['mission', 'objective', 'task'], affects: 'to', acyclic: true },
  { key: 'depends_on', label: 'depends on', affects: 'from', acyclic: true },
  { key: 'subordinate_to', label: 'is subordinate to', affects: 'from', acyclic: true },
  { key: 'part_of', label: 'is part of', to: ['course_of_action', 'phase'], affects: 'from', acyclic: true },
  { key: 'assigned_to', label: 'is assigned to', to: ['unit'], affects: 'from' },
  { key: 'requires', label: 'requires', to: ['resource'], affects: 'from' },
  { key: 'assumes', label: 'assumes', to: ['assumption'], affects: 'from' },
  { key: 'limited_by', label: 'is limited by', to: ['limitation'], affects: 'from' },
  { key: 'located_at', label: 'is located at', to: ['control_measure'], affects: 'from' },
  { key: 'informs', label: 'informs', from: ['information_requirement'], to: ['decision_point'], affects: 'to' },
  { key: 'decides', label: 'decides', from: ['decision_point'], affects: 'to' },
  { key: 'threatens', label: 'threatens', from: ['risk'], affects: 'to' },
  { key: 'mitigates', label: 'mitigates', to: ['risk'], affects: 'to' },
  { key: 'references', label: 'references', from: ['document', 'spreadsheet', 'course_of_action', 'decision_matrix'], affects: 'from', automatic: true, changedIn: 'the content that refers to the item' },
  // Records which slot of a plan's process the item fills; see process.ts.
  { key: 'in_plan', label: 'is in plan', to: ['plan'], affects: 'to', automatic: true, changedIn: "the plan's steps" },
];

export const relationshipKind = (key: string): RelationshipKind | undefined =>
  RELATIONSHIP_KINDS.find((k) => k.key === key);

export const allowsEndpoints = (kind: RelationshipKind, fromType: string, toType: string): boolean =>
  (!kind.from || kind.from.includes(fromType)) && (!kind.to || kind.to.includes(toType));
