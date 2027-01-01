import {
  type ArtifactKind, type DocumentNode, type Value, BODY, FormulaError, childrenOf, columnName, evaluateSheet, formatResult, isPortable,
  JUDGMENT_NOTE, blankSheet, cellKey, evaluate, formatScore, formatTotal, readMatrix, resultSummary, sensitivity, sensitivityText, sheetParts, toStored,
  BASE, type CoaPath, decisionGroups, dtgAt, effectiveSteps, formatHour, legsOf, readCoa, readMap, readSheet, runsOf, toDisplayer, along,
} from '@military/content';
import {
  type DateTimeStyle, type Geometry, type Marking, type ObjectType, type Position, findSlot, formatMarking, formatMgrs, geometryOf, isMappable,
  positionToMgrs,
} from '@military/domain';
import {
  type FileChild, AlignmentType, Document, Footer, Header, HeadingLevel, LevelFormat, Packer, Paragraph, Table, TableCell,
  TableRow, TextRun, WidthType,
} from 'docx';
import type { ExportFormat } from '@military/api';
import { strToU8, zipSync } from 'fflate';
import * as Y from 'yjs';
import type { Actor } from './access.ts';
import { getArtifact } from './artifacts.ts';
import { audit } from './audit.ts';
import type { Db } from './db.ts';
import { ApiError, invalid } from './errors.ts';
import type { Live } from './live.ts';
import { type PlanObject, getObject, listObjects } from './objects.ts';
import { planContents, planItemsOfType } from './plans.ts';
import { listTypes } from './workspaces.ts';

type PlanContents = Awaited<ReturnType<typeof planContents>>;

const MEDIA_TYPES: Record<ExportFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  geojson: 'application/geo+json',
  kml: 'application/vnd.google-earth.kml+xml',
};
const FORMATS_FOR: Record<ArtifactKind, ExportFormat[]> = {
  document: ['docx'],
  spreadsheet: ['xlsx', 'csv'],
  map: ['geojson', 'kml'],
  course_of_action: ['csv', 'kml'],
  decision_matrix: ['docx', 'xlsx'],
};
export const UNAVAILABLE = '[not available to you]';

/** Plan data as the person exporting can see it, collecting the marking of everything it hands out. */
class PlanData {
  readonly markings: Marking[] = [];
  readonly #db: Db;
  readonly #actor: Actor;
  readonly #workspaceId: string;
  readonly #types: Map<string, ObjectType>;
  readonly #items = new Map<string, Promise<PlanObject | undefined>>();
  readonly #lists = new Map<string, Promise<PlanObject[]>>();
  readonly #plans = new Map<string, Promise<PlanContents | undefined>>();
  constructor(db: Db, actor: Actor, workspaceId: string, types: ObjectType[]) {
    this.#db = db;
    this.#actor = actor;
    this.#workspaceId = workspaceId;
    this.#types = new Map(types.map((t) => [t.key, t]));
  }
  types(): ObjectType[] {
    return [...this.#types.values()];
  }
  get dateTime(): DateTimeStyle {
    return this.#db.vocabulary.dateTime;
  }
  /** The banner for a file: the highest marking of its own and everything it shows from the plan. */
  banner(own: Marking): string {
    return formatMarking(this.#db.vocabulary.combineMarkings([own, ...this.markings]));
  }
  type(key: string): ObjectType | undefined {
    return this.#types.get(key);
  }
  async item(id: unknown): Promise<PlanObject | undefined> {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return undefined;
    let found = this.#items.get(id);
    if (!found) {
      found = getObject(this.#db, this.#actor, id).catch((error: unknown) => {
        if (error instanceof ApiError) return undefined;
        throw error;
      });
      this.#items.set(id, found);
    }
    const object = await found;
    if (object) this.markings.push(object.marking);
    return object;
  }
  async list(type: string): Promise<PlanObject[]> {
    let found = this.#lists.get(type);
    if (!found) {
      found = listObjects(this.#db, this.#actor, { workspaceId: this.#workspaceId, type, limit: 500, offset: 0 });
      this.#lists.set(type, found);
    }
    const objects = await found;
    this.markings.push(...objects.map((o) => o.marking));
    return objects;
  }
  /** A plan the document belongs to, or undefined if the reader cannot see it. */
  async plan(id: unknown): Promise<PlanContents | undefined> {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return undefined;
    let found = this.#plans.get(id);
    if (!found) {
      found = planContents(this.#db, this.#actor, id).catch((error: unknown) => {
        if (error instanceof ApiError) return undefined;
        throw error;
      });
      this.#plans.set(id, found);
    }
    const contents = await found;
    if (contents) this.markings.push(contents.plan.marking);
    return contents;
  }
  /** Items of a type: from the document's plan when its process has a slot for the type, otherwise the workspace's. */
  async listFor(type: string, planId: unknown): Promise<PlanObject[] | undefined> {
    if (!planId) return this.list(type);
    const contents = await this.plan(planId);
    if (!contents) return undefined;
    const inPlan = planItemsOfType(contents, type);
    if (!inPlan) return this.list(type);
    this.markings.push(...inPlan.map((o) => o.marking));
    return inPlan;
  }
  text(object: PlanObject, field: string): string {
    if (field === 'title') return object.title;
    return this.#db.vocabulary.formatField(this.type(object.type)?.fields.find((f) => f.key === field), object.data[field]);
  }
}

const FULL_WIDTH = { size: 100, type: WidthType.PERCENTAGE };
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];
/** XML 1.0 forbids most control characters. */
const clean = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');

