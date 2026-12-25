import { extractText, getDocumentProxy } from 'unpdf';

/** Reads a PDF's text. `signal` abandons the read when the client has gone. */
export type ExtractPdfText = (pdfBytes: Uint8Array, signal?: AbortSignal) => Promise<string>;

/** The PDF is too expensive to read. The route answers 400. */
export class PdfTooComplexError extends Error {
  constructor() {
    super('This PDF is too large or complex to read. Try a simpler export of your resume.');
    this.name = 'PdfTooComplexError';
  }
}

/** Too many uploads are already waiting. The route answers 503. */
export class PdfReaderBusyError extends Error {
  constructor() {
    super('Too many resumes are being read right now. Try again in a moment.');
    this.name = 'PdfReaderBusyError';
  }
}

/**
 * A PDF's text via `unpdf`, with options shared by both callers (`preflightResume.ts` and
 * `pdfTextWorker.ts`): embedded ToUnicode maps, no substitute display fonts.
 *
 * Runs unbounded on the calling thread, so it is only for PDFs this backend rendered. Uploads go
 * through `extractUploadText.ts`.
 */
export async function extractPdfText(pdfBytes: Uint8Array): Promise<string> {
  // Copied: pdf.js detaches the buffer it's given, and `renderResumePdf` still needs its bytes
  // after preflighting them.
  const pdf = await getDocumentProxy(new Uint8Array(pdfBytes), {
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  return (await extractText(pdf, { mergePages: true })).text;
}
