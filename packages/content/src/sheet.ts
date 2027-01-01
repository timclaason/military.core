import * as Y from 'yjs';
import { type Result, type SheetSource, FormulaError } from './formula.ts';

export const NUMBER_FORMATS = ['general', 'integer', 'decimal', 'percent'] as const;
export interface CellFormat {
  bold?: boolean;
  number?: (typeof NUMBER_FORMATS)[number];
}
export const MAX_ROWS = 10_000;
export const MAX_COLUMNS = 200;

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join('');
export const cellKey = (column: string, row: string) => `${column}:${row}`;

export const sheetParts = (doc: Y.Doc) => ({
  rows: doc.getArray<string>('rows'),
  columns: doc.getArray<string>('columns'),
  cells: doc.getMap<string>('cells'),
  formats: doc.getMap<CellFormat>('formats'),
});

export interface Sheet extends SheetSource {
  cells: Map<string, string>;
  formats: Map<string, CellFormat>;
}

/** Any editor can write arbitrary data into a shared document, so unexpected values are dropped. */
export function readSheet(doc: Y.Doc): Sheet {
  const parts = sheetParts(doc);
  const ids = (list: Y.Array<string>, max: number) =>
    [...new Set(list.toArray().filter((id) => typeof id === 'string' && /^[a-z0-9]{1,20}$/.test(id)))].slice(0, max);
  const cells = new Map<string, string>();
  parts.cells.forEach((value, key) => {
    if (typeof value === 'string') cells.set(key, value);
  });
  const formats = new Map<string, CellFormat>();
  parts.formats.forEach((f, key) => {
    if (typeof f !== 'object' || f === null) return;
    const number = NUMBER_FORMATS.find((n) => n === f.number);
    formats.set(key, { ...(f.bold === true && { bold: true }), ...(number && { number }) });
  });
  return { rows: ids(parts.rows, MAX_ROWS), columns: ids(parts.columns, MAX_COLUMNS), cells, formats };
}

export function insertLines(doc: Y.Doc, axis: 'rows' | 'columns', index: number, count: number): void {
  const list = sheetParts(doc)[axis];
  const room = (axis === 'rows' ? MAX_ROWS : MAX_COLUMNS) - list.length;
  const added = Array.from({ length: Math.max(0, Math.min(count, room)) }, newId);
  if (added.length > 0) list.insert(Math.min(index, list.length), added);
}

export function deleteLines(doc: Y.Doc, axis: 'rows' | 'columns', index: number, count: number): void {
  const parts = sheetParts(doc);
  const list = parts[axis];
  const amount = Math.min(count, list.length - index);
  // A grid always keeps one row and one column, so there is somewhere to type.
  if (amount <= 0 || amount >= list.length) return;
  doc.transact(() => {
    const gone = new Set(list.slice(index, index + amount));
    list.delete(index, amount);
    const part = axis === 'columns' ? 0 : 1;
    for (const map of [parts.cells, parts.formats]) {
      for (const key of [...map.keys()]) if (gone.has(key.split(':')[part]!)) map.delete(key);
    }
  });
}

export function formatResult(result: Result | undefined, format: CellFormat = {}): string {
  if (result === undefined || result === null) return '';
  if (result instanceof FormulaError) return result.code;
  if (typeof result === 'boolean') return result ? 'TRUE' : 'FALSE';
  if (typeof result === 'string') return result;
  switch (format.number) {
    case 'integer':
      return result.toLocaleString('en-US', { maximumFractionDigits: 0 });
    case 'decimal':
      return result.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case 'percent':
      return result.toLocaleString('en-US', { style: 'percent', maximumFractionDigits: 1 });
    default:
      // Twelve digits hides binary rounding, so 0.1+0.2 shows as 0.3.
      return String(Number(result.toPrecision(12)));
  }
}

export function blankSheet(doc: Y.Doc): void {
  insertLines(doc, 'columns', 0, 12);
  insertLines(doc, 'rows', 0, 100);
}
