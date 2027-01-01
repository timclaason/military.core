import {
  type CellFormat, FormulaError, NUMBER_FORMATS, cellKey, columnName, deleteLines, evaluateSheet, formatResult, insertLines,
  readSheet, referencedIds, sheetParts, shiftFormula, toDisplayer, toStored,
} from '@military/content';
import { type ClipboardEvent, type KeyboardEvent, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { Channel } from '@military/client';
import type { PendingComment } from './comments.ts';
import { useCollaborators } from './context.tsx';
import { ValuePicker } from './Picker.tsx';
import { planValue, usePlan } from './plan.ts';

const ROW_HEIGHT = 28;
const VIEW_HEIGHT = 520;
const LOCAL = Symbol('local edit');
const FORMAT_LABELS = { general: 'Automatic', integer: '1,234', decimal: '1,234.50', percent: 'Percent' };

/** Splits tab-separated text, honoring quoted cells that contain tabs or line breaks. */
function parseTable(text: string): string[][] {
  const rows: string[][] = [[]];
  for (const m of text.replace(/\r\n?/g, '\n').replace(/\n$/, '').matchAll(/(?:"((?:[^"]|"")*)"(?=[\t\n]|$)|([^\t\n]*))(\t|\n|$)/g)) {
    rows.at(-1)!.push(m[1] !== undefined ? m[1].replaceAll('""', '"') : m[2]!);
    if (m[3] === '\n') rows.push([]);
    if (m[3] === '') break;
  }
  return rows;
}
const quoteCell = (text: string) => (/[\t\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

interface Point { r: number; c: number }

export function SheetEditor({ channel, commented, onComment, focusCell }: {
  channel: Channel;
  /** Keys of cells that have open comments. */
  commented: Set<string>;
  onComment: (pending: PendingComment) => void;
  focusCell: { key: string } | undefined;
}) {
  const { doc, canEdit } = channel;
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const [undo, setUndo] = useState<Y.UndoManager>();
  useEffect(() => {
    const parts = sheetParts(doc);
    const manager = new Y.UndoManager([parts.cells, parts.formats, parts.rows, parts.columns] as Y.AbstractType<any>[], { trackedOrigins: new Set([LOCAL]) });
    setUndo(manager);
    doc.on('update', bump);
    bump();
    return () => {
      doc.off('update', bump);
      manager.destroy();
    };
  }, [doc]);

  // `version` stands for the shared document's content, which React cannot observe.
  const sheet = useMemo(() => readSheet(doc), [doc, version]);
  const plan = usePlan(useMemo(() => referencedIds('spreadsheet', doc), [doc, version]));
  const results = useMemo(() => evaluateSheet(sheet, (id, field) => planValue(plan, id, field)), [sheet, plan]);
  const display = useMemo(() => toDisplayer(sheet), [sheet]);
  const others = useCollaborators(channel);

  const [anchor, setAnchor] = useState<Point>({ r: 0, c: 0 });
  const [head, setHead] = useState<Point>({ r: 0, c: 0 });
  const [draft, setDraft] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [scroll, setScroll] = useState(0);
  const view = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLInputElement>(null);
  const copied = useRef<{ text: string; from: Point; cells: (string | undefined)[][] }>(undefined);

  // Other people can delete rows, so positions are clamped to the current grid.
  const clamp = (p: Point): Point => ({
    r: Math.max(0, Math.min(p.r, sheet.rows.length - 1)),
    c: Math.max(0, Math.min(p.c, sheet.columns.length - 1)),
  });
  const active = clamp(anchor);
  const end = clamp(head);
  const box = { r1: Math.min(active.r, end.r), r2: Math.max(active.r, end.r), c1: Math.min(active.c, end.c), c2: Math.max(active.c, end.c) };
  const keyAt = (r: number, c: number) => cellKey(sheet.columns[c]!, sheet.rows[r]!);
  const activeKey = sheet.rows.length && sheet.columns.length ? keyAt(active.r, active.c) : '';
  const stored = sheet.cells.get(activeKey) ?? '';
  const format = sheet.formats.get(activeKey) ?? {};

  useEffect(() => channel.awareness.setLocalStateField('cell', activeKey), [channel, activeKey]);

  const reveal = ({ r, c }: Point) => {
    const el = view.current;
    if (!el) return;
    const top = r * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + 2 * ROW_HEIGHT > el.scrollTop + el.clientHeight - 16) el.scrollTop = top + 2 * ROW_HEIGHT - el.clientHeight + 16;
    const left = c * 120;
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (left + 180 > el.scrollLeft + el.clientWidth) el.scrollLeft = left + 180 - el.clientWidth;
  };
  const move = (to: Point, extend = false) => {
    const p = clamp(to);
    if (!extend) setAnchor(p);
    setHead(p);
    reveal(p);
  };
  useEffect(() => {
    if (!focusCell) return;
    const [column, row] = focusCell.key.split(':');
    const p = { c: sheet.columns.indexOf(column!), r: sheet.rows.indexOf(row!) };
    if (p.c >= 0 && p.r >= 0) {
      move(p);
      view.current?.focus();
    }
    // Runs only when a comment is chosen, not when the sheet changes.
  }, [focusCell]);

  const edit = (work: () => void) => {
    if (canEdit) doc.transact(work, LOCAL);
  };
  const cells = sheetParts(doc).cells;
  const put = (key: string, value: string | undefined) => {
    if (value) cells.set(key, value);
    else cells.delete(key);
  };
  const eachSelected = (work: (key: string, r: number, c: number) => void) => {
    for (let r = box.r1; r <= box.r2; r += 1) for (let c = box.c1; c <= box.c2; c += 1) work(keyAt(r, c), r, c);
  };
  const commit = (next?: Point) => {
    if (draft !== undefined && draft !== display(stored)) edit(() => put(activeKey, toStored(draft, sheet)));
    setDraft(undefined);
    if (next) {
      move(next);
      view.current?.focus();
    }
  };
  const setFormat = (change: CellFormat) =>
    edit(() => eachSelected((key) => sheetParts(doc).formats.set(key, { ...sheet.formats.get(key), ...change })));
  const fill = (axis: 'down' | 'right') =>
    edit(() =>
      eachSelected((key, r, c) => {
        const [sr, sc] = axis === 'down' ? [box.r1, c] : [r, box.c1];
        if (sr === r && sc === c) return;
        const source = sheet.cells.get(keyAt(sr, sc));
        put(key, source && shiftFormula(source, sheet, c - sc, r - sr));
      }),
    );

  const copy = (event: ClipboardEvent) => {
    if (draft !== undefined) return;
    event.preventDefault();
    const range = { rows: [] as string[], cells: [] as (string | undefined)[][] };
    for (let r = box.r1; r <= box.r2; r += 1) {
      const keys = Array.from({ length: box.c2 - box.c1 + 1 }, (_, i) => keyAt(r, box.c1 + i));
      range.rows.push(keys.map((k) => quoteCell(formatResult(results.get(k)))).join('\t'));
      range.cells.push(keys.map((k) => sheet.cells.get(k)));
    }
    const text = range.rows.join('\n');
    copied.current = { text, from: { r: box.r1, c: box.c1 }, cells: range.cells };
    event.clipboardData.setData('text/plain', text);
    if (event.type === 'cut') edit(() => eachSelected((key) => put(key, undefined)));
  };
  const paste = (event: ClipboardEvent) => {
    if (draft !== undefined) return;
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    const own = copied.current?.text === text ? copied.current : undefined;
    const table = own?.cells ?? parseTable(text);
    const rowsNeeded = box.r1 + table.length - sheet.rows.length;
    edit(() => {
      if (rowsNeeded > 0) insertLines(doc, 'rows', sheet.rows.length, rowsNeeded);
      const grid = rowsNeeded > 0 ? readSheet(doc) : sheet;
      table.forEach((line, i) =>
        line.forEach((value, j) => {
          const [row, column] = [grid.rows[box.r1 + i], grid.columns[box.c1 + j]];
          if (!row || !column) return;
          const input = own ? value && shiftFormula(value, grid, box.c1 - own.from.c, box.r1 - own.from.r) : toStored(value ?? '', grid);
          put(cellKey(column, row), input);
        }),
      );
    });
  };

  const onKey = (e: KeyboardEvent) => {
    const arrows: Record<string, Point> = {
      ArrowUp: { r: -1, c: 0 }, ArrowDown: { r: 1, c: 0 }, ArrowLeft: { r: 0, c: -1 }, ArrowRight: { r: 0, c: 1 },
      PageUp: { r: -15, c: 0 }, PageDown: { r: 15, c: 0 },
    };
    const step = arrows[e.key];
    const command = e.metaKey || e.ctrlKey;
    if (command && e.key.toLowerCase() === 'z') (e.shiftKey ? undo?.redo() : undo?.undo());
    else if (command && e.key.toLowerCase() === 'b') setFormat({ bold: !format.bold });
    else if (command || e.altKey) return;
    else if (step) {
      const from = e.shiftKey ? end : active;
      move({ r: from.r + step.r, c: from.c + step.c }, e.shiftKey);
    } else if (e.key === 'Home') move({ r: active.r, c: 0 });
    else if (e.key === 'Enter' || e.key === 'F2') {
      if (canEdit) setDraft(display(stored));
    } else if (e.key === 'Delete' || e.key === 'Backspace') edit(() => eachSelected((key) => put(key, undefined)));
    else if (e.key.length === 1 && canEdit) setDraft(e.key);
    else return;
    e.preventDefault();
  };
  const onDraftKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') commit({ r: active.r + (e.shiftKey ? -1 : 1), c: active.c });
    else if (e.key === 'Tab') commit({ r: active.r, c: active.c + (e.shiftKey ? -1 : 1) });
    else if (e.key === 'Escape') {
      setDraft(undefined);
      view.current?.focus();
    } else return;
    e.preventDefault();
  };

  const first = Math.max(0, Math.floor(scroll / ROW_HEIGHT) - 8);
  const last = Math.min(sheet.rows.length, first + Math.ceil(VIEW_HEIGHT / ROW_HEIGHT) + 16);
  const name = `${columnName(active.c)}${active.r + 1}`;
  const spans = { rows: box.r2 - box.r1 + 1, columns: box.c2 - box.c1 + 1 };

  return (
    <div className="sheet">
      {canEdit && (
        <div className="toolbar" role="toolbar" aria-label="Spreadsheet tools">
          <button type="button" aria-pressed={format.bold === true} onClick={() => setFormat({ bold: !format.bold })}>Bold</button>
          <select aria-label="Number format" value={format.number ?? 'general'} onChange={(e) => setFormat({ number: NUMBER_FORMATS.find((n) => n === e.target.value)! })}>
            {NUMBER_FORMATS.map((n) => <option key={n} value={n}>{FORMAT_LABELS[n]}</option>)}
          </select>
          <button type="button" disabled={spans.rows < 2} onClick={() => fill('down')}>Fill down</button>
          <button type="button" disabled={spans.columns < 2} onClick={() => fill('right')}>Fill right</button>
          <button type="button" onClick={() => edit(() => insertLines(doc, 'rows', box.r1, spans.rows))}>Insert row</button>
          <button type="button" onClick={() => edit(() => insertLines(doc, 'columns', box.c1, spans.columns))}>Insert column</button>
          <button type="button" onClick={() => edit(() => deleteLines(doc, 'rows', box.r1, spans.rows))}>Delete row</button>
          <button type="button" onClick={() => edit(() => deleteLines(doc, 'columns', box.c1, spans.columns))}>Delete column</button>
          <button type="button" onClick={() => setPicking(true)}>Plan value</button>
          <button type="button" onClick={() => onComment({ anchor: activeKey, quote: `Cell ${name}`, cancel: () => {} })}>Comment</button>
          <button type="button" onClick={() => undo?.undo()}>Undo</button>
          <button type="button" onClick={() => undo?.redo()}>Redo</button>
        </div>
      )}
      {picking && (
        <ValuePicker
          action="Insert"
          onCancel={() => setPicking(false)}
          onPick={(id, field) => {
            const formula = `PLAN("${id}", "${field}")`;
            const text = draft ?? display(stored);
            setDraft(text.startsWith('=') ? text + formula : `=${formula}`);
            setPicking(false);
            bar.current?.focus();
          }}
        />
      )}
      <div className="formula">
        <output aria-label="Selected cell">{name}</output>
        <input
          ref={bar}
          aria-label="Cell contents"
          readOnly={!canEdit}
          value={draft ?? display(stored)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onDraftKey}
        />
      </div>
      <div
        ref={view}
        className="grid"
        role="grid"
        tabIndex={0}
        aria-label="Spreadsheet"
        aria-rowcount={sheet.rows.length + 1}
        aria-colcount={sheet.columns.length + 1}
        aria-activedescendant={active.r >= first && active.r < last ? `cell-${activeKey}` : undefined}
        aria-multiselectable
        style={{ maxHeight: VIEW_HEIGHT }}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        onKeyDown={onKey}
        onCopy={copy}
        onCut={copy}
        onPaste={paste}
      >
        <table role="presentation" style={{ width: 48 + sheet.columns.length * 120 }}>
          <thead>
            <tr role="row" aria-rowindex={1}>
              <th className="corner" />
              {sheet.columns.map((id, c) => <th key={id} role="columnheader">{columnName(c)}</th>)}
            </tr>
          </thead>
          <tbody>
            {first > 0 && <tr aria-hidden="true" style={{ height: first * ROW_HEIGHT }} />}
            {sheet.rows.slice(first, last).map((row, i) => {
              const r = first + i;
              return (
                <tr key={row} role="row" aria-rowindex={r + 2}>
                  <th role="rowheader">{r + 1}</th>
                  {sheet.columns.map((column, c) => {
                    const key = cellKey(column, row);
                    const result = results.get(key);
                    const f = sheet.formats.get(key);
                    const person = others.find((o) => o.cell === key);
                    const isActive = r === active.r && c === active.c;
                    const selected = r >= box.r1 && r <= box.r2 && c >= box.c1 && c <= box.c2;
                    const classes = [
                      isActive && 'active', selected && 'selected', f?.bold && 'bold', typeof result === 'number' && 'number',
                      result instanceof FormulaError && 'error', commented.has(key) && 'has-comment',
                    ];
                    return (
                      <td
                        key={column}
                        id={`cell-${key}`}
                        role="gridcell"
                        aria-colindex={c + 2}
                        aria-selected={selected}
                        className={classes.filter(Boolean).join(' ')}
                        style={person && { boxShadow: `inset 0 0 0 2px ${person.color}` }}
                        title={person?.name}
                        onMouseDown={(e) => {
                          if (isActive && draft !== undefined) return;
                          e.preventDefault();
                          commit();
                          view.current?.focus({ preventScroll: true });
                          if (e.shiftKey) setHead({ r, c });
                          else {
                            setAnchor({ r, c });
                            setHead({ r, c });
                          }
                        }}
                        onMouseEnter={(e) => e.buttons === 1 && draft === undefined && setHead({ r, c })}
                        onDoubleClick={() => canEdit && setDraft(display(stored))}
                      >
                        {isActive && draft !== undefined ? (
                          <input
                            autoFocus={document.activeElement !== bar.current}
                            aria-label={`Edit ${name}`}
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onKeyDown={onDraftKey}
                            onBlur={(e) => e.relatedTarget !== bar.current && !picking && commit()}
                          />
                        ) : formatResult(result, f)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {last < sheet.rows.length && <tr aria-hidden="true" style={{ height: (sheet.rows.length - last) * ROW_HEIGHT }} />}
          </tbody>
        </table>
      </div>
    </div>
  );
}
