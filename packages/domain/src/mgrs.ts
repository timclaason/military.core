/**
 * The mgrs package has only a default export under Node and only named exports in the build bundlers use, so
 * neither import form works everywhere. This takes whichever is there.
 */
import * as loaded from 'mgrs';

interface Mgrs {
  toPoint(value: string): [number, number];
  forward(position: [number, number], accuracy?: number): string;
}
const exports = loaded as unknown as Partial<Mgrs> & Record<string, unknown>;
// Read by name, so bundlers do not warn about a default export their build lacks.
const fallback = 'default';
export const mgrs = (typeof exports.toPoint === 'function' ? exports : exports[fallback]) as Mgrs;
