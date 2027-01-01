import { type Geometry, type Position, geometryProblem } from '@military/domain';
import * as Y from 'yjs';
import { newId } from './sheet.ts';

export const MAP_COLORS = ['#1f6feb', '#c8102e', '#1a7f37', '#8a5a00', '#7a3e9d', '#24292f'] as const;
export const MAX_FEATURES = 5000;
/** Imported shapes may be more detailed than ones drawn by hand. */
export const MAX_FEATURE_VERTICES = 20_000;

export interface MapLayer {
  name: string;
  order: number;
  hidden?: boolean;
  /** Where imported shapes came from. */
  source?: { file: string; at: string; by: string };
}
export interface MapFeature {
  layer: string;
  geometry: Geometry;
  label: string;
  color: string;
  dashed?: boolean;
}

export const mapParts = (doc: Y.Doc) => ({
  layers: doc.getMap<MapLayer>('layers'),
  features: doc.getMap<MapFeature>('features'),
  /** Plan item types that this map leaves out. */
  hiddenTypes: doc.getMap<boolean>('hiddenTypes'),
  view: doc.getMap<number>('view'),
});

export interface MapContent {
  layers: (MapLayer & { id: string })[];
  features: Map<string, MapFeature>;
  hiddenTypes: Set<string>;
  view: { center: Position; zoom: number };
}

const text = (value: unknown, max = 300) => (typeof value === 'string' ? value.slice(0, max) : '');
const color = (value: unknown) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : MAP_COLORS[0]);

/** Any editor can write arbitrary data into a shared map, so everything is checked when it is read. */
export function readMap(doc: Y.Doc): MapContent {
  const parts = mapParts(doc);
  const layers: MapContent['layers'] = [];
  parts.layers.forEach((l, id) => {
    if (typeof l !== 'object' || l === null) return;
    const source = l.source && { file: text(l.source.file), at: text(l.source.at, 40), by: text(l.source.by) };
    layers.push({
      id,
      name: text(l.name) || 'Layer',
      order: Number.isFinite(l.order) ? l.order : 0,
      ...(l.hidden === true && { hidden: true }),
      ...(source && { source }),
    });
  });
  layers.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
  const known = new Set(layers.map((l) => l.id));
  const features = new Map<string, MapFeature>();
  parts.features.forEach((f, id) => {
    if (features.size >= MAX_FEATURES || typeof f !== 'object' || f === null || !known.has(f.layer)) return;
    if (geometryProblem(f.geometry, MAX_FEATURE_VERTICES)) return;
    features.set(id, {
      layer: f.layer,
      geometry: f.geometry,
      label: text(f.label),
      color: color(f.color),
      ...(f.dashed === true && { dashed: true }),
    });
  });
  const hiddenTypes = new Set<string>();
  parts.hiddenTypes.forEach((hidden, type) => {
    if (hidden === true) hiddenTypes.add(type);
  });
  const [lon, lat, zoom] = ['lon', 'lat', 'zoom'].map((k) => parts.view.get(k));
  const center: Position = [lon ?? 0, lat ?? 20];
  const valid = geometryProblem({ type: 'Point', coordinates: center }) === undefined;
  return {
    layers,
    features,
    hiddenTypes,
    view: { center: valid ? center : [0, 20], zoom: Number.isFinite(zoom) ? Math.min(22, Math.max(0, zoom!)) : 1.5 },
  };
}

export function addLayer(doc: Y.Doc, name: string, source?: MapLayer['source']): string {
  const { layers } = mapParts(doc);
  const id = newId();
  const order = Math.max(-1, ...readMap(doc).layers.map((l) => l.order)) + 1;
  layers.set(id, { name, order, ...(source && { source }) });
  return id;
}

export function deleteLayer(doc: Y.Doc, id: string): void {
  const { layers, features } = mapParts(doc);
  doc.transact(() => {
    features.forEach((f, key) => {
      if (f?.layer === id) features.delete(key);
    });
    layers.delete(id);
  });
}

export const blankMap = (doc: Y.Doc) => void addLayer(doc, 'Annotations');

export function mapText(doc: Y.Doc): string {
  const { layers, features } = readMap(doc);
  return layers
    .map((l) => [l.name, ...[...features.values()].filter((f) => f.layer === l.id && f.label).map((f) => `  ${f.label}`)].join('\n'))
    .join('\n');
}

export interface ImportResult {
  shapes: { geometry: Geometry; label: string }[];
  problems: string[];
}

/** Reads GeoJSON. Shapes that cannot be used are reported one by one rather than failing the whole file. */
export function importGeoJson(input: unknown): ImportResult {
  const result: ImportResult = { shapes: [], problems: [] };
  const root = input as { type?: unknown; features?: unknown; crs?: { properties?: { name?: unknown } } } | null;
  const system = root?.crs?.properties?.name;
  if (system !== undefined && !/CRS84|EPSG:+4326$/.test(String(system))) {
    return { shapes: [], problems: [`The file uses coordinate system ${text(String(system), 80)}. Convert it to WGS 84 (EPSG:4326) first.`] };
  }
  let over = 0;
  const list = root?.type === 'FeatureCollection' && Array.isArray(root.features) ? root.features : root ? [root] : [];

  const add = (geometry: unknown, label: string, where: string): void => {
    const g = geometry as { type?: string; coordinates?: unknown; geometries?: unknown } | null;
    if (!g || typeof g !== 'object') return void result.problems.push(`${where} has no shape`);
    if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
      for (const part of g.geometries) add(part, label, where);
      return;
    }
    const multi = /^Multi(Point|LineString|Polygon)$/.exec(g.type ?? '');
    if (multi && Array.isArray(g.coordinates)) {
      for (const coordinates of g.coordinates) add({ type: multi[1], coordinates }, label, where);
      return;
    }
    // Elevation is dropped; the map is flat.
    const flatten = (c: unknown): unknown =>
      Array.isArray(c) ? (typeof c[0] === 'number' ? c.slice(0, 2) : c.map(flatten)) : c;
    const flat = { type: g.type, coordinates: flatten(g.coordinates) };
    const problem = geometryProblem(flat, MAX_FEATURE_VERTICES);
    if (problem) result.problems.push(`${where} ${problem}`);
    else if (result.shapes.length >= MAX_FEATURES) over++;
    else result.shapes.push({ geometry: flat as Geometry, label });
  };
  list.forEach((item: unknown, i) => {
    const f = item as { type?: unknown; geometry?: unknown; properties?: Record<string, unknown> | null } | null;
    const p = f?.properties ?? {};
    const found = p.name ?? p.Name ?? p.NAME ?? p.title ?? p.label;
    const label = typeof found === 'string' || typeof found === 'number' ? text(String(found)) : '';
    add(f?.type === 'Feature' ? f.geometry : f, label, `Item ${i + 1}${label ? ` (${label})` : ''}`);
  });
  if (list.length === 0) result.problems.push('The file has no shapes');
  if (over > 0) result.problems.push(`${over} shapes did not fit; a map can hold ${MAX_FEATURES}`);
  return result;
}
