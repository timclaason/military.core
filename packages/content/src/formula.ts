/**
 * Formula language for spreadsheets.
 *
 * Stored formulas point at cells by stable row and column IDs, written `#[column:row]`, with `$` before a
 * part that should not move when the formula is filled. People see and type A1-style references instead.
 */
export type Value = number | string | boolean | null;
export type ErrorCode = '#REF!' | '#NAME?' | '#VALUE!' | '#DIV/0!' | '#N/A' | '#CYCLE!' | '#LIMIT!' | '#ERROR!';
export class FormulaError {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    this.code = code;
  }
}
export type Result = Value | FormulaError;

type Node =
  | { t: 'value'; value: Value }
  | { t: 'error'; code: ErrorCode }
  | { t: 'cell'; key: string }
  | { t: 'range'; from: string; to: string }
  | { t: 'unary'; op: string; arg: Node }
  | { t: 'binary'; op: string; left: Node; right: Node }
  | { t: 'call'; name: string; args: Node[] };

const TOKEN =
  /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|"((?:[^"]|"")*)"|#\[\$?([a-z0-9]+):\$?([a-z0-9]+)\]|(#REF!)|([A-Za-z_][A-Za-z0-9_]*)|(<=|>=|<>|[-+*/^&=<>(),:%]))/y;
type Token = { kind: 'number' | 'string' | 'cell' | 'bad' | 'name' | 'op'; text: string };

const MAX_LENGTH = 8000;
const MAX_DEPTH = 60;
class SyntaxProblem extends Error {}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const end = source.trimEnd().length;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < end) {
    const m = TOKEN.exec(source);
    if (!m) throw new SyntaxProblem();
    if (m[1] !== undefined) tokens.push({ kind: 'number', text: m[1] });
    else if (m[2] !== undefined) tokens.push({ kind: 'string', text: m[2].replaceAll('""', '"') });
    else if (m[3] !== undefined) tokens.push({ kind: 'cell', text: `${m[3]}:${m[4]}` });
    else if (m[5] !== undefined) tokens.push({ kind: 'bad', text: m[5] });
    else if (m[6] !== undefined) tokens.push({ kind: 'name', text: m[6].toUpperCase() });
    else tokens.push({ kind: 'op', text: m[7]! });
  }
  return tokens;
}

const LEVELS_OF_BINDING = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];

/** Parses the text after the equals sign. */
export function parseFormula(source: string): Node {
  if (source.length > MAX_LENGTH) return { t: 'error', code: '#LIMIT!' };
  try {
    const tokens = tokenize(source);
    let at = 0;
    let depth = 0;
    const isOp = (text: string) => tokens[at]?.kind === 'op' && tokens[at]!.text === text;
    const expect = (text: string) => {
      if (!isOp(text)) throw new SyntaxProblem();
      at += 1;
    };
    const binary = (level: number): Node => {
      const ops = LEVELS_OF_BINDING[level];
      if (!ops) return unary();
      let left = binary(level + 1);
      while (tokens[at]?.kind === 'op' && ops.includes(tokens[at]!.text)) {
        const op = tokens[at++]!.text;
        left = { t: 'binary', op, left, right: binary(level + 1) };
      }
      return left;
    };
    const unary = (): Node => {
      if (++depth > MAX_DEPTH) throw new SyntaxProblem();
      let node: Node;
      // A sign binds tighter than ^, as is usual in spreadsheets: -2^2 is 4.
      if (isOp('-') || isOp('+')) node = { t: 'unary', op: tokens[at++]!.text, arg: unary() };
      else node = primary();
      while (isOp('%')) {
        at += 1;
        node = { t: 'unary', op: '%', arg: node };
      }
      depth -= 1;
      return node;
    };
    const primary = (): Node => {
      const token = tokens[at++];
      if (!token) throw new SyntaxProblem();
      switch (token.kind) {
        case 'number':
          return { t: 'value', value: Number(token.text) };
        case 'string':
          return { t: 'value', value: token.text };
        case 'bad':
          return { t: 'error', code: '#REF!' };
        case 'cell': {
          if (!isOp(':')) return { t: 'cell', key: token.text };
          at += 1;
          const end = tokens[at++];
          if (end?.kind === 'bad') return { t: 'error', code: '#REF!' };
          if (end?.kind !== 'cell') throw new SyntaxProblem();
          return { t: 'range', from: token.text, to: end.text };
        }
        case 'name': {
          if (!isOp('(')) {
            if (token.text === 'TRUE' || token.text === 'FALSE') return { t: 'value', value: token.text === 'TRUE' };
            return { t: 'error', code: '#NAME?' };
          }
          at += 1;
          const args: Node[] = [];
          if (!isOp(')')) {
            args.push(binary(0));
            while (isOp(',')) {
              at += 1;
              args.push(binary(0));
            }
          }
          expect(')');
          return { t: 'call', name: token.text, args };
        }
        case 'op': {
          if (token.text !== '(') throw new SyntaxProblem();
          const inner = binary(0);
          expect(')');
          return inner;
        }
      }
    };
    const tree = binary(0);
    if (at !== tokens.length) throw new SyntaxProblem();
    return tree;
  } catch (error) {
    if (error instanceof SyntaxProblem) return { t: 'error', code: '#ERROR!' };
    throw error;
  }
}

