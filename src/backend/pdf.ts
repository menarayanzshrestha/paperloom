import { zlibSync } from 'fflate';
import type { Color, DrawOp, GlyphRun, PdfBackend } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { parseFont, StandardFace } from '../text/fonts.js';
import { concat, encodeImage } from './image.js';

const latin = (s: string): Uint8Array => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
/** Three decimals, about a third of a micrometre. */
export function num(v: number): string {
  if (!Number.isFinite(v)) throw new PaperloomError('LAYOUT_ERROR', '', 'a drawing position is not a finite number.', 'Check the sizes returned by plugins.');
  const r = Math.round(v * 1000) / 1000;
  return r === 0 ? '0' : Math.abs(r) < 1e15 ? String(r) : r.toFixed(0);
}
const utf16 = (s: string): string => { let h = ''; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, '0'); return h; };
const textString = (s: string): string => (/^[\x20-\x7e]*$/.test(s) ? `(${s.replace(/[\\()]/g, '\\$&')})` : `<feff${utf16(s)}>`);
const name = (s: string): string => `/${s.replace(/[^A-Za-z0-9+\-_.]/g, (c) => [...new TextEncoder().encode(c)].map((b) => `#${b.toString(16).padStart(2, '0')}`).join(''))}`;
function rgb(c: Color): string {
  const h = c.length === 4 ? [...c.slice(1)].map((x) => x + x).join('') : c.slice(1);
  return [0, 2, 4].map((i) => num(parseInt(h.slice(i, i + 2), 16) / 255)).join(' ');
}

interface FontUse {
  readonly id: string;
  readonly ref: number;
  readonly standard: StandardFace | undefined;
  readonly font: ReturnType<typeof parseFont> | undefined;
  readonly subset: (ReturnType<ReturnType<typeof parseFont>['createSubset']> & { cff?: unknown }) | undefined;
  /** Character codes in use. For TrueType fonts, each pair of glyph and text has its own code. */
  readonly codes: { gid: number; text: string; width: number }[];
  readonly index: Map<string, number>;
}

/** Stands for "no text". Readers skip this invisible character, but they print garbage for an unmapped code. */
const NO_TEXT = '\u2060';

/** Shares the text of a run out over its glyphs, so that reading the glyphs in order gives the text back. */
function glyphTexts(run: GlyphRun): string[] {
  const { glyphs, text, rtl } = run;
  const out = new Array<string>(glyphs.length).fill(NO_TEXT);
  const order = glyphs.map((_, i) => (rtl ? glyphs.length - 1 - i : i));
  const starts = [...new Set(glyphs.map((g) => g.cluster))].sort((a, b) => a - b);
  const members = new Map<number, number[]>(starts.map((s) => [s, []]));
  for (const i of order) members.get(glyphs[i]!.cluster)!.push(i);
  starts.forEach((start, k) => {
    const chars = [...text.slice(start, starts[k + 1] ?? text.length)];
    const ids = members.get(start)!;
    const first = Math.max(1, chars.length - ids.length + 1);
    ids.forEach((id, n) => {
      const part = n === 0 ? chars.slice(0, first).join('') : (chars[first + n - 1] ?? '');
      if (part) out[id] = part;
    });
  });
  return out;
}

type BeginInfo = Parameters<PdfBackend['begin']>[0];

/** The built-in PDF 1.7 writer. Output is deterministic: the same operations always give the same bytes. */
export class PdfWriter implements PdfBackend {
  readonly #chunks: Uint8Array[] = [];
  readonly #offsets: number[] = [0];
  #size = 0;
  #hash = 0x811c9dc5;
  #info!: BeginInfo;
  readonly #pages: { ref: number; width: number; height: number; content: number; annots: number[] }[] = [];
  readonly #fonts = new Map<string, FontUse>();
  readonly #images = new Map<string, { id: string; ref: number }>();
  readonly #states = new Map<string, string>();
  readonly #anchors = new Map<string, string>();
  readonly #bookmarks: { title: string; level: number; dest: string }[] = [];
  #pagesRef = 0;
  #resourcesRef = 0;

  begin(info: BeginInfo): void {
    this.#info = info;
    this.#write(latin('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'));
    this.#pagesRef = this.#reserve();
    this.#resourcesRef = this.#reserve();
  }

  addPage(page: { width: number; height: number; ops: readonly DrawOp[] }): void {
    const ref = this.#reserve();
    const annots: number[] = [];
    const out: string[] = [`1 0 0 -1 0 ${num(page.height)} cm`];
    this.#ops(page.ops, out, { ref, height: page.height, annots, matrix: [1, 0, 0, 1, 0, 0] });
    const content = this.#stream('', latin(out.join('\n')));
    this.#pages.push({ ref, width: page.width, height: page.height, content, annots });
  }