async function toDocx(doc: Y.Doc, plan: PlanData, own: Marking, title: string): Promise<Uint8Array> {
  let lists = 0;
  const numbered: string[] = [];

  async function inline(node: DocumentNode, bold = false): Promise<TextRun[]> {
    const runs: TextRun[] = [];
    for (const child of childrenOf(node)) {
      if (child instanceof Y.XmlText) {
        for (const { text, marks } of runsOf(child)) {
          runs.push(
            new TextRun({
              text: clean(text),
              bold: bold || marks.has('bold'),
              italics: marks.has('italic'),
              strike: marks.has('strike'),
              ...(marks.has('underline') && { underline: {} }),
              ...(marks.has('code') && { font: 'Courier New' }),
            }),
          );
        }
      } else if (child.nodeName === 'hardBreak') runs.push(new TextRun({ break: 1 }));
      else if (child.nodeName === 'planReference') {
        const object = await plan.item(child.getAttribute('objectId'));
        const field = child.getAttribute('field') || 'title';
        runs.push(new TextRun({ text: clean(object ? plan.text(object, field) : UNAVAILABLE), bold }));
      }
    }
    return runs;
  }

  const cellOf = (text: string, bold = false) =>
    new TableCell({ children: text.split('\n').map((line) => new Paragraph({ children: [new TextRun({ text: clean(line), bold })] })) });

  async function slotValue(node: DocumentNode): Promise<string> {
    const contents = await plan.plan(node.getAttribute('planId'));
    if (!contents) return UNAVAILABLE;
    const slot = String(node.getAttribute('slot'));
    const item = contents.outputs.find((o) => o.slot === slot)?.object;
    if (!item) return `[No ${(findSlot(contents.process, slot)?.label ?? slot).toLowerCase()} yet]`;
    plan.markings.push(item.marking);
    return plan.text(item, String(node.getAttribute('field') || 'title')) || `[${item.title}: not filled in]`;
  }

  async function planTable(node: DocumentNode): Promise<FileChild[]> {
    const type = plan.type(String(node.getAttribute('typeKey')));
    if (!type) return [];
    const columns = String(node.getAttribute('columns') ?? '').split(',').filter(Boolean);
    const objects = await plan.listFor(type.key, node.getAttribute('planId'));
    if (!objects) return [new Paragraph({ children: [new TextRun({ text: UNAVAILABLE, italics: true })] })];
    if (objects.length === 0) return [new Paragraph({ children: [new TextRun({ text: `No ${type.label.toLowerCase()} items.`, italics: true })] })];
    const header = [type.label, ...columns.map((c) => type.fields.find((f) => f.key === c)?.label ?? c), 'Marking'];
    return [
      new Table({
        width: FULL_WIDTH,
        rows: [
          new TableRow({ tableHeader: true, children: header.map((h) => cellOf(h, true)) }),
          ...objects.map(
            (o) => new TableRow({ children: [o.title, ...columns.map((c) => plan.text(o, c)), formatMarking(o.marking)].map((t) => cellOf(t)) }),
          ),
        ],
      }),
      new Paragraph({}),
    ];
  }

  async function blocks(node: Y.XmlFragment | DocumentNode, list?: { reference: string; level: number }): Promise<FileChild[]> {
    const out: FileChild[] = [];
    for (const child of childrenOf(node)) {
      if (child instanceof Y.XmlText) continue;
      switch (child.nodeName) {
        case 'heading': {
          const level = Math.min(4, Math.max(1, Number(child.getAttribute('level')) || 1));
          out.push(new Paragraph({ heading: HEADINGS[level - 1]!, children: await inline(child) }));
          break;
        }
        case 'bulletList':
        case 'orderedList': {
          const level = list ? Math.min(8, list.level + 1) : 0;
          let reference = 'bullets';
          if (child.nodeName === 'orderedList') {
            reference = `numbers-${(lists += 1)}`;
            numbered.push(reference);
          }
          for (const item of childrenOf(child)) {
            if (!(item instanceof Y.XmlText)) out.push(...(await blocks(item, { reference, level })));
          }
          break;
        }
        case 'table': {
          const rows: TableRow[] = [];
          for (const row of childrenOf(child)) {
            if (row instanceof Y.XmlText) continue;
            const cells: TableCell[] = [];
            for (const cell of childrenOf(row)) {
              if (cell instanceof Y.XmlText) continue;
              const children = (await blocks(cell)) as (Paragraph | Table)[];
              cells.push(
                new TableCell({
                  children: children.length > 0 ? children : [new Paragraph({})],
                  columnSpan: Math.max(1, Number(cell.getAttribute('colspan')) || 1),
                  rowSpan: Math.max(1, Number(cell.getAttribute('rowspan')) || 1),
                }),
              );
            }
            if (cells.length > 0) rows.push(new TableRow({ children: cells }));
          }
          if (rows.length > 0) out.push(new Table({ width: FULL_WIDTH, rows }), new Paragraph({}));
          break;
        }
        case 'planTable':
          out.push(...(await planTable(child)));
          break;
        case 'planSlotValue':
          out.push(new Paragraph({ children: [new TextRun({ text: clean(await slotValue(child)) })] }));
          break;
        case 'blockquote':
          out.push(...(await blocks(child, list)));
          break;
        case 'horizontalRule':
          out.push(new Paragraph({ thematicBreak: true }));
          break;
        default:
          out.push(new Paragraph({ children: await inline(child), ...(list && { numbering: list }) }));
      }
    }
    return out;
  }

  const children = await blocks(doc.getXmlFragment(BODY));
  const banner = () =>
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: plan.banner(own), bold: true })],
    });
  const levels = (format: (typeof LevelFormat)[keyof typeof LevelFormat], text: (level: number) => string) =>
    Array.from({ length: 9 }, (_, level) => ({
      level,
      format,
      text: text(level),
      style: { paragraph: { indent: { left: 720 + level * 360, hanging: 360 } } },
    }));
  const file = new Document({
    title: clean(title),
    creator: 'military.core',
    numbering: {
      config: [
        { reference: 'bullets', levels: levels(LevelFormat.BULLET, () => '\u2022') },
        ...numbered.map((reference) => ({ reference, levels: levels(LevelFormat.DECIMAL, (level) => `%${level + 1}.`) })),
      ],
    },
    sections: [{ headers: { default: new Header({ children: [banner()] }) }, footers: { default: new Footer({ children: [banner()] }) }, children }],
  });
  return new Uint8Array(await Packer.toBuffer(file));
}

