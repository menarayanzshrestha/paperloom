import type { Format, JsonValue, Row } from './types.js';
import { PaperloomError } from './errors.js';

/** Formatting avoids Intl on purpose: its output depends on the ICU version, which would break identical layout. */
export function formatNumber(value: number, decimals: number | undefined, group: string, decimal: string, grouping: 'thousand' | 'indian'): string {
  const fixed = decimals === undefined ? plain(value) : Math.abs(value) >= 1e21 ? plain(value) : value.toFixed(decimals);
  const negative = fixed.startsWith('-') && /[1-9]/.test(fixed);
  const [int = '0', frac] = fixed.replace('-', '').split('.');
  const grouped = grouping === 'indian'
    ? int.length <= 3 ? int : `${int.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, group)}${group}${int.slice(-3)}`
    : int.replace(/\B(?=(\d{3})+$)/g, group);
  return `${negative ? '-' : ''}${grouped}${frac === undefined ? '' : decimal + frac}`;
}
function plain(value: number): string {
  const s = String(value);
  return s.includes('e') ? BigInt(Math.round(value)).toString() : s;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (n: number): string => String(n).padStart(2, '0');

/** Dates are formatted in UTC so that every machine prints the same text. */
export function formatDate(date: Date, pattern: string): string {
  return pattern.replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|HH|H|mm|ss/g, (token: string, quoted: string | undefined) => {
    if (quoted !== undefined) return quoted;
    const month = date.getUTCMonth();
    switch (token) {
      case 'yyyy': return String(date.getUTCFullYear()).padStart(4, '0');
      case 'yy': return two(date.getUTCFullYear() % 100);
      case 'MMMM': return MONTHS[month]!;
      case 'MMM': return MONTHS[month]!.slice(0, 3);
      case 'MM': return two(month + 1);
      case 'M': return String(month + 1);
      case 'dd': return two(date.getUTCDate());
      case 'd': return String(date.getUTCDate());
      case 'HH': return two(date.getUTCHours());
      case 'H': return String(date.getUTCHours());
      case 'mm': return two(date.getUTCMinutes());
      default: return two(date.getUTCSeconds());
    }
  });
}

export type Formatters = Readonly<Record<string, (value: JsonValue, row: Row) => string>>;

export function formatValue(value: JsonValue | undefined, format: Format | undefined, row: Row, formatters: Formatters | undefined, path: () => string): string {
  if (format?.type === 'custom') {
    const fn = formatters && Object.hasOwn(formatters, format.name) ? formatters[format.name] : undefined;
    if (!fn) throw new PaperloomError('INVALID_FIELD', path(), `no formatter named "${format.name}".`, 'Add it to options.formatters.');
    const out: unknown = fn(value ?? null, row);
    if (typeof out !== 'string') throw new PaperloomError('INVALID_FIELD', path(), `the formatter "${format.name}" did not return a string.`, 'Return a string.');
    return out;
  }
  if (value === null || value === undefined) return '';
  if (!format) {
    if (typeof value === 'object') throw new PaperloomError('INVALID_FIELD', path(), 'the value is an object or array.', 'Use a string, number or boolean, or set "renderer" or a custom "format" on the column.');
    return String(value);
  }
  if (format.type === 'date') {
    const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : undefined;
    // Date strings without a zone are read as UTC, so the result does not depend on the machine.
    const fixed = typeof value === 'string' && /T[\d:.]+$/.test(value) ? new Date(`${value}Z`) : date;
    if (!fixed || Number.isNaN(fixed.getTime())) throw new PaperloomError('INVALID_FIELD', path(), 'the value is not a date.', 'Use an ISO 8601 string or a timestamp in milliseconds.');
    return formatDate(fixed, format.pattern);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new PaperloomError('INVALID_FIELD', path(), `the "${format.type}" format needs a number.`, 'Pass a finite number, or null for an empty cell.');
  if (format.type === 'percent') return `${formatNumber(value * 100, format.decimals ?? 0, ',', '.', 'thousand')}%`;
  if (format.type === 'currency') {
    const s = formatNumber(value, format.decimals ?? 2, ',', '.', format.grouping ?? 'thousand');
    return s.startsWith('-') ? `-${format.symbol}${s.slice(1)}` : format.symbol + s;
  }
  return formatNumber(value, format.decimals, format.group ?? ',', format.decimal ?? '.', format.grouping ?? 'thousand');
}
