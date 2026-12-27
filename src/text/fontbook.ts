import type { TextStyle } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';
import { EmbeddedFace, StandardFace, type FontFace } from './fonts.js';

type Variant = 'regular' | 'bold' | 'italic' | 'boldItalic';
export type LoadedFamily = Readonly<Partial<Record<Variant, Uint8Array>>>;

const STANDARD: Readonly<Record<string, Readonly<Record<Variant, string>>>> = {
  Helvetica: { regular: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique', boldItalic: 'Helvetica-BoldOblique' },
  Times: { regular: 'Times-Roman', bold: 'Times-Bold', italic: 'Times-Italic', boldItalic: 'Times-BoldItalic' },
  Courier: { regular: 'Courier', bold: 'Courier-Bold', italic: 'Courier-Oblique', boldItalic: 'Courier-BoldOblique' },
};

/** Finds the face for a family and style, and remembers every face so the writer can embed them. */
export class FontBook {
  readonly #faces = new Map<string, FontFace>();
  readonly #chains = new Map<string, readonly FontFace[]>();
  constructor(
    private readonly families: ReadonlyMap<string, LoadedFamily>,
    private readonly warn: (code: string, path: string, message: string) => void,
  ) {}

  /** The faces to try, in order. Helvetica is always the last resort. */
  chain(font: TextStyle['font'], bold: boolean, italic: boolean): readonly FontFace[] {
    const names = font === undefined ? [] : typeof font === 'string' ? [font] : font;
    const variant: Variant = bold ? (italic ? 'boldItalic' : 'bold') : italic ? 'italic' : 'regular';
    const key = `${variant}|${names.join('|')}`;
    let chain = this.#chains.get(key);
    if (!chain) {
      const all = names.includes('Helvetica') ? names : [...names, 'Helvetica'];
      chain = all.map((name) => this.#face(name, variant));
      this.#chains.set(key, chain);
    }
    return chain;
  }

  embedded(): ReadonlyMap<string, Uint8Array> {
    const out = new Map<string, Uint8Array>();
    for (const face of this.#faces.values()) if (face instanceof EmbeddedFace) out.set(face.key, face.bytes);
    return out;
  }

  #face(name: string, wanted: Variant): FontFace {
    const slot = `${name}/${wanted}`;
    let face = this.#faces.get(slot);
    if (face) return face;
    const family = this.families.get(name);
    if (family) {
      const variant = family[wanted] ? wanted : 'regular';
      const embedded = new EmbeddedFace(`${name}/${variant}`, family[variant]!, `fonts.${name}.${variant}`);
      if (variant !== wanted)
        embedded.onFirstUse = () => this.warn('FONT_VARIANT_MISSING', `fonts.${name}`, `"${name}" has no ${wanted} font, so regular is used. Add "${wanted}" to the font family.`);
      face = embedded;
    }
    else if (Object.hasOwn(STANDARD, name)) face = new StandardFace(STANDARD[name]![wanted]);
    else {
      const known = [...this.families.keys(), ...Object.keys(STANDARD)].join(', ');
      throw new PaperloomError('FONT_ERROR', 'font', `unknown font "${name}".`, `Add it to options.fonts, or use one of: ${known}.`);
    }
    this.#faces.set(slot, face);
    return face;
  }
}
