import type { JsonValue, PdfPlugin } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { box, caption, colorField, fields, lengthField, stringField, type PathData } from '../plugin-kit.js';

const C128 = '212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131211412211214211232'.match(/.{6}/g)!;
const C128_STOP = '2331112';
const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const C39_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*';
const C39 = [0x034, 0x121, 0x061, 0x160, 0x031, 0x130, 0x070, 0x025, 0x124, 0x064, 0x109, 0x049, 0x148, 0x019, 0x118, 0x058, 0x00d, 0x10c, 0x04c, 0x01c, 0x103, 0x043, 0x142, 0x013, 0x112, 0x052, 0x007, 0x106, 0x046, 0x016, 0x181, 0x0c1, 0x1c0, 0x091, 0x190, 0x0d0, 0x085, 0x184, 0x0c4, 0x0a8, 0x0a2, 0x08a, 0x02a, 0x094];

/** Alternating bar and space widths in modules, starting with a bar. */
const widthsToBits = (w: string): string => [...w].map((n, i) => (i % 2 ? '0' : '1').repeat(Number(n))).join('');

function code128(value: string): string {
  if (!/^[\x20-\x7e]+$/.test(value)) throw new PaperloomError('INVALID_FIELD', 'value', 'Code 128 supports printable ASCII characters only.', 'Remove other characters or use a QR code.');
  const codes: number[] = [];
  let set: 'B' | 'C' | undefined;
  for (let i = 0; i < value.length;) {
    const digits = /^\d*/.exec(value.slice(i))![0].length;
    // Set C packs two digits per symbol. Switching pays off for long runs, or shorter ones at either end.
    const useC = set === 'C' ? digits >= 2 : digits >= 6 || (digits >= 4 && (i === 0 || i + digits === value.length)) || (digits === 2 && value.length === 2);
    if (useC && set !== 'C' && digits % 2 === 1 && set !== undefined) { codes.push(value.charCodeAt(i++) - 32); }
    const want = useC ? 'C' : 'B';
    if (set !== want) { codes.push(set === undefined ? (want === 'C' ? 105 : 104) : want === 'C' ? 99 : 100); set = want; }
    if (set === 'C') { codes.push(Number(value.slice(i, i + 2))); i += 2; } else codes.push(value.charCodeAt(i++) - 32);
  }
  const check = codes.reduce((sum, c, i) => sum + c * Math.max(i, 1), 0) % 103;
  return [...codes, check].map((c) => widthsToBits(C128[c]!)).join('') + widthsToBits(C128_STOP);
}

export function eanCheckDigit(digits: string): number {
  const sum = [...digits].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10;
}
function ean13(value: string): { bits: string; text: string } {
  if (!/^\d{12,13}$/.test(value)) throw new PaperloomError('INVALID_FIELD', 'value', 'EAN-13 needs 12 or 13 digits.', 'Pass 12 digits to have the check digit added.');
  const text = value.slice(0, 12) + eanCheckDigit(value.slice(0, 12));
  if (value.length === 13 && value !== text) throw new PaperloomError('INVALID_FIELD', 'value', `the check digit of ${value} is wrong.`, `It should be ${text[12]}.`);
  const parity = EAN_PARITY[Number(text[0])]!;
  const invert = (s: string): string => [...s].map((b) => (b === '1' ? '0' : '1')).join('');
  const left = [...text.slice(1, 7)].map((d, i) => { const l = EAN_L[Number(d)]!; return parity[i] === 'L' ? l : [...invert(l)].reverse().join(''); }).join('');
  const right = [...text.slice(7)].map((d) => invert(EAN_L[Number(d)]!)).join('');
  return { bits: `101${left}01010${right}101`, text };
}
function code39(value: string): string {
  if (!/^[0-9A-Z\-. $/+%]+$/.test(value)) throw new PaperloomError('INVALID_FIELD', 'value', 'Code 39 supports digits, capital letters and - . $ / + % and space.', 'Convert the text to capitals or use Code 128.');
  return [...`*${value}*`].map((ch) => {
    const p = C39[C39_CHARS.indexOf(ch)]!;
    return Array.from({ length: 9 }, (_, i) => (i % 2 ? '0' : '1').repeat((p >> (8 - i)) & 1 ? 3 : 1)).join('');
  }).join('0');
}

/**
 * Barcodes. Props: `value` (required), `format` ("code128", "ean13" or "code39"; default "code128"), `width` (default 150 pt),
 * `height` of the bars (default 40 pt), `showText` (default true) and `color`. The quiet zone is included in the width.
 */
export function barcode(): PdfPlugin {
  const parse = (props: JsonValue, path = 'props'): { bits: string; text: string; width: number; height: number; label: boolean; color: `#${string}` } => {
    const p = fields(props, path, ['value', 'format', 'width', 'height', 'showText', 'color']);
    const value = stringField(p['value'], `${path}.value`);
    const format = p['format'] ?? 'code128';
    if (format !== 'code128' && format !== 'ean13' && format !== 'code39') throw new PaperloomError('INVALID_FIELD', `${path}.format`, 'unknown barcode format.', 'Use "code128", "ean13" or "code39".');
    if (p['showText'] !== undefined && typeof p['showText'] !== 'boolean') throw new PaperloomError('INVALID_FIELD', `${path}.showText`, 'expected true or false.', 'Pass a boolean.');
    let encoded: { bits: string; text: string };
    try { encoded = format === 'ean13' ? ean13(value) : { bits: format === 'code39' ? code39(value) : code128(value), text: value }; } catch (e) {
      if (e instanceof PaperloomError) throw new PaperloomError(e.code, `${path}.value`, e.message.replace(/^value: /, '').replace(e.hint, '').trim(), e.hint);
      throw e;
    }
    return { ...encoded, width: lengthField(p['width'], `${path}.width`, 150), height: lengthField(p['height'], `${path}.height`, 40), label: p['showText'] !== false, color: colorField(p['color'], `${path}.color`, '#000000') };
  };
  return {
    name: 'barcode',
    validate: (props, path) => void parse(props, path),
    measure: (props) => { const p = parse(props); return { width: p.width, height: p.height + (p.label ? 11 : 0) }; },
    draw(props) {
      const p = parse(props);
      const unit = p.width / (p.bits.length + 20);
      const d: PathData = [];
      for (const m of p.bits.matchAll(/1+/g)) d.push(...box((m.index + 10) * unit, 0, m[0].length * unit, p.height));
      const bars = { op: 'path', d, fill: p.color } as const;
      return p.label ? [bars, caption(p.text, p.width / 2, p.height + 9, 8, p.color)] : [bars];
    },
  };
}
