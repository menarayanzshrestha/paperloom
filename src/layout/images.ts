import { PaperloomError } from '../core/errors.js';
import { decodeDataUri } from '../resources/load.js';
import { imageSize } from '../backend/image.js';

export interface ImageInfo { key: string; width: number; height: number }

/** Images by source. Remote URLs met for the first time during layout are queued, loaded, and layout runs again. */
export class ImageBook {
  readonly bytes = new Map<string, Uint8Array>();
  readonly pending = new Set<string>();
  readonly failed = new Map<string, PaperloomError>();
  readonly #info = new Map<string, ImageInfo>();

  /** Returns undefined while the image is still being fetched. */
  get(src: string, path: string): ImageInfo | undefined {
    const known = this.#info.get(src);
    if (known) return known;
    const failure = this.failed.get(src);
    if (failure) throw new PaperloomError(failure.code, path, failure.message, '', { cause: failure });
    let bytes = this.bytes.get(src);
    if (!bytes && src.startsWith('data:')) {
      bytes = decodeDataUri(src, path);
      this.bytes.set(src, bytes);
    }
    if (bytes === undefined) {
      if (/^https?:\/\//i.test(src)) { this.pending.add(src); return undefined; }
      throw new PaperloomError('IMAGE_ERROR', path, `there is no image named "${src.slice(0, 80)}".`, 'Add it to options.images, or use a data: URI or an allow-listed URL.');
    }
    const info = { key: src, ...imageSize(bytes, path) };
    this.#info.set(src, info);
    return info;
  }
}
