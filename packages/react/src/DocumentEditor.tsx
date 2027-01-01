import { BODY, isArtifact } from '@military/content';
import { findSlot, formatMarking } from '@military/domain';
import { type Editor, Mark, Node, mergeAttributes } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { TableKit } from '@tiptap/extension-table';
import { EditorContent, type NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useState } from 'react';
import type { PlanView } from '@military/api';
import { routes } from '@military/api/routes';
import type { Channel } from '@military/client';
import type { PendingComment } from './comments.ts';
import { useClient, useLive, useLoad, useVocabulary } from './context.tsx';
import { ValuePicker } from './Picker.tsx';
import { UNAVAILABLE, fieldText, fieldsOf, usePlan } from './plan.ts';

/** Shows a live value. Only the item's ID is stored, so each reader sees what they are allowed to see. */
function ReferenceView({ node, selected }: NodeViewProps) {
  const { objectId, field } = node.attrs as { objectId: string; field: string };
  const plan = usePlan([objectId]);
  const vocabulary = useVocabulary();
  const object = plan.find(objectId);
  return (
    <NodeViewWrapper as="span" className={selected ? 'ref selected' : 'ref'}>
      {object ? (
        <button type="button" title={`${object.title} (${formatMarking(object.marking)})`} onClick={() => plan.select(object.id)}>
          {fieldText(vocabulary, plan, object, field) || 'Not set'}
        </button>
      ) : object === null ? UNAVAILABLE : '…'}
    </NodeViewWrapper>
  );
}

/** The plan a document was created in, as this reader sees it: `null` if hidden, `undefined` while loading. */
function usePlanContents(planId: string): PlanView | null | undefined {
  const { call } = useClient();
  const contents = useLoad(async () => (planId ? call(routes.plan, { params: { id: planId } }).catch(() => null) : null), [planId]);
  const live = useLive();
  const { reload } = contents;
  useEffect(() => (planId ? live.subscribe((e) => { if (e.t === 'changed') reload(); }) : undefined), [live, planId, reload]);
  return contents.data;
}