const xml = (text: string) =>
  clean(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Writes the open Office Open XML spreadsheet format (ISO/IEC 29500). */
async function toSheetFile(doc: Y.Doc, plan: PlanData, own: Marking, format: 'xlsx' | 'csv'): Promise<Uint8Array> {
  const sheet = readSheet(doc);
  // Formulas are evaluated synchronously, so the items they mention are loaded first.
  const items = new Map<string, PlanObject>();
  for (const raw of sheet.cells.values()) {
    if (!raw.startsWith('=')) continue;
    for (const m of raw.matchAll(/"([0-9a-f-]{36})"/g)) {
      const object = await plan.item(m[1]);
      if (object) items.set(object.id, object);
    }
  }
  const results = evaluateSheet(sheet, planLookup((id) => items.get(id)));
  const used = [...results].filter(([, v]) => v !== null).map(([key]) => key.split(':') as [string, string]);
  const usedColumns = new Set(used.map(([c]) => c));
  const usedRows = new Set(used.map(([, r]) => r));
  const columns = sheet.columns.slice(0, sheet.columns.findLastIndex((c) => usedColumns.has(c)) + 1);
  const rows = sheet.rows.slice(0, sheet.rows.findLastIndex((r) => usedRows.has(r)) + 1);

  if (format === 'csv') {
    const cell = (column: string, row: string) => {
      const key = `${column}:${row}`;
      const result = results.get(key);
      let text = formatResult(result);
      // Stops other programs from running text as a formula when they open the file.
      if (typeof result === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    return strToU8(`\ufeff${rows.map((r) => columns.map((c) => cell(c, r)).join(',')).join('\r\n')}\r\n`);
  }

  const display = toDisplayer(sheet);
  const FORMATS = { general: 0, integer: 1, decimal: 2, percent: 3 };
  const body = rows
    .map((row, r) => {
      const cells = columns.map((column, c) => {
        const key = `${column}:${row}`;
        const result = results.get(key);
        const f = sheet.formats.get(key);
        const at = `r="${columnName(c)}${r + 1}" s="${FORMATS[f?.number ?? 'general'] + (f?.bold ? 4 : 0)}"`;
        if (result === undefined || result === null) return f ? `<c ${at}/>` : '';
        const raw = sheet.cells.get(key) ?? '';
        const formula = raw.startsWith('=') && isPortable(raw) ? `<f>${xml(display(raw).slice(1))}</f>` : '';
        if (typeof result === 'number') return `<c ${at}>${formula}<v>${result}</v></c>`;
        if (typeof result === 'boolean') return `<c ${at} t="b">${formula}<v>${result ? 1 : 0}</v></c>`;
        const text = xml(result instanceof FormulaError ? result.code : result);
        if (formula) return `<c ${at} t="str">${formula}<v>${text}</v></c>`;
        return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
      });
      return `<row r="${r + 1}">${cells.join('')}</row>`;
    })
    .join('');
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const banner = xml(`&C${plan.banner(own)}`);
  const styles = [0, 1]
    .flatMap((font) => [0, 3, 4, 10].map((n) => `<xf numFmtId="${n}" fontId="${font}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>`))
    .join('');
  const files = {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${head}<workbook xmlns="${main}" xmlns:r="${relationships}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${relationships}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relationships}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">${styles}</cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `${head}<worksheet xmlns="${main}"><sheetData>${body}</sheetData><headerFooter><oddHeader>${banner}</oddHeader><oddFooter>${banner}</oddFooter></headerFooter></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])));
}

/** Writes GeoJSON (RFC 7946) or KML (an OGC standard), leaving out hidden layers and item types. */
async function toMapFile(doc: Y.Doc, plan: PlanData, own: Marking, title: string, format: 'geojson' | 'kml'): Promise<Uint8Array> {
  const map = readMap(doc);
  const shapes: { folder: string; name: string; marking: Marking; geometry: Geometry; details: Record<string, string> }[] = [];
  for (const type of plan.types()) {
    if (!isMappable(type.fields) || map.hiddenTypes.has(type.key)) continue;
    for (const object of await plan.list(type.key)) {
      const geometry = geometryOf(type.fields, object.data);
      if (!geometry) continue;
      const details: Record<string, string> = { id: object.id };
      if (typeof object.data.sidc === 'string') details.sidc = object.data.sidc;
      shapes.push({ folder: type.label, name: object.title, marking: object.marking, geometry, details });
    }
  }
  for (const layer of map.layers) {
    if (layer.hidden) continue;
    for (const f of map.features.values()) {
      if (f.layer === layer.id) shapes.push({ folder: layer.name, name: f.label, marking: own, geometry: f.geometry, details: { color: f.color } });
    }
  }
  const banner = plan.banner(own);
  if (format === 'geojson') {
    const features = shapes.map(({ folder, name, marking, geometry, details }) => ({
      type: 'Feature',
      properties: { name, layer: folder, marking: formatMarking(marking), ...details },
      geometry,
    }));
    return strToU8(JSON.stringify({ type: 'FeatureCollection', name: title, marking: banner, features }, null, 2));
  }
  const line = (c: [number, number][]) => `<coordinates>${c.map((p) => p.join(',')).join(' ')}</coordinates>`;
  const shape = (g: Geometry): string => {
    if (g.type === 'Point') return `<Point>${line([g.coordinates])}</Point>`;
    if (g.type === 'LineString') return `<LineString><tessellate>1</tessellate>${line(g.coordinates)}</LineString>`;
    const [outer, ...holes] = g.coordinates.map((r) => `<LinearRing>${line(r)}</LinearRing>`);
    return `<Polygon><outerBoundaryIs>${outer}</outerBoundaryIs>${holes.map((h) => `<innerBoundaryIs>${h}</innerBoundaryIs>`).join('')}</Polygon>`;
  };
  const folders = [...new Set(shapes.map((s) => s.folder))].map((folder) => {
    const marks = shapes
      .filter((s) => s.folder === folder)
      .map((s) => `<Placemark><name>${xml(s.name)}</name><description>${xml(formatMarking(s.marking))}</description>${shape(s.geometry)}</Placemark>`);
    return `<Folder><name>${xml(folder)}</name>${marks.join('')}</Folder>`;
  });
  return strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(`${banner} - ${title}`)}</name>${folders.join('')}</Document></kml>`,
  );
}

/** Writes every line of a course of action: a synchronization matrix as CSV, or routes as KML with times. */
async function toCoaFile(doc: Y.Doc, plan: PlanData, own: Marking, title: string, format: 'csv' | 'kml'): Promise<Uint8Array> {
  const coa = readCoa(doc);
  const objects = new Map<string, PlanObject | undefined>();
  for (const s of coa.steps.values()) if (!objects.has(s.object)) objects.set(s.object, await plan.item(s.object));
  const origin = (id: string): Position | undefined => {
    const object = objects.get(id);
    const g = object && geometryOf(plan.type(object.type)?.fields ?? [], object.data);
    return g?.type === 'Point' ? g.coordinates : undefined;
  };
  const name = (id: string) => objects.get(id)?.title ?? UNAVAILABLE;
  const groups = decisionGroups(coa);
  // Each branch is written as it plays out when it and the branches above it are taken.
  const pathTo = (line: string): CoaPath => {
    const path: CoaPath = {};
    for (let at = line; at !== BASE; at = coa.branches.get(at)!.parent) path[groups.find((g) => g.options.includes(at))!.key] = at;
    return path;
  };
  const lines = [BASE, ...groups.flatMap((g) => g.options)];
  const rows = lines.flatMap((line) => {
    const legs = new Map([...legsOf(effectiveSteps(coa, pathTo(line)), origin).values()].flat().map((l) => [l.step, l]));
    const branch = coa.branches.get(line);
    return [...coa.steps]
      .filter(([, s]) => s.line === line)
      .sort(([x, a], [y, b]) => a.start - b.start || (x < y ? -1 : 1))
      .map(([id, s]) => {
        const leg = legs.get(id);
        const grid = (p: Position | undefined) => (p ? formatMgrs(positionToMgrs(p) ?? '') : '');
        return {
          id: line, line: branch?.name ?? 'Base plan', trigger: branch?.trigger ?? '', start: s.start, end: s.end, item: name(s.object), action: s.kind === 'move' ? 'Move' : 'Shown',
          from: grid(leg?.path[0]), to: grid(leg && along(leg.path, 1)), note: s.note ?? '', path: leg?.path,
        };
      });
  });
  const banner = plan.banner(own);
  if (format === 'csv') {
    const cell = (value: string) => {
      const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
      return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    const table = [
      [banner],
      ['Line', 'Trigger', 'From', 'To', 'From (DTG)', 'To (DTG)', 'Item', 'Action', 'Start grid', 'End grid', 'Note'],
      ...rows.map((r) => [r.line, r.trigger, formatHour(r.start), formatHour(r.end), dtgAt(coa, r.start, plan.dateTime) ?? '', dtgAt(coa, r.end, plan.dateTime) ?? '', r.item, r.action, r.from, r.to, r.note]),
      [banner],
    ];
    return strToU8(`\ufeff${table.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`);
  }
  const when = (start: number, end: number) =>
    coa.hHour ? `<TimeSpan><begin>${new Date(Date.parse(coa.hHour) + start * 60_000).toISOString()}</begin><end>${new Date(Date.parse(coa.hHour) + end * 60_000).toISOString()}</end></TimeSpan>` : '';
  const folders = lines.map((line) => {
    const label = coa.branches.get(line)?.name ?? 'Base plan';
    const marks = rows
      .filter((r) => r.id === line && r.path)
      .map((r) => `<Placemark><name>${xml(`${r.item}: ${formatHour(r.start)} to ${formatHour(r.end)}`)}</name>${when(r.start, r.end)}<LineString><tessellate>1</tessellate><coordinates>${r.path!.map((p) => p.join(',')).join(' ')}</coordinates></LineString></Placemark>`);
    return `<Folder><name>${xml(label)}</name>${marks.join('')}</Folder>`;
  });
  return strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(`${banner} - ${title}`)}</name>${folders.join('')}</Document></kml>`,
  );
}

/** Writes a decision matrix: the table, the result, how sensitive it is, and the reasons behind each score. */
async function toMatrixFile(doc: Y.Doc, plan: PlanData, own: Marking, title: string, format: 'docx' | 'xlsx'): Promise<Uint8Array> {
  const m = readMatrix(doc);
  const titles = new Map<string, string>();
  for (const o of m.options) titles.set(o.id, (await plan.item(o.object))?.title ?? UNAVAILABLE);
  const evidenceTitles = new Map<string, string>();
  for (const s of m.scores.values()) {
    for (const e of s.evidence) if (!evidenceTitles.has(e.object)) evidenceTitles.set(e.object, (await plan.item(e.object))?.title ?? UNAVAILABLE);
  }
  const name = (option: string) => titles.get(option) ?? UNAVAILABLE;
  const result = evaluate(m);
  const scoreText = (c: string, o: string) => {
    const s = m.scores.get(`${c}:${o}`);
    return s ? formatScore(s) : '';
  };

  if (format === 'xlsx') {
    const sheet = new Y.Doc();
    blankSheet(sheet);
    const grid = readSheet(sheet);
    const last = m.criteria.length + 1;
    const rows: string[][] = [
      ['Criterion', 'Weight', ...m.options.map((o) => name(o.id))],
      ...m.criteria.map((c) => [c.name, String(c.weight), ...m.options.map((o) => String(m.scores.get(`${c.id}:${o.id}`)?.score ?? ''))]),
      ['Weighted total', '', ...m.options.map((_, i) => {
        const column = columnName(i + 2);
        return `=${m.criteria.map((__, r) => `B${r + 2}*${column}${r + 2}`).join('+') || '0'}`;
      })],
      ['Share of best possible (%)', '', ...m.options.map((_, i) => `=ROUND(${columnName(i + 2)}${last + 1}/(SUM(B2:B${last})*${m.scale})*100, 1)`)],
      [],
      ['Scale', `1 to ${m.scale}`],
      ['Note', JUDGMENT_NOTE],
      ...(m.recommendation ? [['Recommended', name(m.recommendation.option)], ['Rationale', m.recommendation.rationale]] : []),
    ];
    // The table has to fit the blank sheet.
    const cells = rows.slice(0, grid.rows.length).map((r) => r.slice(0, grid.columns.length));
    sheet.transact(() => {
      cells.forEach((line, r) =>
        line.forEach((input, c) => {
          const key = cellKey(grid.columns[c]!, grid.rows[r]!);
          // Names typed by planners are text, even when they look like formulas.
          const stored = input.startsWith('=') && !(r === m.criteria.length + 1 || r === m.criteria.length + 2) ? `'${input}` : input;
          if (stored) sheetParts(sheet).cells.set(key, toStored(stored, grid));
          if (r === 0 || c === 0) sheetParts(sheet).formats.set(key, { bold: true, number: 'general' });
        }),
      );
    });
    return toSheetFile(sheet, plan, own, 'xlsx');
  }

  const paragraph = (value: string, bold = false) => new Paragraph({ children: [new TextRun({ text: clean(value), bold })] });
  const cell = (value: string, bold = false) => new TableCell({ children: value.split('\n').map((line) => paragraph(line, bold)) });
  const header = new TableRow({ tableHeader: true, children: ['Criterion', 'Weight', ...m.options.map((o) => name(o.id))].map((h) => cell(h, true)) });
  const body = m.criteria.map(
    (c) => new TableRow({ children: [cell(c.description ? `${c.name}\n${c.description}` : c.name), cell(String(c.weight)), ...m.options.map((o) => cell(scoreText(c.id, o.id)))] }),
  );
  const totalOf = (o: string) => result.totals.find((t) => t.option === o)!;
  const footer = [
    ['Weighted total', (o: string) => formatTotal(totalOf(o))],
    ['Share of best possible', (o: string) => `${Math.round(totalOf(o).percent)}%`],
    ['Rank', (o: string) => (totalOf(o).missing ? '' : String(totalOf(o).rank))],
  ] as const;
  const totals = footer.map(([label, value]) => new TableRow({ children: [cell(label, true), cell(''), ...m.options.map((o) => cell(value(o.id), true))] }));
  const heading = (value: string) => new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(clean(value))] });
  const reasons = m.criteria.flatMap((c) =>
    m.options.flatMap((o) => {
      const s = m.scores.get(`${c.id}:${o.id}`);
      if (!s || (!s.reason && s.evidence.length === 0)) return [];
      const evidence = s.evidence
        .map((e) => `${evidenceTitles.get(e.object) ?? UNAVAILABLE}${e.at !== undefined && evidenceTitles.get(e.object) !== UNAVAILABLE ? ` at ${formatHour(e.at)}` : ''}`)
        .join('; ');
      return [
        new Paragraph({ children: [new TextRun({ text: clean(`${name(o.id)}, ${c.name}: ${formatScore(s)}. `), bold: true }), new TextRun(clean(s.reason ?? ''))] }),
        ...(evidence ? [paragraph(`Evidence: ${evidence}`)] : []),
      ];
    }),
  );
  const children: FileChild[] = [
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(clean(title))] }),
    paragraph(`${JUDGMENT_NOTE} Scale: 1 to ${m.scale}, higher is better.`),
    new Table({ width: FULL_WIDTH, rows: [header, ...body, ...totals] }),
    heading('Result'),
    paragraph(resultSummary(m, result, name)),
    ...(result.leader ? [heading('Sensitivity to weights'), ...sensitivity(m, result).map((s) => paragraph(sensitivityText(m, s, name)))] : []),
    ...(reasons.length ? [heading('Reasons and evidence'), ...reasons] : []),
    ...(m.recommendation ? [heading('Recommendation'), paragraph(name(m.recommendation.option), true), paragraph(m.recommendation.rationale)] : []),
  ];
  const banner = () =>
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: plan.banner(own), bold: true })] });
  const file = new Document({
    title: clean(title),
    creator: 'military.core',
    sections: [{ headers: { default: new Header({ children: [banner()] }) }, footers: { default: new Footer({ children: [banner()] }) }, children }],
  });
  return new Uint8Array(await Packer.toBuffer(file));
}

