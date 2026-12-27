import type { PdfDocument } from './types.js';
import { PaperloomError, type ErrorCode } from './errors.js';
import { isLength, PAGE_SIZE_NAMES } from './units.js';

/** Collects problems. `nested` is true inside cells, lists and columns, where page breaks make no sense. */
interface Ctx { errors: PaperloomError[]; depth: number; nested: boolean }
type Check = (v: unknown, path: string, c: Ctx) => void;

const MAX_DEPTH = 100;
const MAX_ERRORS = 100;

function fail(c: Ctx, path: string, message: string, hint: string, code: ErrorCode = 'INVALID_FIELD'): void {
  if (c.errors.length < MAX_ERRORS) c.errors.push(new PaperloomError(code, path, message, hint));
}
function show(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v);
  if (v === null || typeof v === 'number' || typeof v === 'boolean' || v === undefined) return String(v);
  return Array.isArray(v) ? 'an array' : typeof v === 'object' ? 'an object' : `a ${typeof v}`;
}
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v) as unknown;
  // Accept objects from other realms (iframes, vm contexts): their prototype has no prototype.
  return p === null || Object.getPrototypeOf(p) === null;
}
const join = (path: string, key: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(key) ? (path ? `${path}.${key}` : key) : `${path}[${JSON.stringify(key)}]`;

const is = (test: (v: unknown) => boolean, expected: string, hint: string): Check => (v, p, c) => {
  if (!test(v)) fail(c, p, `expected ${expected}, got ${show(v)}.`, hint);
};
const str = is((v) => typeof v === 'string', 'a string', 'Pass a string.');
const nonEmpty = is((v) => typeof v === 'string' && v !== '', 'a non-empty string', 'Pass a non-empty string.');
const bool = is((v) => typeof v === 'boolean', 'true or false', 'Pass a boolean.');
const num = (min: number, max: number, integer = false): Check =>
  is((v) => typeof v === 'number' && v >= min && v <= max && (!integer || Number.isInteger(v)),
    `${integer ? 'a whole number' : 'a number'} ${max === Infinity ? `of at least ${min}` : `from ${min} to ${max}`}`, 'Change the value to be in range.');
const oneOf = (...values: readonly unknown[]): Check =>
  is((v) => values.includes(v), `one of ${values.map(show).join(', ')}`, 'Use one of the listed values.');
const LENGTH_HINT = 'Use a number or a string with a unit: pt, mm, cm, in or px, such as "12mm".';
const lengthNum = (v: unknown): number => (typeof v === 'number' ? v : parseFloat(v as string));
const length = is((v) => isLength(v) && lengthNum(v) >= 0, 'a length of zero or more', LENGTH_HINT);
const positive = is((v) => isLength(v) && lengthNum(v) > 0, 'a length greater than zero', LENGTH_HINT);
const signedLength = is(isLength, 'a length', LENGTH_HINT);
const track = is(
  (v) => v === 'auto' || (isLength(v) && lengthNum(v) > 0) || (typeof v === 'string' && /^(\d+\.?\d*|\.\d+)(%|fr)$/.test(v) && parseFloat(v) > 0),
  'a column width', 'Use a length ("30mm"), a percentage ("25%"), a share ("1fr") or "auto".');
const color = is((v) => typeof v === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v), 'a hex color', 'Use "#rgb" or "#rrggbb".');

