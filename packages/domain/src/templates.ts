/** A node of a new document's content, as plain data: a ProseMirror node type with its attributes and children. */
export interface Outline {
  type: string;
  attrs?: Record<string, unknown>;
  content?: (Outline | string)[];
}

/** Content for new documents. Process slots name one in `template`. */
export interface DocumentTemplate {
  key: string;
  label: string;
  outline: Outline[];
}

/** The template that every vocabulary has, and the default for new documents. */
export const BLANK_TEMPLATE = 'blank';

export const heading = (level: number, text: string): Outline => ({ type: 'heading', attrs: { level }, content: [text] });
export const paragraph = (text = ''): Outline => ({ type: 'paragraph', content: text ? [text] : [] });
/** A table of the plan's items of one type, filled from the plan whenever it is viewed. */
export const itemTable = (typeKey: string, ...columns: string[]): Outline => ({
  type: 'planTable',
  attrs: { typeKey, columns: columns.join(',') },
});
/**
 * A value from whatever item fills a slot of the document's plan, such as the selected course of action's concept.
 * Shown live, like a table. Dropped from documents that are not part of a plan.
 */
export const slotValue = (slot: string, field: string): Outline => ({ type: 'planSlotValue', attrs: { slot, field, planId: '' } });

const h = heading;
const p = paragraph;
const items = itemTable;
const fromSlot = slotValue;

/** The document templates of the military vocabulary; see vocabulary.ts. `blank` must always be present. */
export const MILITARY_TEMPLATES: DocumentTemplate[] = [
  { key: BLANK_TEMPLATE, label: 'Blank document', outline: [p()] },
  {
    key: 'opord',
    label: 'Operation order (five paragraphs)',
    outline: [
      h(1, 'Operation order'),
      p('References:'),
      p('Time zone used throughout: Zulu'),
      h(2, 'Task organization'),
      items('unit', 'echelon', 'commandRelationship'),
      h(2, '1. Situation'),
      p('Area of operations, terrain, weather, and enemy, friendly and civil considerations.'),
      h(3, 'Assumptions'),
      items('assumption', 'basis', 'status'),
      h(2, '2. Mission'),
      items('mission', 'statement'),
      h(2, '3. Execution'),
      h(3, "Commander's intent"),
      items('mission', 'intentPurpose', 'intentKeyTasks', 'intentEndState'),
      h(3, 'Concept of operations'),
      fromSlot('selected_coa', 'concept'),
      p(),
      h(3, 'Objectives'),
      items('objective', 'location', 'successCriteria'),
      h(3, 'Tasks'),
      items('task', 'purpose', 'start', 'end'),
      h(3, 'Coordinating instructions'),
      items('control_measure', 'category', 'location'),
      items('information_requirement', 'category', 'latestTimeOfValue'),
      items('risk', 'hazard', 'controls', 'residual'),
      h(2, '4. Sustainment'),
      items('resource', 'supplyClass', 'quantity', 'unitOfIssue'),
      h(2, '5. Command and signal'),
      p(),
    ],
  },
  {
    key: 'warno',
    label: 'Warning order',
    outline: [
      h(1, 'Warning order'),
      h(2, '1. Situation'),
      p(),
      h(2, '2. Mission'),
      items('mission', 'statement'),
      h(2, '3. Execution'),
      h(3, 'Initial timeline'),
      items('milestone', 'due', 'status'),
      h(3, 'Tasks'),
      items('task', 'purpose', 'start'),
      h(2, '4. Sustainment'),
      p(),
      h(2, '5. Command and signal'),
      p(),
    ],
  },
];

