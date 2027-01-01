import { mgrs } from './mgrs.ts';
import { type Geometry, geometryProblem, measure } from './geo.ts';

export const FIELD_KINDS = ['text', 'longtext', 'number', 'boolean', 'enum', 'datetime', 'mgrs', 'geometry', 'sidc'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  options?: string[];
  /** Retired fields keep their stored values but are no longer required. */
  retired?: boolean;
}

export type ObjectData = Record<string, unknown>;
export interface FieldIssue {
  field: string;
  message: string;
}

export function isMgrs(value: string): boolean {
  const compact = value.replace(/\s+/g, '').toUpperCase();
  const match = /^(\d{1,2})[C-HJ-NP-X][A-HJ-NP-Z][A-HJ-NP-V](\d*)$/.exec(compact);
  if (!match || match[2]!.length % 2 !== 0 || match[2]!.length > 10) return false;
  const zone = Number(match[1]);
  if (zone < 1 || zone > 60) return false;
  try {
    return mgrs.toPoint(compact).every(Number.isFinite);
  } catch {
    return false;
  }
}

/** MIL-STD-2525D/E numeric codes (20 or 30 digits) or 2525C letter codes (15 characters). */
export const isSidc = (value: string): boolean => /^(\d{20}|\d{30}|[A-Z][A-Z0-9*-]{14})$/.test(value);

const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function check(field: FieldDef, value: unknown): string | undefined {
  switch (field.kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? undefined : 'must be a number';
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'must be true or false';
    case 'enum':
      return field.options?.includes(value as string) ? undefined : `must be one of: ${field.options?.join(', ')}`;
    case 'geometry':
      return geometryProblem(value);
  }
  if (typeof value !== 'string') return 'must be text';
  switch (field.kind) {
    case 'datetime':
      return ISO_DATETIME.test(value) && !Number.isNaN(Date.parse(value))
        ? undefined
        : 'must be an ISO 8601 date-time with a time zone';
    case 'mgrs':
      return isMgrs(value) ? undefined : 'must be a valid MGRS coordinate';
    case 'sidc':
      return isSidc(value) ? undefined : 'must be a MIL-STD-2525 symbol code';
  }
  return undefined;
}

const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/** Validates data against a type's current fields and drops blank values. */
export function validateData(fields: FieldDef[], input: ObjectData): { data: ObjectData; issues: FieldIssue[] } {
  const data: ObjectData = {};
  const issues: FieldIssue[] = [];
  const known = new Set(fields.map((f) => f.key));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) issues.push({ field: key, message: 'is not defined for this type' });
  }
  for (const field of fields) {
    const value = Object.hasOwn(input, field.key) ? input[field.key] : undefined;
    if (isBlank(value)) {
      if (field.required && !field.retired) issues.push({ field: field.key, message: 'is required' });
      continue;
    }
    // Values in retired fields may predate later rules, so they are carried through unchecked.
    const message = field.retired ? undefined : check(field, value);
    if (message) issues.push({ field: field.key, message });
    else data[field.key] = value;
  }
  return { data, issues };
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** Formats a time as a Zulu date-time group, such as 120600ZMAR27. */
export function formatDtg(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}Z${MONTHS[d.getUTCMonth()]}${two(d.getUTCFullYear() % 100)}`;
}

/** How times are shown: as date-time groups (`dtg`), or as ISO 8601 dates and times in UTC (`iso`), such as 2027-03-12 06:00Z. */
export type DateTimeStyle = 'dtg' | 'iso';
export const DATE_TIME_STYLES = ['dtg', 'iso'] as const satisfies readonly DateTimeStyle[];

export function formatDateTime(value: string, style: DateTimeStyle = 'dtg'): string {
  if (style === 'dtg') return formatDtg(value);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}Z`;
}

/** Text for a stored field value, as shown in documents and exports. */
export function formatField(field: FieldDef | undefined, value: unknown, style: DateTimeStyle = 'dtg'): string {
  if (value === undefined || value === null) return '';
  if (field?.kind === 'datetime') return formatDateTime(String(value), style);
  if (field?.kind === 'geometry') return geometryProblem(value) ? '' : measure(value as Geometry);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return typeof value === 'number' ? value.toLocaleString('en-US') : String(value);
}