const obj = (fields: Readonly<Record<string, Check>>, required: readonly string[] = []): Check => (v, p, c) => {
  if (!isPlainObject(v)) return fail(c, p, `expected an object, got ${show(v)}.`, `Allowed fields: ${Object.keys(fields).join(', ')}.`);
  for (const key of required) if (v[key] === undefined) fail(c, join(p, key), 'this field is required.', `Add "${key}".`);
  for (const key of Object.keys(v)) {
    if (v[key] === undefined) continue;
    const check = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (check) check(v[key], join(p, key), c);
    else fail(c, join(p, key), 'unknown field.', `Allowed fields: ${Object.keys(fields).join(', ')}.`);
  }
};
const list = (item: Check, minItems = 0): Check => (v, p, c) => {
  if (!Array.isArray(v)) return fail(c, p, `expected an array, got ${show(v)}.`, 'Wrap the value in [ ].');
  if (v.length < minItems) fail(c, p, `expected at least ${minItems} item(s).`, 'Add an item.');
  for (let i = 0; i < v.length; i++) item(v[i], `${p}[${i}]`, c);
};
const mapOf = (item: Check): Check => (v, p, c) => {
  if (!isPlainObject(v)) return fail(c, p, `expected an object, got ${show(v)}.`, 'Pass an object.');
  for (const key of Object.keys(v)) item(v[key], join(p, key), c);
};
const orNull = (check: Check): Check => (v, p, c) => { if (v !== null) check(v, p, c); };
const sidesOf = (item: Check): Check => {
  const each = obj({ top: item, right: item, bottom: item, left: item });
  const keys = new Set(['top', 'right', 'bottom', 'left']);
  return (v, p, c) => (isPlainObject(v) && Object.keys(v).every((k) => keys.has(k)) ? each : item)(v, p, c);
};
/** Guards against cycles and stack overflow from hostile input. */
const deep = (check: Check): Check => (v, p, c) => {
  if (c.depth >= MAX_DEPTH) return fail(c, p, `content is nested more than ${MAX_DEPTH} levels deep.`, 'Remove the circular reference or flatten the content.');
  c.depth++;
  check(v, p, c);
  c.depth--;
};
const nested = (check: Check): Check => (v, p, c) => {
  const before = c.nested;
  c.nested = true;
  check(v, p, c);
  c.nested = before;
};

const textFields = {
  font: ((v, p, c) => (Array.isArray(v) ? list(nonEmpty, 1) : nonEmpty)(v, p, c)) as Check,
  fontSize: positive, bold: bool, italic: bool, color, background: color, underline: bool, strike: bool,
  lineHeight: num(0.5, 10), letterSpacing: signedLength,
  align: oneOf('start', 'center', 'end', 'left', 'right', 'justify'),
  direction: oneOf('auto', 'ltr', 'rtl'), language: nonEmpty,
};
const textStyle = obj(textFields);
const border = obj({ width: length, color, style: oneOf('solid', 'dashed', 'dotted') }, ['width']);
const cellStyle = obj({ ...textFields, padding: sidesOf(length), border: sidesOf(orNull(border)), verticalAlign: oneOf('top', 'middle', 'bottom') });

const pageBreakField: Check = (v, p, c) => {
  if (c.nested) return fail(c, p, 'page breaks are not allowed inside cells, lists, columns, headers or footers.', 'Move the break to the top level or into a stack.');
  oneOf('page')(v, p, c);
};
const flow = { id: nonEmpty, margin: sidesOf(length), keepTogether: bool, keepWithNext: bool, breakBefore: pageBreakField, breakAfter: pageBreakField };

