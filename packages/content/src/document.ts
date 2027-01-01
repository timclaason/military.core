import * as Y from 'yjs';

/** Name of the shared fragment that the text editor is bound to. */
export const BODY = 'body';

/** Attributes are typed as strings by Yjs but can hold any JSON value. */
export type DocumentNode = Y.XmlElement;
export interface Outline {
  type: string;
  attrs?: Record<string, unknown>;
  content?: (Outline | string)[];
}

function build({ type, attrs = {}, content = [] }: Outline): DocumentNode {
  const element: DocumentNode = new Y.XmlElement(type);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value as string);
  element.insert(0, content.map((child) => (typeof child === 'string' ? new Y.XmlText(child) : build(child))));
  return element;
}

const h = (level: number, text: string): Outline => ({ type: 'heading', attrs: { level }, content: [text] });
const p = (text = ''): Outline => ({ type: 'paragraph', content: text ? [text] : [] });
/** A table filled from the plan whenever it is viewed. */
const items = (typeKey: string, ...columns: string[]): Outline => ({
  type: 'planTable',
  attrs: { typeKey, columns: columns.join(',') },
});

/**
 * A value from whatever item fills a slot of the document's plan, such as the selected course of action's concept.
 * Shown live, like a table. Dropped from documents that are not part of a plan.
 */
const fromSlot = (slot: string, field: string): Outline => ({ type: 'planSlotValue', attrs: { slot, field, planId: '' } });

export const DOCUMENT_TEMPLATES: { key: string; label: string; outline: Outline[] }[] = [
  { key: 'blank', label: 'Blank document', outline: [p()] },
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

export function fillDocument(doc: Y.Doc, templateKey: string): boolean {
  const template = DOCUMENT_TEMPLATES.find((t) => t.key === templateKey);
  if (!template) return false;
  doc.getXmlFragment(BODY).insert(0, template.outline.map(build));
  return true;
}

/**
 * Ties a new document to the plan it was created in, so its tables list the plan's items and its slot values
 * come from the plan. Without a plan, slot values are removed.
 */
export function scopeDocument(doc: Y.Doc, planId: string | undefined): void {
  doc.transact(() => {
    const remove: DocumentNode[] = [];
    for (const node of walk(doc.getXmlFragment(BODY))) {
      if (node.nodeName === 'planTable' && planId) node.setAttribute('planId', planId);
      if (node.nodeName === 'planSlotValue') {
        if (planId) node.setAttribute('planId', planId);
        else remove.push(node);
      }
    }
    for (const node of remove) {
      const parent = node.parent as Y.XmlFragment | DocumentNode;
      parent.delete(childrenOf(parent).indexOf(node), 1);
    }
  });
}

const isElement = (node: unknown): node is DocumentNode => node instanceof Y.XmlElement;
export const childrenOf = (node: Y.XmlFragment | DocumentNode): (DocumentNode | Y.XmlText)[] =>
  (node.toArray() as unknown[]).filter((c): c is DocumentNode | Y.XmlText => isElement(c) || c instanceof Y.XmlText);

export function* walk(node: Y.XmlFragment | DocumentNode): Generator<DocumentNode> {
  for (const child of childrenOf(node)) {
    if (!isElement(child)) continue;
    yield child;
    yield* walk(child);
  }
}

export interface Run {
  text: string;
  marks: Set<string>;
}
/** Splits text into runs that share the same formatting. */
export const runsOf = (text: Y.XmlText): Run[] =>
  (text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[])
    .filter((d): d is { insert: string; attributes?: Record<string, unknown> } => typeof d.insert === 'string')
    .map((d) => ({
      text: d.insert,
      // Marks that may overlap are stored as "name--hash".
      marks: new Set(Object.keys(d.attributes ?? {}).map((name) => name.split('--')[0]!)),
    }));

const INLINE = new Set(['planReference', 'hardBreak']);

export function documentText(doc: Y.Doc): string {
  const render = (node: Y.XmlFragment | DocumentNode): string =>
    childrenOf(node)
      .map((child) => {
        if (!isElement(child)) return runsOf(child).map((r) => r.text).join('');
        if (child.nodeName === 'planReference') return '[plan item]';
        if (child.nodeName === 'planTable') return '[plan table]\n';
        if (child.nodeName === 'planSlotValue') return '[plan value]\n';
        return render(child) + (INLINE.has(child.nodeName) ? ' ' : '\n');
      })
      .join('');
  return render(doc.getXmlFragment(BODY)).replace(/\n{3,}/g, '\n\n').trim();
}
