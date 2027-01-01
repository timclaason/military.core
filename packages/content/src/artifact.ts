import * as Y from 'yjs';
import { BODY, documentText, fillDocument, walk } from './document.ts';
import { toDisplayer } from './formula.ts';
import { coaParts, coaReferences, coaText } from './coa.ts';
import { blankMap, mapParts, mapText } from './map.ts';
import { blankMatrix, matrixParts, matrixReferences, matrixText } from './matrix.ts';
import { blankSheet, readSheet, sheetParts } from './sheet.ts';
import type { ArtifactKind } from './kinds.ts';


const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Returns the starting content as a Yjs update, or undefined if the template is unknown. */
export function initialContent(kind: ArtifactKind, template = 'blank'): Uint8Array | undefined {
  const doc = new Y.Doc();
  if (kind === 'document') {
    if (!fillDocument(doc, template)) return undefined;
  } else {
    if (template !== 'blank') return undefined;
    if (kind === 'map') blankMap(doc);
    else if (kind === 'spreadsheet') blankSheet(doc);
    else if (kind === 'decision_matrix') blankMatrix(doc);
  }
  return Y.encodeStateAsUpdate(doc);
}

/** IDs of the plan items that the content points to directly. Maps show items by type, so they point to none. */
export function referencedIds(kind: ArtifactKind, doc: Y.Doc): string[] {
  const ids = new Set<unknown>();
  if (kind === 'course_of_action') for (const id of coaReferences(doc)) ids.add(id);
  else if (kind === 'decision_matrix') for (const id of matrixReferences(doc)) ids.add(id);
  else if (kind === 'document') {
    for (const node of walk(doc.getXmlFragment(BODY))) {
      if (node.nodeName === 'planReference') ids.add(node.getAttribute('objectId'));
    }
  } else if (kind === 'spreadsheet') {
    for (const raw of readSheet(doc).cells.values()) {
      if (raw.startsWith('=')) for (const m of raw.matchAll(/\bPLAN\s*\(\s*"([^"]+)"/gi)) ids.add(m[1]);
    }
  }
  return [...ids].filter((id): id is string => typeof id === 'string' && UUID.test(id));
}

/** Plain text for search and version previews. Never contains values from other plan items. */
export function plainText(kind: ArtifactKind, doc: Y.Doc): string {
  if (kind === 'document') return documentText(doc);
  if (kind === 'map') return mapText(doc);
  if (kind === 'course_of_action') return coaText(doc);
  if (kind === 'decision_matrix') return matrixText(doc);
  const sheet = readSheet(doc);
  const display = toDisplayer(sheet);
  return sheet.rows
    .map((row) => sheet.columns.map((column) => display(sheet.cells.get(`${column}:${row}`) ?? '')).join('\t').trimEnd())
    .join('\n')
    .trim();
}

/** Makes `target` match `source` as an ordinary edit, so people who are connected see it happen. */
export function replaceContent(kind: ArtifactKind, target: Y.Doc, source: Y.Doc): void {
  if (kind === 'document') {
    const body = target.getXmlFragment(BODY);
    body.delete(0, body.length);
    body.insert(
      0,
      source.getXmlFragment(BODY).toArray().map((node) => node.clone() as Y.XmlElement | Y.XmlText),
    );
    return;
  }
  const matchMap = (a: Y.Map<unknown>, b: Y.Map<unknown>) => {
    for (const key of [...a.keys()]) if (!b.has(key)) a.delete(key);
    b.forEach((value, key) => {
      if (JSON.stringify(a.get(key)) !== JSON.stringify(value)) a.set(key, value);
    });
  };
  if (kind === 'decision_matrix') {
    const [to, from] = [matrixParts(target), matrixParts(source)];
    for (const name of ['criteria', 'options', 'scores', 'settings'] as const) matchMap(to[name] as Y.Map<unknown>, from[name] as Y.Map<unknown>);
    return;
  }
  if (kind === 'course_of_action') {
    const [to, from] = [coaParts(target), coaParts(source)];
    for (const name of ['steps', 'branches', 'settings'] as const) matchMap(to[name] as Y.Map<unknown>, from[name] as Y.Map<unknown>);
    return;
  }
  if (kind === 'map') {
    const [to, from] = [mapParts(target), mapParts(source)];
    for (const name of ['layers', 'features', 'hiddenTypes', 'view'] as const) {
      matchMap(to[name] as Y.Map<unknown>, from[name] as Y.Map<unknown>);
    }
    return;
  }
  const to = sheetParts(target);
  const from = sheetParts(source);
  for (const axis of ['rows', 'columns'] as const) {
    to[axis].delete(0, to[axis].length);
    to[axis].insert(0, from[axis].toArray());
  }
  for (const name of ['cells', 'formats'] as const) matchMap(to[name] as Y.Map<unknown>, from[name] as Y.Map<unknown>);
}