  end(): Uint8Array<ArrayBuffer> {
    for (const p of this.#pages) {
      const annots = p.annots.length ? ` /Annots [${p.annots.map((r) => `${r} 0 R`).join(' ')}]` : '';
      this.#object(p.ref, `<< /Type /Page /Parent ${this.#pagesRef} 0 R /MediaBox [0 0 ${num(p.width)} ${num(p.height)}] /Resources ${this.#resourcesRef} 0 R /Contents ${p.content} 0 R${annots} >>`);
    }
    this.#object(this.#pagesRef, `<< /Type /Pages /Count ${this.#pages.length} /Kids [${this.#pages.map((p) => `${p.ref} 0 R`).join(' ')}] >>`);
    for (const f of this.#fonts.values()) this.#font(f);
    const dict = (entries: Iterable<string>): string => `<< ${[...entries].join(' ')} >>`;
    this.#object(this.#resourcesRef, `<< /Font ${dict([...this.#fonts.values()].map((f) => `/${f.id} ${f.ref} 0 R`))} /XObject ${dict([...this.#images.values()].map((i) => `/${i.id} ${i.ref} 0 R`))} /ExtGState ${dict([...this.#states].map(([v, id]) => `/${id} << /ca ${v} /CA ${v} >>`))} >>`);

    const m = this.#info.metadata ?? {};
    const fields: string[] = ['/Producer (paperloom)'];
    for (const [key, value] of [['Title', m.title], ['Author', m.author], ['Subject', m.subject], ['Keywords', m.keywords?.join(', ')], ['Creator', m.creator]] as const)
      if (value) fields.push(`/${key} ${textString(value)}`);
    if (m.createdAt) {
      const stamp = `(D:${new Date(m.createdAt).toISOString().replace(/\.\d+Z$/, '').replace(/[-:T]/g, '')}Z)`;
      fields.push(`/CreationDate ${stamp} /ModDate ${stamp}`);
    }
    const info = this.#add(`<< ${fields.join(' ')} >>`);
    const names = [...this.#anchors.keys()].sort((a, b) => (utf16(a) < utf16(b) ? -1 : 1));
    const dests = names.length ? ` /Names << /Dests << /Names [${names.map((n) => `<${utf16(n)}> ${this.#anchors.get(n)!}`).join(' ')}] >> >>` : '';
    const outlines = this.#outlines();
    const lang = m.language ? ` /Lang ${textString(m.language)}` : '';
    const root = this.#add(`<< /Type /Catalog /Pages ${this.#pagesRef} 0 R${m.title ? ' /ViewerPreferences << /DisplayDocTitle true >>' : ''}${lang}${dests}${outlines ? ` /Outlines ${outlines} 0 R${this.#info.showBookmarks ? ' /PageMode /UseOutlines' : ''}` : ''} >>`);

    const start = this.#size;
    const id = [0, 1, 2, 3].map((i) => (Math.imul(this.#hash ^ i, 0x01000193) >>> 0).toString(16).padStart(8, '0')).join('');
    const rows = this.#offsets.map((o, i) => (i === 0 ? '0000000000 65535 f \n' : `${String(o).padStart(10, '0')} 00000 n \n`)).join('');
    this.#write(latin(`xref\n0 ${this.#offsets.length}\n${rows}trailer\n<< /Size ${this.#offsets.length} /Root ${root} 0 R /Info ${info} 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${start}\n%%EOF\n`));
    return concat(this.#chunks);
  }

  /** Writes the bookmarks as a tree. Every heading goes under the nearest earlier one with a higher rank. */
  #outlines(): number | undefined {
    if (!this.#bookmarks.length) return undefined;
    interface Item { ref: number; parent: Item | undefined; children: Item[]; level: number }
    const root: Item = { ref: this.#reserve(), parent: undefined, children: [], level: 0 };
    let last = root;
    const items = this.#bookmarks.map(({ level }) => {
      let parent = last;
      while (parent.level >= level) parent = parent.parent!;
      last = { ref: this.#reserve(), parent, children: [], level };
      parent.children.push(last);
      return last;
    });
    const ends = (i: Item): string => `/First ${i.children[0]!.ref} 0 R /Last ${i.children[i.children.length - 1]!.ref} 0 R`;
    this.#object(root.ref, `<< /Type /Outlines ${ends(root)} /Count ${root.children.length} >>`);
    const place = new Map<Item, number>();
    for (const i of [root, ...items]) i.children.forEach((c, n) => place.set(c, n));
    items.forEach((item, n) => {
      const { title, dest } = this.#bookmarks[n]!;
      const siblings = item.parent!.children;
      const at = place.get(item)!;
      const prev = at > 0 ? ` /Prev ${siblings[at - 1]!.ref} 0 R` : '';
      const next = at < siblings.length - 1 ? ` /Next ${siblings[at + 1]!.ref} 0 R` : '';
      // A negative count means that the children are there, but folded away at first.
      const inner = item.children.length ? ` ${ends(item)} /Count ${-item.children.length}` : '';
      this.#object(item.ref, `<< /Title ${textString(title)} /Parent ${item.parent!.ref} 0 R${prev}${next}${inner} /Dest ${dest} >>`);
    });
    return root.ref;
  }

  // ---------- objects ----------

  #write(b: Uint8Array): void {
    for (let i = 0; i < b.length; i++) this.#hash = Math.imul(this.#hash ^ b[i]!, 0x01000193);
    this.#chunks.push(b);
    this.#size += b.length;
  }
  #reserve(): number { return this.#offsets.push(0) - 1; }
  #object(ref: number, body: string): void { this.#offsets[ref] = this.#size; this.#write(latin(`${ref} 0 obj\n${body}\nendobj\n`)); }
  #add(body: string): number { const ref = this.#reserve(); this.#object(ref, body); return ref; }
  #stream(dict: string, data: Uint8Array, raw = false): number {
    const ref = this.#reserve();
    const body = raw ? data : zlibSync(data);
    this.#offsets[ref] = this.#size;
    this.#write(latin(`${ref} 0 obj\n<< /Length ${body.length}${raw ? '' : ' /Filter /FlateDecode'}${dict ? ` ${dict}` : ''} >>\nstream\n`));
    this.#write(body);
    this.#write(latin('\nendstream\nendobj\n'));
    return ref;
  }

  // ---------- drawing ----------

  #ops(ops: readonly DrawOp[], out: string[], page: PageState): void {
    for (const op of ops) {
      switch (op.op) {
        case 'glyphs': this.#glyphs(op.run, op.x, op.y, out); break;
        case 'path': {
          const fill = op.fill !== undefined;
          const stroke = op.stroke !== undefined;
          if (!fill && !stroke) break;
          const cmds: string[] = [];
          if (fill) cmds.push(`${rgb(op.fill!)} rg`);
          if (stroke) {
            const w = Number(op.stroke!.width);
            if (!Number.isFinite(w)) throw new PaperloomError('PLUGIN_ERROR', '', 'a stroke width in a drawing operation is not a number.', 'Give stroke widths as plain numbers, in points.');
            const dash = op.stroke!.style === 'dashed' ? `[${num(w * 3)}] 0 d` : op.stroke!.style === 'dotted' ? `[0 ${num(w * 2)}] 0 d 1 J` : '[] 0 d 0 J';
            cmds.push(`${rgb(op.stroke!.color ?? '#000000')} RG ${num(w)} w ${dash}`);
          }
          for (const [c, ...xy] of op.d) cmds.push(c === 'Z' ? 'h' : `${xy.map(num).join(' ')} ${c === 'M' ? 'm' : c === 'L' ? 'l' : 'c'}`);
          const eo = op.rule === 'evenodd' ? '*' : '';
          cmds.push(fill && stroke ? `B${eo}` : fill ? `f${eo}` : 'S');
          out.push(cmds.join(' '));
          break;
        }
        case 'image':
          out.push(`q ${num(op.width)} 0 0 ${num(-op.height)} ${num(op.x)} ${num(op.y + op.height)} cm /${this.#image(op.image)} Do Q`);
          break;
        case 'group': {
          out.push('q');
          const matrix = op.matrix ? multiply(op.matrix, page.matrix) : page.matrix;
          if (op.matrix) out.push(`${op.matrix.map((v, i) => (i < 4 ? String(+v.toFixed(6)) : num(v))).join(' ')} cm`);
          if (op.clip) out.push(`${op.clip.map(num).join(' ')} re W n`);
          if (op.opacity !== undefined && op.opacity < 1) out.push(`/${this.#state(op.opacity)} gs`);
          this.#ops(op.children, out, { ...page, matrix });
          out.push('Q');
          break;
        }
        case 'link': {
          const [a, b] = [point(page.matrix, op.x, op.y), point(page.matrix, op.x + op.width, op.y + op.height)];
          const h = page.height;
          const box = [Math.min(a[0], b[0]), h - Math.max(a[1], b[1]), Math.max(a[0], b[0]), h - Math.min(a[1], b[1])].map(num).join(' ');
          const action = op.url.startsWith('#') ? `/S /GoTo /D <${utf16(op.url.slice(1))}>` : `/S /URI /URI ${textString(encodeUrl(op.url))}`;
          page.annots.push(this.#add(`<< /Type /Annot /Subtype /Link /Rect [${box}] /Border [0 0 0] /F 4 /A << ${action} >> >>`));
          break;
        }
        case 'bookmark': {
          const [, y] = point(page.matrix, op.x, op.y);
          this.#bookmarks.push({ title: op.title, level: op.level, dest: `[${page.ref} 0 R /XYZ null ${num(page.height - y)} null]` });
          break;
        }
        case 'anchor': {
          const [x, y] = point(page.matrix, op.x, op.y);
          if (!this.#anchors.has(op.id)) this.#anchors.set(op.id, `[${page.ref} 0 R /XYZ ${num(x)} ${num(page.height - y)} null]`);
          break;
        }
      }
    }
  }

  #state(opacity: number): string {
    const key = num(opacity);
    let id = this.#states.get(key);
    if (!id) { id = `G${this.#states.size + 1}`; this.#states.set(key, id); }
    return id;
  }

  #image(key: string): string {
    let image = this.#images.get(key);
    if (!image) {
      const bytes = this.#info.images.get(key);
      if (!bytes) throw new PaperloomError('IMAGE_ERROR', key, 'the image was not loaded.', 'Add it to options.images.');
      const e = encodeImage(bytes, key.slice(0, 60));
      const head = `/Type /XObject /Subtype /Image /Width ${e.width} /Height ${e.height}`;
      const mask = e.alpha ? ` /SMask ${this.#stream(`${head} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, e.alpha, true)} 0 R` : '';
      image = { id: `I${this.#images.size + 1}`, ref: this.#stream(`${head} ${e.dict}${mask}`, e.data, true) };
      this.#images.set(key, image);
    }
    return image.id;
  }

  // ---------- text ----------

  #use(key: string): FontUse {
    let use = this.#fonts.get(key);
    if (!use) {
      const bytes = this.#info.fonts.get(key);
      const base = { id: `F${this.#fonts.size + 1}`, ref: this.#reserve(), codes: [], index: new Map<string, number>() };
      if (bytes) {
        const font = parseFont(bytes, key);
        use = { ...base, font, subset: font.createSubset(), standard: undefined };
        use.codes.push({ gid: 0, text: '', width: font.getGlyph(0).advanceWidth / font.unitsPerEm });
      } else if (key.startsWith('std:')) use = { ...base, standard: new StandardFace(key.slice(4)), font: undefined, subset: undefined };
      else throw new PaperloomError('FONT_ERROR', key, 'the font was not loaded.', 'Add it to options.fonts.');
      this.#fonts.set(key, use);
    }
    return use;
  }

  #glyphs(run: GlyphRun, x: number, y: number, out: string[]): void {
    if (!run.glyphs.length) return;
    const use = this.#use(run.font);
    const { size } = run;
    const texts = use.standard ? [] : glyphTexts(run);
    let exact = true;

    const parts: string[] = [];
    let codes = '';
    let array: string[] = [];
    let pen = 0;
    let rise = 0;
    const flush = (): void => {
      if (codes) array.push(`<${codes}>`);
      if (array.length) parts.push(`[${array.join('')}] TJ`);
      codes = ''; array = [];
    };
    for (const [i, g] of run.glyphs.entries()) {
      let code: string;
      let advance: number;
      if (use.standard) {
        code = g.id.toString(16).padStart(2, '0');
        advance = use.standard.widthOf(g.id);
      } else {
        const cid = this.#code(use, g.id, texts[i]!);
        const entry = use.codes[cid]!;
        code = cid.toString(16).padStart(4, '0');
        advance = entry.width;
        if (entry.text !== texts[i] || (entry.text === NO_TEXT && !run.rtl)) exact = false;
      }
      if (Math.abs(g.y - rise) > 0.0005) { flush(); rise = g.y; parts.push(`${num(-rise)} Ts`); }
      const adjust = Math.round(((pen - g.x) / size) * 1000);
      if (adjust !== 0) {
        if (codes) array.push(`<${codes}>`);
        codes = '';
        array.push(String(adjust));
        pen -= (adjust / 1000) * size;
      }
      codes += code;
      pen += advance * size;
    }
    flush();
    if (rise) parts.push('0 Ts');
    // Viewers rebuild text glyph by glyph. When that would be wrong, say what the text is.
    const actual = !use.standard && !exact;
    const body = `BT /${use.id} ${num(size)} Tf ${rgb(run.color)} rg 1 0 0 -1 ${num(x)} ${num(y)} Tm ${parts.join(' ')} ET`;
    out.push(actual ? `/Span << /ActualText <feff${utf16(run.text)}> >> BDC ${body} EMC` : body);
  }

  #code(use: FontUse, glyph: number, text: string): number {
    // OpenType CFF fonts tie the code to the glyph, so there the first text wins and ActualText covers the rest.
    const cff = use.subset!.cff != null;
    const key = cff ? String(glyph) : `${glyph}|${text}`;
    let cid = use.index.get(key);
    if (cid === undefined) {
      const gid = use.subset!.includeGlyph(glyph);
      const width = use.font!.getGlyph(glyph).advanceWidth / use.font!.unitsPerEm;
      cid = cff ? gid : use.codes.length;
      if (cid > 0xffff) throw new PaperloomError('FONT_ERROR', use.font!.postscriptName ?? '', 'more than 65535 different characters are used from one font.', 'Split the document.');
      use.codes[cid] = { gid, text, width };
      use.index.set(key, cid);
    }
    return cid;
  }

  #font(use: FontUse): void {
    if (use.standard) return this.#object(use.ref, `<< /Type /Font /Subtype /Type1 /BaseFont /${use.standard.baseFont} /Encoding /WinAnsiEncoding >>`);
    const font = use.font!;
    const subset = use.subset!;
    let program: Uint8Array;
    try { program = subset.encode(); } catch (cause) {
      throw new PaperloomError('FONT_ERROR', use.id, `the font "${font.postscriptName ?? 'unknown'}" could not be subset.`, 'Try another build of the font.', { cause });
    }
    const cff = subset.cff != null;
    const tag = [...use.id.slice(1).padStart(6, '0')].map((d) => String.fromCharCode(65 + Number(d))).join('');
    const base = name(`${tag}+${font.postscriptName ?? 'Font'}`);
    const s = 1000 / font.unitsPerEm;
    const file = this.#stream(cff ? '/Subtype /CIDFontType0C' : `/Length1 ${program.length}`, program);
    const { bbox } = font;
    const descriptor = this.#add(`<< /Type /FontDescriptor /FontName ${base} /Flags 4 /FontBBox [${[bbox.minX, bbox.minY, bbox.maxX, bbox.maxY].map((v) => num(v * s)).join(' ')}] /ItalicAngle ${num(font.italicAngle || 0)} /Ascent ${num(font.ascent * s)} /Descent ${num(font.descent * s)} /CapHeight ${num((font.capHeight || font.ascent) * s)} /StemV 80 /${cff ? 'FontFile3' : 'FontFile2'} ${file} 0 R >>`);
    const widths = Array.from(use.codes, (c) => num((c?.width ?? 0) * 1000)).join(' ');
    const gids = new Uint8Array(use.codes.length * 2);
    if (!cff) use.codes.forEach((c, i) => { gids[i * 2] = c.gid >> 8; gids[i * 2 + 1] = c.gid & 255; });
    const kind = cff ? 'CIDFontType0' : `CIDFontType2 /CIDToGIDMap ${this.#stream('', gids)} 0 R`;
    const descendant = this.#add(`<< /Type /Font /Subtype /${kind} /BaseFont ${base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /W [0 [${widths}]] >>`);
    const map = this.#stream('', latin(toUnicode(Array.from(use.codes, (c) => c?.text))));
    this.#object(use.ref, `<< /Type /Font /Subtype /Type0 /BaseFont ${base} /Encoding /Identity-H /DescendantFonts [${descendant} 0 R] /ToUnicode ${map} 0 R >>`);
  }
}

interface PageState { ref: number; height: number; annots: number[]; matrix: Matrix }
type Matrix = readonly [number, number, number, number, number, number];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const point = (m: Matrix, x: number, y: number): [number, number] => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];

/** URI actions must be ASCII. */
function encodeUrl(url: string): string {
  return url.replace(/[^\x21-\x7e]/gu, (c) => encodeURIComponent(/^[\ud800-\udfff]$/.test(c) ? '\ufffd' : c));
}

function toUnicode(map: readonly (string | undefined)[]): string {
  const entries: string[] = [];
  Array.from(map).forEach((text, gid) => { if (text) entries.push(`<${gid.toString(16).padStart(4, '0')}> <${utf16(text)}>`); });
  const blocks: string[] = [];
  for (let i = 0; i < entries.length; i += 100) { const part = entries.slice(i, i + 100); blocks.push(`${part.length} beginbfchar\n${part.join('\n')}\nendbfchar`); }
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${blocks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}
