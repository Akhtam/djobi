/** The bounded reader on real worker threads and real PDFs, including ones built to exhaust it. */
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PdfReaderBusyError, PdfTooComplexError } from './extractPdfText.js';
import { extractUploadText } from './extractUploadText.js';

/** A one-page PDF whose page content is `content`, compressed. */
function pdfWith(content: Buffer): Uint8Array {
  const stream = deflateSync(content, { level: 9 });
  const objects = [
    Buffer.from('<</Type/Catalog/Pages 2 0 R>>'),
    Buffer.from('<</Type/Pages/Kids[3 0 R]/Count 1>>'),
    Buffer.from(
      '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    ),
    Buffer.concat([
      Buffer.from(`<</Length ${stream.length}/Filter/FlateDecode>>stream\n`),
      stream,
      Buffer.from('\nendstream'),
    ]),
    Buffer.from('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'),
  ];

  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let length = parts[0].length;
  const push = (part: Buffer): void => {
    parts.push(part);
    length += part.length;
  };
  objects.forEach((object, index) => {
    offsets.push(length);
    push(Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]));
  });
  const xref = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  push(
    Buffer.from(
      `xref\n0 6\n0000000000 65535 f \n${xref}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${length}\n%%EOF`,
    ),
  );
  return new Uint8Array(Buffer.concat(parts));
}

const resume = pdfWith(Buffer.from('BT /F1 12 Tf 50 700 Td (Jane Doe) Tj ET'));

describe('extractUploadText', () => {
  it('reads an ordinary PDF', async () => {
    expect(await extractUploadText(resume)).toContain('Jane Doe');
  });

  it('rejects a file that is not a PDF', async () => {
    await expect(extractUploadText(new TextEncoder().encode('not a pdf'))).rejects.toThrow();
  });

  it('refuses a small PDF that inflates to hundreds of megabytes', async () => {
    const bomb = pdfWith(Buffer.alloc(600 * 1024 * 1024, ' '));
    expect(bomb.length).toBeLessThan(1024 * 1024);

    await expect(extractUploadText(bomb)).rejects.toThrow(PdfTooComplexError);
  });

  it('refuses more text than a resume could hold', async () => {
    // One-point lines, because pdf.js drops text that falls off the page.
    const line = `(${'word '.repeat(200)}) Tj 0 -1 Td `;
    const wordy = pdfWith(Buffer.from(`BT /F1 1 Tf 50 700 Td ${line.repeat(400)} ET`));

    await expect(extractUploadText(wordy)).rejects.toThrow(PdfTooComplexError);
  });

  it('turns uploads away once the queue is full, and recovers', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 14 }, () => extractUploadText(resume)),
    );

    const refused = results.filter((result) => result.status === 'rejected');
    expect(refused).toHaveLength(2);
    expect(refused.every(({ reason }) => reason instanceof PdfReaderBusyError)).toBe(true);
    expect(await extractUploadText(resume)).toContain('Jane Doe');
  });

  it('gives up its place when the client leaves', async () => {
    const abort = new AbortController();
    const reads = Array.from({ length: 12 }, () => extractUploadText(resume, abort.signal));
    const settled = Promise.allSettled(reads);
    abort.abort();

    expect((await settled).every(({ status }) => status === 'rejected')).toBe(true);
    expect(await extractUploadText(resume)).toContain('Jane Doe');
  });
});
