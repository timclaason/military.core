import { mgrs } from './mgrs.ts';
import type { FieldDef, ObjectData } from './fields.ts';

/** Longitude, latitude (WGS 84). */
export type Position = [number, number];
/** The GeoJSON (RFC 7946) shapes that can be drawn. */
export type Geometry =
  | { type: 'Point'; coordinates: Position }
  | { type: 'LineString'; coordinates: Position[] }
  | { type: 'Polygon'; coordinates: Position[][] };

export const MAX_VERTICES = 2000;

const isPosition = (p: unknown): p is Position =>
  Array.isArray(p) &&
  p.length === 2 &&
  p.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
  Math.abs(p[0] as number) <= 180 &&
  Math.abs(p[1] as number) <= 90;
const samePlace = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1];
const isRing = (r: unknown): r is Position[] =>
  Array.isArray(r) && r.length >= 4 && r.every(isPosition) && samePlace(r[0] as Position, r.at(-1) as Position);

/** Returns what is wrong with a shape, or undefined if it is valid. */
export function geometryProblem(value: unknown, maxVertices = MAX_VERTICES): string | undefined {
  if (typeof value !== 'object' || value === null) return 'must be a shape';
  const { type, coordinates: c, ...rest } = value as { type?: unknown; coordinates?: unknown };
  if (Object.keys(rest).length > 0) return 'must contain only a type and coordinates';
  const tooMany = `has more than ${maxVertices} points`;
  switch (type) {
    case 'Point':
      return isPosition(c) ? undefined : 'has a position outside the world';
    case 'LineString':
      if (!Array.isArray(c) || c.length < 2) return 'needs at least two points';
      if (c.length > maxVertices) return tooMany;
      return c.every(isPosition) ? undefined : 'has a position outside the world';
    case 'Polygon':
      if (!Array.isArray(c) || c.length === 0) return 'needs at least three points';
      if (c.reduce((n: number, r: unknown) => n + (Array.isArray(r) ? r.length : 0), 0) > maxVertices) return tooMany;
      return c.every(isRing) ? undefined : 'must be a closed area with at least three valid points';
    default:
      return 'must be a point, line or area';
  }
}

export function mgrsToPosition(value: string): Position | undefined {
  try {
    const [lon, lat] = mgrs.toPoint(value.replace(/\s+/g, '').toUpperCase());
    return isPosition([lon, lat]) ? [lon, lat] : undefined;
  } catch {
    return undefined;
  }
}

/** Accuracy is the number of digits per axis: 5 is 1 m, 4 is 10 m. MGRS here covers 80°S to 84°N. */
export function positionToMgrs([lon, lat]: Position, accuracy = 5): string | undefined {
  if (lat < -80 || lat > 84) return undefined;
  try {
    // Longitude is wrapped because maps let people scroll past the date line.
    return mgrs.forward([((((lon + 180) % 360) + 360) % 360) - 180, lat], accuracy);
  } catch {
    return undefined;
  }
}

/** Spaces the parts of a grid reference for reading: 18S UJ 23480 06470. */
export function formatMgrs(value: string): string {
  const m = /^(\d{1,2}[A-Z])([A-Z]{2})(\d*)$/.exec(value);
  if (!m) return value;
  const half = m[3]!.length / 2;
  return [m[1], m[2], m[3]!.slice(0, half), m[3]!.slice(half)].filter(Boolean).join(' ');
}

export const isMappable = (fields: FieldDef[]): boolean =>
  fields.some((f) => !f.retired && (f.kind === 'geometry' || f.kind === 'mgrs'));

/** Where an item is: its drawn shape if it has one, otherwise its grid reference. */
export function geometryOf(fields: FieldDef[], data: ObjectData): Geometry | undefined {
  for (const f of fields) {
    if (f.kind === 'geometry' && !f.retired && geometryProblem(data[f.key]) === undefined) return data[f.key] as Geometry;
  }
  for (const f of fields) {
    const value = data[f.key];
    if (f.kind !== 'mgrs' || f.retired || typeof value !== 'string') continue;
    const position = mgrsToPosition(value);
    if (position) return { type: 'Point', coordinates: position };
  }
  return undefined;
}

const RADIUS = 6_371_008.8;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in meters. */
export function distance([lon1, lat1]: Position, [lon2, lat2]: Position): number {
  const a =
    Math.sin(radians(lat2 - lat1) / 2) ** 2 +
    Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(radians(lon2 - lon1) / 2) ** 2;
  return 2 * RADIUS * Math.asin(Math.min(1, Math.sqrt(a)));
}
export const lineLength = (line: Position[]): number =>
  line.slice(1).reduce((total, p, i) => total + distance(line[i]!, p), 0);

/** Area in square meters on a sphere, less any holes. */
export function polygonArea(rings: Position[][]): number {
  const ringArea = (ring: Position[]) =>
    Math.abs(
      ring.slice(1).reduce((sum, [lon, lat], i) => {
        const [previousLon, previousLat] = ring[i]!;
        return sum + radians(lon - previousLon) * (2 + Math.sin(radians(previousLat)) + Math.sin(radians(lat)));
      }, 0) *
        RADIUS ** 2,
    ) / 2;
  return rings.slice(1).reduce((area, hole) => area - ringArea(hole), ringArea(rings[0] ?? []));
}

/** Describes size on a sphere, which is within about 0.5% of the true value. */
export function measure(geometry: Geometry): string {
  const show = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: 3 });
  const metres = (m: number) => (m < 1000 ? `${show(m)} m` : `${show(m / 1000)} km`);
  switch (geometry.type) {
    case 'Point':
      return formatMgrs(positionToMgrs(geometry.coordinates) ?? geometry.coordinates.map((n) => n.toFixed(5)).join(', '));
    case 'LineString':
      return metres(lineLength(geometry.coordinates));
    case 'Polygon': {
      const area = polygonArea(geometry.coordinates);
      return area < 100_000 ? `${show(area)} m²` : `${show(area / 1e6)} km²`;
    }
  }
}

/** Where to put a label: the middle vertex of a line, or the average of an area's corners. */
export function labelPosition(geometry: Geometry): Position {
  if (geometry.type === 'Point') return geometry.coordinates;
  if (geometry.type === 'LineString') return geometry.coordinates[Math.floor((geometry.coordinates.length - 1) / 2)]!;
  const corners = geometry.coordinates[0]!.slice(1);
  const mean = (axis: 0 | 1) => corners.reduce((sum, p) => sum + p[axis], 0) / corners.length;
  return [mean(0), mean(1)];
}
