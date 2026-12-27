import type { Color, DrawOp, JsonValue, PdfPlugin } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { fields, lengthField, stringField, type PathData } from '../plugin-kit.js';

interface Node { name: string; attrs: Record<string, string>; children: Node[] }
type Matrix = readonly [number, number, number, number, number, number];

const unsupported = (what: string, hint = 'Convert it to paths, or export the drawing as PNG.'): PaperloomError => new PaperloomError('PLUGIN_ERROR', 'svg', `${what} is not supported.`, hint);
const malformed = (what: string): PaperloomError => new PaperloomError('PLUGIN_ERROR', 'svg', `the SVG is malformed: ${what}.`, 'Check the SVG source.');

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string): string => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e: string) =>
  e[0] === '#' ? String.fromCodePoint(Math.min(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10), 0x10ffff) || 0xfffd) : (ENTITIES[e] ?? all));

/** A small XML reader. DTDs and external entities are refused, so there is nothing to expand or fetch. */
function parseXml(source: string): Node {
  if (/<!DOCTYPE[^>]*\[|<!ENTITY/i.test(source)) throw unsupported('a DTD', 'Remove the DOCTYPE with its entity declarations.');
  const root: Node = { name: '', attrs: {}, children: [] };
  const stack: Node[] = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  for (const m of source.matchAll(re)) {
    if (m[1]) {
      if (stack.length < 2 || stack.pop()!.name !== local(m[1])) throw malformed(`unexpected </${m[1]}>`);
    } else if (m[2]) {
      const attrs: Record<string, string> = {};
      for (const a of m[3]!.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!] = decode(a[2] ?? a[3] ?? '');
      const node: Node = { name: local(m[2]), attrs, children: [] };
      stack[stack.length - 1]!.children.push(node);
      if (!m[4]) { if (stack.length > 200) throw malformed('nested too deeply'); stack.push(node); }
    }
  }
  if (stack.length !== 1) throw malformed(`<${stack[stack.length - 1]!.name}> is not closed`);
  const svg = root.children.find((c) => c.name === 'svg');
  if (!svg) throw malformed('there is no <svg> element');
  return svg;
}
const local = (n: string): string => n.replace(/^svg:/, '');

const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
const numbers = (s: string | undefined): number[] => (s?.match(NUMBER) ?? []).map(Number);
const UNITS: Readonly<Record<string, number>> = { '': 1, px: 1, pt: 4 / 3, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
function size(s: string | undefined, fallback: number): number {
  if (s === undefined) return fallback;
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(px|pt|mm|cm|in|)\s*$/i.exec(s);
  if (!m) throw unsupported(`the length "${s}"`, 'Use plain numbers or px, pt, mm, cm or in.');
  return Number(m[1]) * UNITS[m[2]!.toLowerCase()]!;
}

const NAMED: Readonly<Record<string, Color>> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000', olive: '#808000', lime: '#00ff00', teal: '#008080', navy: '#000080', purple: '#800080', orange: '#ffa500',
  pink: '#ffc0cb', brown: '#a52a2a', gold: '#ffd700', lightgray: '#d3d3d3', lightgrey: '#d3d3d3', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', currentcolor: '#000000',
};
function paint(s: string): Color | null {
  const v = s.trim().toLowerCase();
  if (v === 'none' || v === 'transparent') return null;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(v)) return v as Color;
  const m = /^rgb\(([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1]!.split(/[\s,]+/).filter(Boolean).map((x) => Math.max(0, Math.min(255, Math.round(x.endsWith('%') ? (parseFloat(x) * 255) / 100 : Number(x)))));
    if (parts.length === 3 && parts.every((x) => !Number.isNaN(x))) return `#${parts.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  }
  const named = Object.hasOwn(NAMED, v) ? NAMED[v] : undefined;
  if (!named) throw unsupported(`the color "${s}"`, 'Use a hex color, rgb() or a basic color name. Gradients and patterns are not available.');
  return named;
}

function transform(s: string | undefined): Matrix[] {
  if (!s) return [];
  return [...s.matchAll(/(\w+)\s*\(([^)]*)\)/g)].map((m): Matrix => {
    const [a = 0, b, c] = numbers(m[2]);
    switch (m[1]) {
      case 'matrix': { const n = numbers(m[2]); if (n.length !== 6) throw malformed('matrix() needs 6 numbers'); return n as unknown as Matrix; }
      case 'translate': return [1, 0, 0, 1, a, b ?? 0];
      case 'scale': return [a, 0, 0, b ?? a, 0, 0];
      case 'rotate': {
        const r = (a * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r), x = b ?? 0, y = c ?? 0;
        return [cos, sin, -sin, cos, x - x * cos + y * sin, y - x * sin - y * cos];
      }
      case 'skewX': return [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0];
      case 'skewY': return [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0];
      default: throw unsupported(`the transform "${m[1]}"`);
    }
  });
}

/** Parses SVG path data into absolute moves, lines and cubic curves. */
export function parsePath(d: string): PathData {
  const out: PathData = [];
  const tokens = d.match(/[a-df-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0;
  let cmd = '';
  let last = '';
  const isNumber = (): boolean => i < tokens.length && !/^[a-z]$/i.test(tokens[i]!);
  const n = (): number => { if (!isNumber()) throw malformed('path data ends too early'); return Number(tokens[i++]); };
  const flag = (): number => {
    // Arc flags may be written without separators, as in "a1 1 0 0110 10".
    const t = tokens[i];
    if (t === undefined || !/^[01]/.test(t)) throw malformed('an arc flag must be 0 or 1');
    if (t.length > 1) tokens[i] = t.slice(1); else i++;
    return Number(t[0]);
  };
  const line = (nx: number, ny: number): void => { x = nx; y = ny; out.push(['L', x, y]); };
  const curve = (x1: number, y1: number, x2: number, y2: number, nx: number, ny: number): void => { out.push(['C', x1, y1, x2, y2, nx, ny]); cx = x2; cy = y2; x = nx; y = ny; };
  while (i < tokens.length) {
    if (!isNumber()) cmd = tokens[i++]!;
    else if (!cmd || /z/i.test(cmd)) throw malformed('path data has a number without a command');
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    const up = cmd.toUpperCase();
    switch (up) {
      case 'M': x = ox + n(); y = oy + n(); sx = x; sy = y; out.push(['M', x, y]); cmd = rel ? 'l' : 'L'; break;
      case 'L': line(ox + n(), oy + n()); break;
      case 'H': line(ox + n(), y); break;
      case 'V': line(x, oy + n()); break;
      case 'C': curve(ox + n(), oy + n(), ox + n(), oy + n(), ox + n(), oy + n()); break;
      case 'S': { const [a, b] = last === 'C' || last === 'S' ? [2 * x - cx, 2 * y - cy] : [x, y]; curve(a, b, ox + n(), oy + n(), ox + n(), oy + n()); break; }
      case 'Q':
      case 'T': {
        const [qx, qy] = up === 'Q' ? [ox + n(), oy + n()] : last === 'Q' || last === 'T' ? [2 * x - cx, 2 * y - cy] : [x, y];
        const nx = ox + n(), ny = oy + n();
        curve(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny), nx, ny);
        cx = qx; cy = qy;
        break;
      }
      case 'A': { const [rx, ry, rot, large, sweep] = [n(), n(), n(), flag(), flag()]; arc(rx, ry, rot, large === 1, sweep === 1, ox + n(), oy + n()); break; }
      case 'Z': out.push(['Z']); x = sx; y = sy; break;
      default: throw malformed(`unknown path command "${cmd}"`);
    }
    last = up;
  }
  function arc(rx: number, ry: number, rotation: number, large: boolean, sweep: boolean, nx: number, ny: number): void {
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry) return line(nx, ny);
    if (nx === x && ny === y) return;
    const phi = (rotation * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
    const dx = (x - nx) / 2, dy = (y - ny) / 2;
    const px = cos * dx + sin * dy, py = -sin * dx + cos * dy;
    const grow = Math.sqrt(Math.max(1, (px * px) / (rx * rx) + (py * py) / (ry * ry)));
    rx *= grow; ry *= grow;
    const q = Math.max(0, (rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px) / (rx * rx * py * py + ry * ry * px * px));
    const k = Math.sqrt(q) * (large === sweep ? -1 : 1);
    const ax = (k * rx * py) / ry, ay = (-k * ry * px) / rx;
    const mx = cos * ax - sin * ay + (x + nx) / 2, my = sin * ax + cos * ay + (y + ny) / 2;
    const start = Math.atan2((py - ay) / ry, (px - ax) / rx);
    let delta = Math.atan2((-py - ay) / ry, (-px - ax) / rx) - start;
    if (sweep && delta < 0) delta += 2 * Math.PI;
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    const steps = Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9);
    const step = delta / steps;
    const t = (4 / 3) * Math.tan(step / 4);
    const at = (u: number, v: number): [number, number] => [mx + rx * cos * u - ry * sin * v, my + rx * sin * u + ry * cos * v];
    for (let s = 0; s < steps; s++) {
      const a = start + s * step, b = a + step;
      const [x1, y1] = at(Math.cos(a) - t * Math.sin(a), Math.sin(a) + t * Math.cos(a));
      const [x2, y2] = at(Math.cos(b) + t * Math.sin(b), Math.sin(b) - t * Math.cos(b));
      const [ex, ey] = s === steps - 1 ? [nx, ny] : at(Math.cos(b), Math.sin(b));
      curve(x1, y1, x2, y2, ex, ey);
    }
  }
  if (out.length && out[0]![0] !== 'M') throw malformed('path data must start with M');
  return out;
}

const K = 0.5522847498;
function ellipse(cx: number, cy: number, rx: number, ry: number): PathData {
  return [
    ['M', cx + rx, cy], ['C', cx + rx, cy + ry * K, cx + rx * K, cy + ry, cx, cy + ry], ['C', cx - rx * K, cy + ry, cx - rx, cy + ry * K, cx - rx, cy],
    ['C', cx - rx, cy - ry * K, cx - rx * K, cy - ry, cx, cy - ry], ['C', cx + rx * K, cy - ry, cx + rx, cy - ry * K, cx + rx, cy], ['Z'],
  ];
}

interface Paint { fill: Color | null; stroke: Color | null; width: number; rule: 'nonzero' | 'evenodd'; dash: 'solid' | 'dashed'; fillOpacity: number; strokeOpacity: number }
const IGNORED = new Set(['title', 'desc', 'metadata', 'defs']);

function shape(node: Node): PathData | undefined {
  const a = node.attrs;
  const v = (k: string): number => size(a[k], 0);
  switch (node.name) {
    case 'path': return parsePath(a['d'] ?? '');
    case 'rect': {
      const x = v('x'), y = v('y'), w = v('width'), h = v('height');
      const rx = Math.min(size(a['rx'] ?? a['ry'], 0), w / 2), ry = Math.min(size(a['ry'] ?? a['rx'], 0), h / 2);
      if (!rx || !ry) return [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];
      return parsePath(`M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`);
    }
    case 'circle': return ellipse(v('cx'), v('cy'), v('r'), v('r'));
    case 'ellipse': return ellipse(v('cx'), v('cy'), v('rx'), v('ry'));
    case 'line': return [['M', v('x1'), v('y1')], ['L', v('x2'), v('y2')]];
    case 'polyline':
    case 'polygon': {
      const p = numbers(a['points']);
      const d: PathData = [];
      for (let i = 0; i + 1 < p.length; i += 2) d.push([i ? 'L' : 'M', p[i]!, p[i + 1]!]);
      if (node.name === 'polygon' && d.length) d.push(['Z']);
      return d;
    }
    default: return undefined;
  }
}

function render(node: Node, inherited: Paint): DrawOp[] {
  if (IGNORED.has(node.name)) return [];
  const a: Record<string, string> = { ...node.attrs };
  for (const rule of (a['style'] ?? '').split(';')) { const i = rule.indexOf(':'); if (i > 0) a[rule.slice(0, i).trim()] = rule.slice(i + 1).trim(); }
  if (a['display'] === 'none' || a['visibility'] === 'hidden') return [];
  for (const k of ['filter', 'mask', 'clip-path']) if (a[k] && a[k] !== 'none') throw unsupported(`the "${k}" attribute`);
  const unit = (k: string, old: number): number => (a[k] === undefined ? old : Math.max(0, Math.min(1, a[k]!.endsWith('%') ? parseFloat(a[k]!) / 100 : Number(a[k]) || 0)));
  const p: Paint = {
    fill: a['fill'] === undefined || a['fill'] === 'inherit' ? inherited.fill : paint(a['fill']),
    stroke: a['stroke'] === undefined || a['stroke'] === 'inherit' ? inherited.stroke : paint(a['stroke']),
    width: size(a['stroke-width'], inherited.width),
    rule: a['fill-rule'] === undefined ? inherited.rule : a['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero',
    dash: a['stroke-dasharray'] === undefined ? inherited.dash : a['stroke-dasharray'] === 'none' ? 'solid' : 'dashed',
    fillOpacity: unit('fill-opacity', inherited.fillOpacity), strokeOpacity: unit('stroke-opacity', inherited.strokeOpacity),
  };
  let ops: DrawOp[];
  if (node.name === 'g' || node.name === 'svg' || node.name === 'a') ops = node.children.flatMap((c) => render(c, p));
  else {
    const d = shape(node);
    if (!d) throw unsupported(`<${node.name}>`);
    if (!d.length) return [];
    ops = [];
    const push = (op: DrawOp, opacity: number): void => { if (opacity > 0) ops.push(opacity < 1 ? { op: 'group', opacity, children: [op] } : op); };
    if (p.fill && node.name !== 'line') push({ op: 'path', d, fill: p.fill, rule: p.rule }, p.fillOpacity);
    if (p.stroke && p.width > 0) push({ op: 'path', d, stroke: { width: p.width, color: p.stroke, style: p.dash } }, p.strokeOpacity);
  }
  const opacity = unit('opacity', 1);
  if (opacity < 1) ops = [{ op: 'group', opacity, children: ops }];
  for (const m of transform(a['transform']).reverse()) ops = [{ op: 'group', matrix: m, children: ops }];
  return ops;
}

/**
 * Vector drawings. Props: `svg` (the source, required), `width` and `height` (default: the size in the SVG).
 * Supports paths, basic shapes, groups, transforms, fills, strokes and opacity. Anything else is reported as an error.
 */
export function svg(): PdfPlugin {
  const cache = new Map<string, { node: Node; view: [number, number, number, number]; width: number; height: number }>();
  const load = (source: string): { node: Node; view: [number, number, number, number]; width: number; height: number } => {
    let hit = cache.get(source);
    if (!hit) {
      const node = parseXml(source);
      const vb = numbers(node.attrs['viewBox']);
      const dim = (k: 'width' | 'height', fallback: number): number => (node.attrs[k] === undefined || node.attrs[k]!.includes('%') ? fallback : size(node.attrs[k], fallback));
      const width = dim('width', vb[2] ?? 300);
      const height = dim('height', vb[3] ?? 150);
      const view: [number, number, number, number] = vb.length === 4 && vb[2]! > 0 && vb[3]! > 0 ? [vb[0]!, vb[1]!, vb[2]!, vb[3]!] : [0, 0, width, height];
      if (!(width > 0 && height > 0)) throw malformed('the drawing has no size');
      hit = { node, view, width, height };
      if (cache.size > 100) cache.clear();
      cache.set(source, hit);
    }
    return hit;
  };
  const parse = (props: JsonValue, path = 'props'): { source: string; width: number; height: number } => {
    const p = fields(props, path, ['svg', 'width', 'height']);
    const source = stringField(p['svg'], `${path}.svg`);
    const s = load(source);
    const w = p['width'] === undefined ? undefined : lengthField(p['width'], `${path}.width`, 0);
    const h = p['height'] === undefined ? undefined : lengthField(p['height'], `${path}.height`, 0);
    const width = w ?? (h === undefined ? s.width * 0.75 : (h * s.width) / s.height);
    return { source, width, height: h ?? (width * s.height) / s.width };
  };
  return {
    name: 'svg',
    validate: (props, path) => void parse(props, path),
    measure: (props) => { const { width, height } = parse(props); return { width, height }; },
    draw(props) {
      const p = parse(props);
      const { node, view } = load(p.source);
      const scale = Math.min(p.width / view[2], p.height / view[3]);
      const dx = (p.width - view[2] * scale) / 2 - view[0] * scale;
      const dy = (p.height - view[3] * scale) / 2 - view[1] * scale;
      const { transform: _, ...attrs } = node.attrs;
      const children = render({ ...node, attrs }, { fill: '#000000', stroke: null, width: 1, rule: 'nonzero', dash: 'solid', fillOpacity: 1, strokeOpacity: 1 });
      return [{ op: 'group', clip: [0, 0, p.width, p.height], children: [{ op: 'group', matrix: [scale, 0, 0, scale, dx, dy], children }] }];
    },
  };
}