const LINK_RE = /^(?:https?:\/\/|mailto:|tel:|#.)/i;
const link = is((v) => typeof v === 'string' && LINK_RE.test(v), 'a link', 'Use an http, https, mailto or tel URL, or "#id" to link to a block with that id.');
const spanCheck = obj({ ...textFields, text: str, link }, ['text']);
const strOrSpan: Check = (v, p, c) => { if (typeof v !== 'string') spanCheck(v, p, c); };
const inline: Check = (v, p, c) => (Array.isArray(v) ? list(strOrSpan) : strOrSpan)(v, p, c);

const MARKERS = ['disc', 'circle', 'square', 'decimal', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman'];
const marker: Check = (v, p, c) => {
  if (isPlainObject(v)) {
    if ('format' in v) obj({ format: is((f) => typeof f === 'string' && f.includes('{n}'), 'a format containing {n}', 'For example "({n})".') })(v, p, c);
    else obj({ text: str }, ['text'])(v, p, c);
  } else oneOf(...MARKERS)(v, p, c);
};

const content: Check = deep((v, p, c) => {
  if (Array.isArray(v)) for (let i = 0; i < v.length; i++) contentItem(v[i], `${p}[${i}]`, c);
  else contentItem(v, p, c);
});
const contentItem: Check = (v, p, c) => { if (typeof v !== 'string') block(v, p, c); };
const inner = nested(content);

const listItem: Check = (v, p, c) => {
  if (typeof v === 'string') return;
  if (isPlainObject(v) && v['type'] === 'list') block(v, p, c);
  else if (isPlainObject(v) && 'type' in v) fail(c, p, 'a block cannot be a list item by itself.', 'Wrap it: { content: … }.');
  else obj({ content: inner, marker }, ['content'])(v, p, c);
};

const formatCheck: Check = (v, p, c) => {
  const grouping = oneOf('thousand', 'indian');
  const decimals = num(0, 20, true);
  const kinds: Record<string, Check> = {
    number: obj({ type: str, decimals, group: str, decimal: str, grouping }),
    currency: obj({ type: str, symbol: str, decimals, grouping }, ['symbol']),
    percent: obj({ type: str, decimals }),
    date: obj({ type: str, pattern: nonEmpty }, ['pattern']),
    custom: obj({ type: str, name: nonEmpty }, ['name']),
  };
  pick(kinds, 'format')(v, p, c);
};
function pick(kinds: Readonly<Record<string, Check>>, what: string): Check {
  return (v, p, c) => {
    const names = Object.keys(kinds).join(', ');
    if (!isPlainObject(v)) return fail(c, p, `expected a ${what} object, got ${show(v)}.`, `Pass an object whose "type" is one of: ${names}.`);
    const type = v['type'];
    if (typeof type !== 'string' || !Object.hasOwn(kinds, type)) return fail(c, join(p, 'type'), `unknown ${what} type ${show(type)}.`, `Use one of: ${names}.`);
    kinds[type]!(v, p, c);
  };
}

const span = num(1, 100000, true);
const cell = obj({ content: inner, colSpan: span, rowSpan: span, style: cellStyle }, ['content']);
const row = obj({
  cells: list((v, p, c) => { if (typeof v !== 'string' && v !== null) cell(v, p, c); }), style: cellStyle, allowSplit: bool,
}, ['cells']);
const columnFields = obj({
  key: nonEmpty, header: inline, width: track, minWidth: length, maxWidth: positive, style: cellStyle, format: formatCheck, renderer: nonEmpty,
}, ['key']);
const dataRows: Check = (v, p, c) => {
  if (!Array.isArray(v)) return fail(c, p, `expected an array, got ${show(v)}.`, 'Pass an array of row objects.');
  for (let i = 0; i < v.length; i++)
    if (!isPlainObject(v[i])) fail(c, `${p}[${i}]`, `expected a row object, got ${show(v[i])}.`, 'Each row must be a plain object keyed by column.');
};
const tableFields = obj({
  ...flow, type: str, columns: list(columnFields, 1), data: dataRows, rows: list(row), head: list(row), foot: list(row),
  repeatHead: bool, repeatFoot: bool,
  totals: list(obj({ label: inline, columns: mapOf(oneOf('sum', 'count', 'average', 'min', 'max')) }, ['label', 'columns'])),
  allowRowSplit: bool, zebra: obj({ odd: color, even: color }), overflow: oneOf('shrink', 'wrap', 'continue'),
  repeatColumns: num(0, 1000, true), empty: inner, style: cellStyle, headStyle: cellStyle, footStyle: cellStyle,
}, ['columns']);
const table: Check = (v, p, c) => {
  tableFields(v, p, c);
  const t = v as Record<string, unknown>;
  if (t['data'] !== undefined && t['rows'] !== undefined) fail(c, p, '"data" and "rows" cannot be used together.', 'Use "data" for records or "rows" for explicit cells.');
  const columns = Array.isArray(t['columns']) ? (t['columns'] as unknown[]) : [];
  const keys = new Set<unknown>();
  columns.forEach((col, i) => {
    if (!isPlainObject(col)) return;
    if (keys.has(col['key'])) fail(c, `${p}.columns[${i}].key`, `duplicate column key ${show(col['key'])}.`, 'Give every column its own key.');
    keys.add(col['key']);
    if (isLength(col['minWidth']) && typeof col['minWidth'] === typeof col['maxWidth'] && typeof col['minWidth'] === 'number' && col['minWidth'] > (col['maxWidth'] as number))
      fail(c, `${p}.columns[${i}].minWidth`, 'minWidth is larger than maxWidth.', 'Swap or adjust the two values.');
  });
  if (typeof t['repeatColumns'] === 'number' && t['repeatColumns'] >= Math.max(columns.length, 1) && t['repeatColumns'] > 0)
    fail(c, `${p}.repeatColumns`, 'every column would be repeated.', `Use a number below ${columns.length}.`);
  if (Array.isArray(t['totals']) && t['totals'].length > 0) {
    if (t['data'] === undefined) fail(c, `${p}.totals`, 'totals need "data".', 'Use "data", or put your own totals in "foot".');
    t['totals'].forEach((total, i) => {
      const cols = isPlainObject(total) && isPlainObject(total['columns']) ? Object.keys(total['columns']) : [];
      for (const k of cols) if (!keys.has(k)) fail(c, join(`${p}.totals[${i}].columns`, k), 'there is no column with this key.', `Column keys: ${[...keys].join(', ')}.`);
    });
  }
};

const columnsBlock: Check = (v, p, c) => {
  obj({ ...flow, type: str, widths: list(track), gap: length, columns: list(inner, 1) }, ['columns'])(v, p, c);
  const b = v as Record<string, unknown>;
  if (Array.isArray(b['widths']) && Array.isArray(b['columns']) && b['widths'].length !== b['columns'].length)
    fail(c, `${p}.widths`, `there are ${b['widths'].length} widths for ${b['columns'].length} columns.`, 'Give one width per column.');
};

const headingLevel = oneOf(1, 2, 3, 4, 5, 6);
const BLOCKS: Readonly<Record<string, Check>> = {
  text: obj({ ...flow, type: str, text: inline, style: textStyle, orphans: num(1, 100, true), widows: num(1, 100, true) }, ['text']),
  heading: obj({ ...flow, type: str, level: headingLevel, text: inline, style: textStyle, toc: bool,
    bookmark: is((b) => b === false || (typeof b === 'string' && b.trim() !== ''), 'false or a title', 'Pass false to leave the heading out, or a string to use another title.'),
  }, ['level', 'text']),
  toc: (v, p, c) => {
    if (c.nested) fail(c, p, 'a table of contents is not allowed inside cells, lists, columns, headers or footers.', 'Move it to the top level or into a stack.');
    obj({ ...flow, type: str, maxLevel: headingLevel, indent: length, leader: bool, style: textStyle, levelStyles: list(textStyle) })(v, p, c);
  },
  image: obj({ ...flow, type: str, src: nonEmpty, width: positive, height: positive, fit: oneOf('contain', 'cover', 'fill'), align: oneOf('start', 'center', 'end'), alt: str, onMissing: oneOf('error', 'placeholder') }, ['src']),
  list: obj({
    ...flow, type: str, ordered: bool, start: num(0, 1e9, true),
    marker: (v, p, c) => (Array.isArray(v) ? list(marker, 1) : marker)(v, p, c),
    indent: length, items: deep(list(listItem)), style: textStyle,
  }, ['items']),
  table,
  columns: columnsBlock,
  stack: obj({ ...flow, type: str, content }, ['content']),
  divider: obj({ ...flow, type: str, line: border }),
  spacer: obj({ type: str, height: length }, ['height']),
  pageBreak: (v, p, c) => {
    if (c.nested) fail(c, p, 'page breaks are not allowed inside cells, lists, columns, headers or footers.', 'Move the break to the top level or into a stack.');
    obj({ type: str })(v, p, c);
  },
  plugin: obj({ ...flow, type: str, plugin: nonEmpty, props: () => undefined }, ['plugin', 'props']),
};
const block = pick(BLOCKS, 'block');

const running: Check = (v, p, c) => { if (v !== null && typeof v !== 'function') inner(v, p, c); };
export const RUNNING_KEYS = ['default', 'first', 'last', 'odd', 'even'] as const;
const runningOrSet: Check = (v, p, c) => {
  if (isPlainObject(v) && !('type' in v)) obj(Object.fromEntries(RUNNING_KEYS.map((k) => [k, running])))(v, p, c);
  else running(v, p, c);
};
const pageSize: Check = (v, p, c) => {
  if (isPlainObject(v)) obj({ width: positive, height: (h, hp, hc) => { if (h !== 'auto') positive(h, hp, hc); } }, ['width', 'height'])(v, p, c);
  else is((s) => PAGE_SIZE_NAMES.includes(s as string), 'a page size', `Use ${PAGE_SIZE_NAMES.join(', ')} or { width, height }.`)(v, p, c);
};
const watermark: Check = (v, p, c) => {
  const opacity = num(0, 1);
  if (isPlainObject(v) && 'image' in v) obj({ image: nonEmpty, opacity })(v, p, c);
  else obj({ text: nonEmpty, opacity, angle: num(-360, 360), style: textStyle }, ['text'])(v, p, c);
};
const sectionFields = {
  page: obj({ size: pageSize, orientation: oneOf('portrait', 'landscape'), margin: sidesOf(length) }),
  header: runningOrSet, footer: runningOrSet, watermark,
};
const isoDate = is((v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.test(v) && !Number.isNaN(Date.parse(v)), 'an ISO 8601 date', 'For example "2026-01-31T09:00:00Z".');
const documentCheck = obj({
  schemaVersion: () => undefined, unit: oneOf('pt', 'mm', 'cm', 'in', 'px'),
  metadata: obj({ title: str, author: str, subject: str, keywords: list(str), creator: str, language: nonEmpty, createdAt: isoDate }),
  bookmarks: (v, p, c) => { if (typeof v !== 'boolean') obj({ maxLevel: headingLevel, showPanel: bool })(v, p, c); },
  defaultStyle: textStyle, ...sectionFields, content, sections: list(obj({ ...sectionFields, content }, ['content']), 1),
});

function run(check: Check, value: unknown, path: string, isNested: boolean): PaperloomError[] {
  const c: Ctx = { errors: [], depth: 0, nested: isNested };
  check(value, path, c);
  return c.errors;
}

/** Checks a document without rendering it and returns every problem found (up to 100). */
export function validate(input: unknown): { ok: true; document: PdfDocument } | { ok: false; errors: readonly PaperloomError[] } {
  if (!isPlainObject(input))
    return { ok: false, errors: [new PaperloomError('INVALID_FIELD', '', `expected a document object, got ${show(input)}.`, 'Pass { schemaVersion: 1, content: … }.')] };
  if (input['schemaVersion'] !== 1)
    return { ok: false, errors: [new PaperloomError('UNSUPPORTED_SCHEMA', 'schemaVersion', `unsupported schema version ${show(input['schemaVersion'])}.`, 'This release supports schemaVersion: 1.')] };
  const errors = run(documentCheck, input, '', false);
  const both = input['content'] !== undefined && input['sections'] !== undefined;
  if (both || (input['content'] === undefined && input['sections'] === undefined))
    errors.push(new PaperloomError('INVALID_FIELD', 'content', both ? '"content" and "sections" cannot be used together.' : 'the document has no content.', 'Provide exactly one of "content" or "sections".'));
  return errors.length ? { ok: false, errors } : { ok: true, document: input as unknown as PdfDocument };
}

/** Validates content produced at run time by header functions and cell renderers. */
export function assertContent(value: unknown, path: string): void {
  const error = run(content, value, path, true)[0];
  if (error) throw error;
}
