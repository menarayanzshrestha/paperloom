import bidiFactory from 'bidi-js';

let instance: ReturnType<typeof bidiFactory> | undefined;
export const bidi = (): ReturnType<typeof bidiFactory> => (instance ??= bidiFactory());

/** The mirror image of a bracket, or the character itself. */
export const mirrored = (ch: string): string => bidi().getMirroredCharacter(ch) ?? ch;