/** Interprets what someone typed into a cell that is not a formula. */
export function parseLiteral(raw: string): Value {
  if (raw === '') return null;
  if (raw.startsWith("'")) return raw.slice(1);
  const text = raw.trim();
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?%?$/i.test(text)) {
    return text.endsWith('%') ? Number(text.slice(0, -1)) / 100 : Number(text);
  }
  if (/^true$/i.test(text)) return true;
  if (/^false$/i.test(text)) return false;
  return raw;
}

export interface SheetSource {
  columns: string[];
  rows: string[];
  /** Raw cell input by `column:row` ID key. */
  cells: ReadonlyMap<string, string>;
}
/** Looks up a field of a plan item. Returns undefined if the reader cannot see it. */
export type PlanLookup = (id: string, field: string) => Value | undefined;

const MAX_RANGE = 200_000;
const MAX_WORK = 5_000_000;
class Failure extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}
const fail = (code: ErrorCode): never => {
  throw new Failure(code);
};

const toNumber = (v: Value): number => {
  if (v === null) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const parsed = v.trim() === '' ? Number.NaN : Number(v);
  return Number.isNaN(parsed) ? fail('#VALUE!') : parsed;
};
const finite = (n: number): number => (Number.isFinite(n) ? n : fail('#VALUE!'));
const toText = (v: Value): string => (v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v));
const toBoolean = (v: Value): boolean => (typeof v === 'boolean' ? v : toNumber(v) !== 0);
const toTime = (v: Value): number => {
  const time = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isNaN(time) ? fail('#VALUE!') : time;
};

