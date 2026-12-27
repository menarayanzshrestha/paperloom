import type { PdfResult } from '../core/types.js';
import { PaperloomError } from '../core/errors.js';

function requireDom(what: string): void {
  if (typeof document === 'undefined')
    throw new PaperloomError('UNSUPPORTED_ENVIRONMENT', '', `${what}() needs a browser page.`, 'On a server, use toFile() or toStream() from "paperloom/node".');
}

/** Saves the PDF through the browser's download manager. */
export function download(pdf: PdfResult, filename: string): void {
  requireDom('download');
  const url = URL.createObjectURL(pdf.toBlob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Some browsers never load a PDF in a frame and report nothing. The data is local, so loading is quick when it works. */
const FRAME_TIMEOUT_MS = 3000;

/**
 * Opens the print dialog. If the browser cannot print a PDF from a hidden frame, the PDF opens in a new tab instead.
 * Call it from a click handler, otherwise a popup blocker may stop the new tab.
 */
export function print(pdf: PdfResult): Promise<void> {
  requireDom('print');
  const url = URL.createObjectURL(pdf.toBlob());
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
  const openTab = (): void => {
    if (!window.open(url, '_blank'))
      throw new PaperloomError('UNSUPPORTED_ENVIRONMENT', '', 'the browser blocked the print window.', 'Call print() directly from a click handler.');
  };
  return new Promise((resolve, reject) => {
    const fallback = (): void => { try { openTab(); resolve(); } catch (e) { reject(e as Error); } };
    if (navigator.pdfViewerEnabled === false) return fallback();
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
    const timer = setTimeout(() => { frame.onload = null; frame.remove(); fallback(); }, FRAME_TIMEOUT_MS);
    frame.onload = () => {
      clearTimeout(timer);
      try {
        frame.contentWindow!.focus();
        frame.contentWindow!.print();
        resolve();
      } catch { frame.remove(); fallback(); }
    };
    frame.src = url;
    document.body.append(frame);
  });
}