const planLookup =
  (find: (id: string) => PlanObject | undefined) =>
  (id: string, field: string): Value | undefined => {
    const object = find(id);
    if (!object) return undefined;
    const value = field === 'title' ? object.title : object.data[field];
    return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' ? value : null;
  };

/** A file to send: its bytes, media type and a suggested name. */
export type ExportFile = Awaited<ReturnType<typeof exportArtifact>>;

export async function exportArtifact(db: Db, actor: Actor, live: Live, id: string, format: ExportFormat) {
  const artifact = await getArtifact(db, actor, id);
  if (!FORMATS_FOR[artifact.type].includes(format)) throw invalid(`A ${artifact.type} cannot be exported as ${format}`);
  // Work on a copy, so edits made during the export cannot tear it.
  const copy = new Y.Doc();
  Y.applyUpdate(copy, await live.withRoom(id, artifact.type, (doc) => Y.encodeStateAsUpdate(doc)));
  const plan = new PlanData(db, actor, artifact.workspaceId, await listTypes(db, actor, artifact.workspaceId));
  const data =
    artifact.type === 'decision_matrix'
      ? await toMatrixFile(copy, plan, artifact.marking, artifact.title, format as 'docx' | 'xlsx')
      : format === 'docx'
      ? await toDocx(copy, plan, artifact.marking, artifact.title)
      : artifact.type === 'spreadsheet'
        ? await toSheetFile(copy, plan, artifact.marking, format as 'xlsx' | 'csv')
        : artifact.type === 'course_of_action'
          ? await toCoaFile(copy, plan, artifact.marking, artifact.title, format as 'csv' | 'kml')
          : await toMapFile(copy, plan, artifact.marking, artifact.title, format as 'geojson' | 'kml');
  const marking = db.vocabulary.combineMarkings([artifact.marking, ...plan.markings]);
  await db.tx((tx) =>
    audit(tx, {
      actorId: actor.id,
      action: 'artifact.exported',
      workspaceId: artifact.workspaceId,
      resourceType: artifact.type,
      resourceId: id,
      detail: { format, marking },
    }),
  );
  const safe = (text: string) => text.replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 120);
  return {
    data: Buffer.from(data),
    mediaType: MEDIA_TYPES[format],
    // The marking travels in the name too, since a CSV file has nowhere else to put it.
    filename: `${safe(formatMarking(marking).replaceAll('//', ' '))} - ${safe(artifact.title)}.${format}`,
  };
}