function compare(a: Value, b: Value): number {
  const left = a ?? (typeof b === 'string' ? '' : 0);
  const right = b ?? (typeof a === 'string' ? '' : 0);
  if (typeof left !== typeof right) {
    const order = ['number', 'string', 'boolean'];
    return order.indexOf(typeof left) - order.indexOf(typeof right);
  }
  const [x, y] = typeof left === 'string' ? [left.toLowerCase(), (right as string).toLowerCase()] : [left, right];
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Builds a test from a criterion such as 5, "Ready" or ">=10". */
function criterion(v: Value): (candidate: Value) => boolean {
  const m = typeof v === 'string' ? /^(<=|>=|<>|=|<|>)(.*)$/s.exec(v) : null;
  const operand = m ? parseLiteral(m[2]!) : typeof v === 'string' ? parseLiteral(v) : v;
  const op = m?.[1] ?? '=';
  return (candidate) => {
    const same = typeof candidate === typeof operand;
    if (op === '<>') return !same || compare(candidate, operand) !== 0;
    if (!same || candidate === null) return false;
    const c = compare(candidate, operand);
    return op === '=' ? c === 0 : op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0;
  };
}

/** Evaluates every cell. Results are keyed by `column:row` ID. */
export function evaluateSheet(sheet: SheetSource, plan: PlanLookup = () => undefined): Map<string, Result> {
  const columnAt = new Map(sheet.columns.map((id, i) => [id, i]));
  const rowAt = new Map(sheet.rows.map((id, i) => [id, i]));
  const results = new Map<string, Result>();
  const parsed = new Map<string, Node>();
  let work = 0;
  const spend = (amount: number) => {
    work += amount;
    if (work > MAX_WORK) fail('#LIMIT!');
  };

  const position = (key: string) => {
    const [column, row] = key.split(':') as [string, string];
    const c = columnAt.get(column);
    const r = rowAt.get(row);
    return c === undefined || r === undefined ? undefined : { c, r };
  };
  const keysIn = (from: string, to: string): string[] => {
    const a = position(from);
    const b = position(to);
    if (!a || !b) return fail('#REF!');
    const [c1, c2, r1, r2] = [Math.min(a.c, b.c), Math.max(a.c, b.c), Math.min(a.r, b.r), Math.max(a.r, b.r)];
    const size = (c2 - c1 + 1) * (r2 - r1 + 1);
    if (size > MAX_RANGE) fail('#LIMIT!');
    spend(size);
    const keys: string[] = [];
    for (let r = r1; r <= r2; r += 1) for (let c = c1; c <= c2; c += 1) keys.push(`${sheet.columns[c]}:${sheet.rows[r]}`);
    return keys;
  };
  const read = (key: string): Value => {
    if (!position(key)) return fail('#REF!');
    const result = results.get(key) ?? null;
    if (result instanceof FormulaError) return fail(result.code);
    return result;
  };
  const listOf = (node: Node | undefined): Value[] => {
    if (!node) return fail('#VALUE!');
    return node.t === 'range' ? keysIn(node.from, node.to).map(read) : [evaluate(node)];
  };
  /** Text and booleans inside a range are skipped; a direct argument must be a number. */
  const numbers = (args: Node[]): number[] =>
    args.flatMap((arg) =>
      arg.t === 'range' || arg.t === 'cell'
        ? listOf(arg).filter((v): v is number => typeof v === 'number')
        : [toNumber(evaluate(arg))],
    );

  const FUNCTIONS: Record<string, (args: Node[]) => Value> = {
    SUM: (a) => numbers(a).reduce((x, y) => x + y, 0),
    AVERAGE: (a) => {
      const n = numbers(a);
      return n.length ? n.reduce((x, y) => x + y, 0) / n.length : fail('#DIV/0!');
    },
    MIN: (a) => numbers(a).reduce<number | null>((x, y) => (x === null || y < x ? y : x), null) ?? 0,
    MAX: (a) => numbers(a).reduce<number | null>((x, y) => (x === null || y > x ? y : x), null) ?? 0,
    COUNT: (a) => numbers(a).length,
    COUNTA: (a) => a.flatMap(listOf).filter((v) => v !== null).length,
    COUNTIF: ([range, test]) => {
      const matches = criterion(value(test));
      return listOf(range).filter(matches).length;
    },
    SUMIF: ([range, test, sumRange]) => {
      const matches = criterion(value(test));
      const candidates = listOf(range);
      const amounts = sumRange ? listOf(sumRange) : candidates;
      return candidates.reduce<number>((total, candidate, i) => {
        const amount = amounts[i];
        return matches(candidate) && typeof amount === 'number' ? total + amount : total;
      }, 0);
    },
    IF: ([test, yes, no]) => (toBoolean(value(test)) ? value(yes) : no ? evaluate(no) : false),
    IFERROR: ([attempt, fallback]) => {
      try {
        return value(attempt);
      } catch (error) {
        if (error instanceof Failure && error.code !== '#LIMIT!') return value(fallback);
        throw error;
      }
    },
    AND: (a) => a.flatMap(listOf).every(toBoolean),
    OR: (a) => a.flatMap(listOf).some(toBoolean),
    NOT: ([a]) => !toBoolean(value(a)),
    ROUND: ([a, digits]) => {
      const n = toNumber(value(a));
      const factor = 10 ** Math.trunc(digits ? toNumber(evaluate(digits)) : 0);
      // The nudge corrects values such as 1.005, which are stored slightly low.
      return finite((Math.sign(n) * Math.round(Math.abs(n) * factor * (1 + Number.EPSILON))) / factor);
    },
    ABS: ([a]) => Math.abs(toNumber(value(a))),
    INT: ([a]) => Math.floor(toNumber(value(a))),
    MOD: ([a, b]) => {
      const divisor = toNumber(value(b));
      if (divisor === 0) return fail('#DIV/0!');
      const n = toNumber(value(a));
      return n - divisor * Math.floor(n / divisor);
    },
    SQRT: ([a]) => finite(Math.sqrt(toNumber(value(a)))),
    LEN: ([a]) => toText(value(a)).length,
    UPPER: ([a]) => toText(value(a)).toUpperCase(),
    LOWER: ([a]) => toText(value(a)).toLowerCase(),
    TRIM: ([a]) => toText(value(a)).trim().replace(/ +/g, ' '),
    LEFT: ([a, n]) => toText(value(a)).slice(0, Math.max(0, n ? toNumber(evaluate(n)) : 1)),
    RIGHT: ([a, n]) => {
      const count = Math.max(0, n ? toNumber(evaluate(n)) : 1);
      return count === 0 ? '' : toText(value(a)).slice(-count);
    },
    // FIND_VALUE(wanted, search range, result range, [if missing])
    FIND_VALUE: ([wanted, search, found, missing]) => {
      const target = value(wanted);
      const index = listOf(search).findIndex((v) => typeof v === typeof target && compare(v, target) === 0);
      if (index < 0) return missing ? evaluate(missing) : fail('#N/A');
      const values = listOf(found);
      return index < values.length ? values[index]! : fail('#REF!');
    },
    // Hours between two ISO 8601 date-times, for timelines.
    HOURS_BETWEEN: ([start, end]) => (toTime(value(end)) - toTime(value(start))) / 3_600_000,
    ADD_HOURS: ([start, hours]) => {
      const time = new Date(toTime(value(start)) + toNumber(value(hours)) * 3_600_000);
      return Number.isNaN(time.getTime()) ? fail('#VALUE!') : time.toISOString().replace(':00.000Z', 'Z');
    },
    PLAN: ([id, field]) => {
      const found = plan(toText(value(id)), toText(value(field)));
      return found === undefined ? fail('#N/A') : found;
    },
  };
  const value = (node: Node | undefined): Value => (node ? evaluate(node) : fail('#VALUE!'));

  function evaluate(node: Node): Value {
    spend(1);
    switch (node.t) {
      case 'value':
        return node.value;
      case 'error':
        return fail(node.code);
      case 'cell':
        return read(node.key);
      case 'range':
        return fail('#VALUE!');
      case 'unary': {
        const n = toNumber(evaluate(node.arg));
        return node.op === '-' ? -n : node.op === '%' ? n / 100 : n;
      }
      case 'binary': {
        const left = evaluate(node.left);
        const right = evaluate(node.right);
        switch (node.op) {
          case '&': {
            const text = toText(left) + toText(right);
            return text.length > 100_000 ? fail('#LIMIT!') : text;
          }
          case '=':
            return compare(left, right) === 0;
          case '<>':
            return compare(left, right) !== 0;
          case '<':
            return compare(left, right) < 0;
          case '>':
            return compare(left, right) > 0;
          case '<=':
            return compare(left, right) <= 0;
          case '>=':
            return compare(left, right) >= 0;
        }
        const a = toNumber(left);
        const b = toNumber(right);
        if (node.op === '/' && b === 0) return fail('#DIV/0!');
        return finite(node.op === '+' ? a + b : node.op === '-' ? a - b : node.op === '*' ? a * b : node.op === '/' ? a / b : a ** b);
      }
      case 'call': {
        const fn = Object.hasOwn(FUNCTIONS, node.name) ? FUNCTIONS[node.name] : undefined;
        return fn ? fn(node.args) : fail('#NAME?');
      }
    }
  }

  const attempt = (action: () => Value): Result => {
    try {
      return action();
    } catch (error) {
      if (error instanceof Failure) return new FormulaError(error.code);
      throw error;
    }
  };
  const dependencies = (node: Node): string[] => {
    switch (node.t) {
      case 'cell':
        return [node.key];
      case 'range':
        return keysIn(node.from, node.to);
      case 'unary':
        return dependencies(node.arg);
      case 'binary':
        return [...dependencies(node.left), ...dependencies(node.right)];
      case 'call':
        return node.args.flatMap(dependencies);
      default:
        return [];
    }
  };

  for (const [key, raw] of sheet.cells) {
    if (!position(key)) continue;
    if (raw.startsWith('=')) parsed.set(key, parseFormula(raw.slice(1)));
    else results.set(key, parseLiteral(raw));
  }
  // Depth-first with an explicit stack: a long chain of formulas would overflow the call stack.
  const open = new Set<string>();
  for (const start of parsed.keys()) {
    const stack = [start];
    while (stack.length > 0) {
      const key = stack[stack.length - 1]!;
      if (results.has(key)) {
        stack.pop();
        continue;
      }
      const node = parsed.get(key)!;
      if (!open.has(key)) {
        open.add(key);
        let needed: string[] = [];
        const problem = attempt(() => {
          needed = dependencies(node).filter((k) => parsed.has(k) && !results.has(k));
          return null;
        });
        if (problem instanceof FormulaError) results.set(key, problem);
        else if (needed.some((k) => open.has(k))) results.set(key, new FormulaError('#CYCLE!'));
        else if (needed.length > 0) {
          for (const k of needed) stack.push(k);
          continue;
        }
      }
      if (!results.has(key)) results.set(key, attempt(() => evaluate(node)));
      open.delete(key);
      stack.pop();
    }
  }
  return results;
}

export function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
const columnIndex = (name: string): number =>
  [...name.toUpperCase()].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1;

type Grid = Pick<SheetSource, 'columns' | 'rows'>;

/** Turns typed A1 references into stable ones. References outside the grid become #REF!. */
export function toStored(input: string, grid: Grid): string {
  if (!input.startsWith('=')) return input;
  return input.replace(
    // Numbers are matched first so that the "e3" in 1.5e3 is not taken for a cell.
    /"(?:[^"]|"")*"|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*(?=\s*\()|(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d{0,6})(?![A-Za-z0-9_])|[A-Za-z_][A-Za-z0-9_]*/g,
    (match, fixedColumn: string, column?: string, fixedRow?: string, row?: string) => {
      if (column === undefined) return match;
      const c = grid.columns[columnIndex(column)];
      const r = grid.rows[Number(row) - 1];
      return c && r ? `#[${fixedColumn}${c}:${fixedRow}${r}]` : '#REF!';
    },
  );
}

