import type { Track, Unit } from '../core/types.js';
import { EPS, toPt } from '../core/units.js';

export interface TrackSpec {
  track: Track;
  /** Content-sized, but takes a share of any space left over. Used when a table column has no width. */
  grow: boolean;
  measure(): { min: number; max: number };
  minWidth?: number | undefined;
  maxWidth?: number | undefined;
}
export interface Tracks { widths: number[]; /** Columns that must keep their size, because the user fixed it. */ fixed: boolean[] }

const sum = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);

/** Assigns column widths. The total can exceed `available`; the caller decides what to do then. */
export function resolveTracks(specs: readonly TrackSpec[], available: number, unit: Unit): Tracks {
  const n = specs.length;
  const widths = new Array<number>(n).fill(0);
  const mins = new Array<number>(n).fill(0);
  const prefs = new Array<number>(n).fill(0);
  const caps = specs.map((s) => s.maxWidth ?? Infinity);
  const share = new Array<number>(n).fill(0);
  const fixed = new Array<boolean>(n).fill(false);
  specs.forEach((s, i) => {
    const t = s.track;
    if (typeof t === 'number' || (t !== 'auto' && !t.endsWith('%') && !t.endsWith('fr'))) { fixed[i] = true; widths[i] = clamp(toPt(t as never, unit), s); return; }
    if (t !== 'auto' && t.endsWith('%')) { fixed[i] = true; widths[i] = clamp((parseFloat(t) / 100) * available, s); return; }
    const e = s.measure();
    mins[i] = clamp(e.min, s);
    if (t === 'auto') prefs[i] = Math.max(clamp(e.max, s), mins[i]!);
    else { share[i] = parseFloat(t); prefs[i] = mins[i]!; }
  });
  const flexible = specs.map((_, i) => i).filter((i) => !fixed[i]);
  const room = available - sum(widths);
  const minTotal = sum(mins);
  if (!flexible.length) return { widths, fixed };
  if (minTotal >= room - EPS) {
    for (const i of flexible) widths[i] = mins[i]!;
    return { widths, fixed };
  }
  const prefTotal = sum(prefs);
  if (prefTotal > room) {
    // Between the minimum and the preferred size: hand out the space in proportion to what each column still wants.
    const ratio = (room - minTotal) / (prefTotal - minTotal);
    for (const i of flexible) widths[i] = mins[i]! + (prefs[i]! - mins[i]!) * ratio;
    return { widths, fixed };
  }
  for (const i of flexible) widths[i] = prefs[i]!;
  const fr = flexible.filter((i) => share[i]! > 0);
  if (fr.length) distribute(widths, fr, share, room - sum(flexible.filter((i) => !share[i]).map((i) => widths[i]!)), mins, caps);
  else {
    const grow = flexible.filter((i) => specs[i]!.grow);
    const base = widths.map((w) => Math.max(w, 1));
    if (grow.length) distribute(widths, grow, base, room - sum(flexible.filter((i) => !specs[i]!.grow).map((i) => widths[i]!)), prefs, caps);
  }
  return { widths, fixed };
}

const clamp = (w: number, s: TrackSpec): number => Math.max(s.minWidth ?? 0, Math.min(w, s.maxWidth ?? Infinity));

/** Splits `space` by weight. Columns that hit their floor or cap are frozen and the rest is shared again. */
function distribute(widths: number[], ids: readonly number[], weight: readonly number[], space: number, floors: readonly number[], caps: readonly number[]): void {
  let open = [...ids];
  let left = space;
  while (open.length) {
    const total = sum(open.map((i) => weight[i]!));
    const want = (i: number): number => (left * weight[i]!) / total;
    // Freeze floors first: they take space away from the others.
    let hit = open.filter((i) => want(i) < floors[i]! - EPS);
    const atFloor = hit.length > 0;
    if (!atFloor) hit = open.filter((i) => want(i) > caps[i]! + EPS);
    if (!hit.length) { for (const i of open) widths[i] = want(i); return; }
    for (const i of hit) { widths[i] = atFloor ? floors[i]! : caps[i]!; left -= widths[i]!; }
    open = open.filter((i) => !hit.includes(i));
  }
}