function PlanTableView({ node, selected }: NodeViewProps) {
  const { typeKey, columns, planId } = node.attrs as { typeKey: string; columns: string; planId: string };
  const plan = usePlan();
  const vocabulary = useVocabulary();
  const contents = usePlanContents(planId);
  const type = plan.types.find((t) => t.key === typeKey);
  const keys = columns.split(',').filter(Boolean);
  // A document in a plan lists the plan's items of each type the plan's process has a place for.
  const fromPlan = planId && contents && contents.process.steps.some((s) => s.outputs.some((o) => o.type === typeKey));
  const objects = fromPlan
    ? [...new Map(contents.outputs.filter((o) => o.object.type === typeKey).map((o) => [o.object.id, o.object])).values()]
    : plan.objects.filter((o) => o.type === typeKey);
  if (planId && contents === undefined) return <NodeViewWrapper className="plan-table" contentEditable={false}>…</NodeViewWrapper>;
  if (planId && contents === null) return <NodeViewWrapper className="plan-table" contentEditable={false}>{UNAVAILABLE}</NodeViewWrapper>;
  return (
    <NodeViewWrapper className={selected ? 'plan-table selected' : 'plan-table'} contentEditable={false}>
      {planId && <p className="muted plan-source">{fromPlan ? `${type?.label ?? typeKey} items in ${contents?.plan.title}` : `${type?.label ?? typeKey} items in the workspace`}</p>}
      {objects.length === 0 ? (
        <p className="muted">No {(type?.label ?? typeKey).toLowerCase()} items.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{type?.label}</th>
              {keys.map((k) => <th key={k}>{fieldsOf(plan, typeKey).find((f) => f.key === k)?.label ?? k}</th>)}
              <th>Marking</th>
            </tr>
          </thead>
          <tbody>
            {objects.map((o) => (
              <tr key={o.id}>
                <td><button type="button" className="link" onClick={() => plan.select(o.id)}>{o.title}</button></td>
                {keys.map((k) => <td key={k}>{fieldText(vocabulary, plan, o, k)}</td>)}
                <td>{formatMarking(o.marking)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </NodeViewWrapper>
  );
}

/** A value from whatever fills a slot of the document's plan, such as the selected course of action's concept. */
function SlotValueView({ node, selected }: NodeViewProps) {
  const { slot, field, planId } = node.attrs as { slot: string; field: string; planId: string };
  const plan = usePlan();
  const vocabulary = useVocabulary();
  const contents = usePlanContents(planId);
  const item = contents?.outputs.find((o) => o.slot === slot)?.object;
  const label = (contents && findSlot(contents.process, slot)?.label.toLowerCase()) ?? slot;
  const fieldLabel = item && fieldsOf(plan, item.type).find((f) => f.key === field)?.label.toLowerCase();
  return (
    <NodeViewWrapper className={selected ? 'slot-value selected' : 'slot-value'} contentEditable={false}>
      {contents === undefined ? '…' : contents === null ? UNAVAILABLE : item ? (
        <>
          <p>{fieldText(vocabulary, plan, item, field) || <span className="muted">{`The ${fieldLabel ?? field} of ${item.title} is not filled in yet.`}</span>}</p>
          <p className="muted">From the {label}, <button type="button" className="link" onClick={() => plan.select(item.id)}>{item.title}</button>. Shown live.</p>
        </>
      ) : <p className="muted">Appears here once the plan has a {label}.</p>}
    </NodeViewWrapper>
  );
}

const PlanSlotValue = Node.create({
  name: 'planSlotValue',
  group: 'block',
  atom: true,
  addAttributes: () => ({ slot: { default: '' }, field: { default: 'title' }, planId: { default: '' } }),
  parseHTML: () => [{
    tag: 'div[data-plan-slot]',
    getAttrs: (e) => ({ slot: e.getAttribute('data-plan-slot'), field: e.getAttribute('data-field') ?? 'title', planId: e.getAttribute('data-plan') ?? '' }),
  }],
  renderHTML: ({ node }) => ['div', { 'data-plan-slot': node.attrs.slot, 'data-field': node.attrs.field, 'data-plan': node.attrs.planId }],
  addNodeView: () => ReactNodeViewRenderer(SlotValueView),
});

const PlanReference = Node.create({
  name: 'planReference',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ objectId: { default: '' }, field: { default: 'title' } }),
  parseHTML: () => [{
    tag: 'span[data-plan-reference]',
    getAttrs: (e) => ({ objectId: e.getAttribute('data-plan-reference'), field: e.getAttribute('data-field') ?? 'title' }),
  }],
  renderHTML: ({ node }) => ['span', { 'data-plan-reference': node.attrs.objectId, 'data-field': node.attrs.field }],
  addNodeView: () => ReactNodeViewRenderer(ReferenceView),
});

const PlanTable = Node.create({
  name: 'planTable',
  group: 'block',
  atom: true,
  addAttributes: () => ({ typeKey: { default: '' }, columns: { default: '' }, planId: { default: '' } }),
  parseHTML: () => [{
    tag: 'div[data-plan-table]',
    getAttrs: (e) => ({ typeKey: e.getAttribute('data-plan-table'), columns: e.getAttribute('data-columns') ?? '', planId: e.getAttribute('data-plan') ?? '' }),
  }],
  renderHTML: ({ node }) => ['div', { 'data-plan-table': node.attrs.typeKey, 'data-columns': node.attrs.columns, 'data-plan': node.attrs.planId }],
  addNodeView: () => ReactNodeViewRenderer(PlanTableView),
});

const CommentMark = Mark.create({
  name: 'comment',
  inclusive: false,
  excludes: '',
  addAttributes: () => ({ anchor: { default: '' } }),
  parseHTML: () => [{ tag: 'span[data-comment]', getAttrs: (e) => ({ anchor: e.getAttribute('data-comment') }) }],
  renderHTML: ({ mark, HTMLAttributes: { anchor: _, ...rest } }) =>
    ['span', mergeAttributes(rest, { class: 'commented', 'data-comment': mark.attrs.anchor }), 0],
});

function removeComment(editor: Editor, anchor: string): void {
  editor.commands.command(({ tr, state }) => {
    state.doc.descendants((node, position) => {
      for (const mark of node.marks) {
        if (mark.type.name === 'comment' && mark.attrs.anchor === anchor) tr.removeMark(position, position + node.nodeSize, mark);
      }
    });
    return true;
  });
}

function TablePicker({ onPick, onCancel }: { onPick: (typeKey: string, columns: string) => void; onCancel: () => void }) {
  const plan = usePlan();
  const listable = plan.types.filter((t) => !isArtifact(t.key));
  const [typeKey, setTypeKey] = useState(() => (listable.some((t) => t.key === 'task') ? 'task' : listable[0]?.key ?? ''));
  const [columns, setColumns] = useState<string[]>([]);
  return (
    <form className="picker" onSubmit={(e) => { e.preventDefault(); onPick(typeKey, columns.join(',')); }}>
      <label htmlFor="table-type">List every</label>
      <select id="table-type" autoFocus value={typeKey} onChange={(e) => { setTypeKey(e.target.value); setColumns([]); }}>
        {listable.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
      </select>
      {fieldsOf(plan, typeKey).filter((f) => !f.retired).map((f) => (
        <label key={f.key} className="inline">
          <input
            type="checkbox"
            checked={columns.includes(f.key)}
            onChange={(e) => setColumns(e.target.checked ? [...columns, f.key] : columns.filter((c) => c !== f.key))}
          />
          {f.label}
        </label>
      ))}
      <button className="primary">Insert list</button>
      <button type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function Toolbar({ editor, onComment }: { editor: Editor; onComment: () => void }) {
  const [picker, setPicker] = useState<'value' | 'table'>();
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: [1, 2, 3].find((level) => e.isActive('heading', { level })) ?? 0,
      bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'),
      bullets: e.isActive('bulletList'), numbers: e.isActive('orderedList'), table: e.isActive('table'),
      empty: e.state.selection.empty, undo: e.can().undo(), redo: e.can().redo(),
    }),
  });
  const run = () => editor.chain().focus();
  const toggle = (label: string, pressed: boolean, action: () => void) => (
    <button type="button" aria-pressed={pressed} onClick={action}>{label}</button>
  );
  return (
    <>
      <div className="toolbar" role="toolbar" aria-label="Formatting">
        <select
          aria-label="Text style"
          value={s.block}
          onChange={(e) => {
            const level = Number(e.target.value) as 0 | 1 | 2 | 3;
            if (level) run().setHeading({ level }).run();
            else run().setParagraph().run();
          }}
        >
          <option value={0}>Text</option>
          <option value={1}>Heading 1</option>
          <option value={2}>Heading 2</option>
          <option value={3}>Heading 3</option>
        </select>
        {toggle('Bold', s.bold, () => run().toggleBold().run())}
        {toggle('Italic', s.italic, () => run().toggleItalic().run())}
        {toggle('Underline', s.underline, () => run().toggleUnderline().run())}
        {toggle('Bullets', s.bullets, () => run().toggleBulletList().run())}
        {toggle('Numbers', s.numbers, () => run().toggleOrderedList().run())}
        <button type="button" onClick={() => setPicker('value')}>Plan value</button>
        <button type="button" onClick={() => setPicker('table')}>Plan list</button>
        {s.table ? (
          <>
            <button type="button" onClick={() => run().addRowAfter().run()}>Add row</button>
            <button type="button" onClick={() => run().addColumnAfter().run()}>Add column</button>
            <button type="button" onClick={() => run().deleteRow().run()}>Delete row</button>
            <button type="button" onClick={() => run().deleteColumn().run()}>Delete column</button>
          </>
        ) : (
          <button type="button" onClick={() => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>Table</button>
        )}
        <button type="button" disabled={s.empty} onClick={onComment}>Comment</button>
        <button type="button" disabled={!s.undo} onClick={() => run().undo().run()}>Undo</button>
        <button type="button" disabled={!s.redo} onClick={() => run().redo().run()}>Redo</button>
      </div>
      {picker === 'value' && (
        <ValuePicker
          action="Insert"
          onCancel={() => setPicker(undefined)}
          onPick={(objectId, field) => {
            run().insertContent({ type: 'planReference', attrs: { objectId, field } }).run();
            setPicker(undefined);
          }}
        />
      )}
      {picker === 'table' && (
        <TablePicker
          onCancel={() => setPicker(undefined)}
          onPick={(typeKey, columns) => {
            // A table added to a document in a plan lists that plan's items, like the template's tables.
            let planId = '';
            editor.state.doc.descendants((n) => { planId ||= (n.attrs.planId as string | undefined) ?? ''; return !planId; });
            run().insertContent({ type: 'planTable', attrs: { typeKey, columns, planId } }).run();
            setPicker(undefined);
          }}
        />
      )}
    </>
  );
}

export function DocumentEditor({ channel, onComment }: { channel: Channel; onComment: (pending: PendingComment) => void }) {
  const editor = useEditor({
    editable: channel.canEdit,
    editorProps: { attributes: { 'aria-label': 'Document text', role: 'textbox', 'aria-multiline': 'true' } },
    extensions: [
      // The collaboration extension has its own undo history, which leaves other people's edits alone.
      StarterKit.configure({ undoRedo: false, link: false, codeBlock: false }),
      TableKit.configure({ table: { resizable: false } }),
      Collaboration.configure({ document: channel.doc, field: BODY }),
      CollaborationCaret.configure({ provider: channel }),
      PlanReference, PlanTable, PlanSlotValue, CommentMark,
    ],
  }, [channel]);
  useEffect(() => {
    if (editor && editor.isEditable !== channel.canEdit) editor.setEditable(channel.canEdit);
  }, [editor, channel.canEdit]);
  if (!editor) return null;

  const comment = () => {
    const { from, to } = editor.state.selection;
    const anchor = crypto.randomUUID();
    const quote = editor.state.doc.textBetween(from, to, ' ', ' ').slice(0, 300);
    // Marked right away, so it stays on the right words if someone else edits meanwhile.
    editor.chain().setMark('comment', { anchor }).setTextSelection(to).run();
    onComment({ anchor, quote, cancel: () => removeComment(editor, anchor) });
  };
  return (
    <div className="document">
      {channel.canEdit && <Toolbar editor={editor} onComment={comment} />}
      <EditorContent editor={editor} className="page" />
    </div>
  );
}