const STORED_REF = /"(?:[^"]|"")*"|#\[(\$?)([a-z0-9]+):(\$?)([a-z0-9]+)\]/g;

function mapStored(stored: string, replace: (fixedColumn: string, column: string, fixedRow: string, row: string) => string) {
  if (!stored.startsWith('=')) return stored;
  return stored.replace(STORED_REF, (match, fc: string, c?: string, fr?: string, r?: string) =>
    c === undefined ? match : replace(fc, c, fr!, r!),
  );
}

/** Turns stable references back into A1 references at their current positions. */
export function toDisplayer(grid: Grid): (stored: string) => string {
  const columnAt = new Map(grid.columns.map((id, i) => [id, i]));
  const rowAt = new Map(grid.rows.map((id, i) => [id, i]));
  return (stored) =>
    mapStored(stored, (fc, column, fr, row) => {
      const c = columnAt.get(column);
      const r = rowAt.get(row);
      return c === undefined || r === undefined ? '#REF!' : `${fc}${columnName(c)}${fr}${r + 1}`;
    });
}

/** Moves the relative references in a formula, for filling and copying. */
export function shiftFormula(stored: string, grid: Grid, columns: number, rows: number): string {
  return mapStored(stored, (fc, column, fr, row) => {
    const c = fc ? column : grid.columns[grid.columns.indexOf(column) + columns];
    const r = fr ? row : grid.rows[grid.rows.indexOf(row) + rows];
    return c && r ? `#[${fc}${c}:${fr}${r}]` : '#REF!';
  });
}

/** Functions other spreadsheet programs evaluate the same way, so exports can keep them live. */
const PORTABLE = new Set([
  'SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA', 'COUNTIF', 'SUMIF', 'IF', 'IFERROR', 'AND', 'OR', 'NOT',
  'ROUND', 'ABS', 'INT', 'MOD', 'SQRT', 'LEN', 'UPPER', 'LOWER', 'TRIM', 'LEFT', 'RIGHT',
]);
export function isPortable(stored: string): boolean {
  const check = (node: Node): boolean => {
    switch (node.t) {
      case 'error':
        return false;
      case 'unary':
        return check(node.arg);
      case 'binary':
        return check(node.left) && check(node.right);
      case 'call':
        return PORTABLE.has(node.name) && node.args.every(check);
      default:
        return true;
    }
  };
  return check(parseFormula(stored.slice(1)));
}
