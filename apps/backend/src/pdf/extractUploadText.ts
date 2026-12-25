/**
 * Reads an uploaded PDF on a worker thread that can be killed. A few megabytes of PDF can inflate to
 * gigabytes, and pdf.js offers no limit of its own.
 *
 * Node only, and named only by `index.ts`: a Worker deploy (ADR-0001) needs its own implementation.
 */
import { Worker } from 'node:worker_threads';
import { PdfReaderBusyError, PdfTooComplexError, type ExtractPdfText } from './extractPdfText.js';

const TIMEOUT_MS = 10_000;
const MAX_HEAP_MB = 256;
const MAX_BUFFER_BYTES = 256 * 1024 * 1024;
const MEMORY_CHECK_MS = 25;
/** About 100 pages of prose. The text goes to a paid model, so its length is a cost. */
const MAX_TEXT_LENGTH = 300_000;
const MAX_RUNNING = 2;
/** Each waiting upload holds its bytes in memory. */
const MAX_WAITING = 10;

// `tsx` and Vitest run the source, where only the `.ts` file exists.
const workerUrl = new URL(
  import.meta.url.endsWith('.ts') ? './pdfTextWorker.ts' : './pdfTextWorker.js',
  import.meta.url,
);

let running = 0;
const waiting: (() => void)[] = [];

async function takeSlot(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (running < MAX_RUNNING) {
    running += 1;
    return;
  }
  if (waiting.length >= MAX_WAITING) throw new PdfReaderBusyError();

  await new Promise<void>((resolve, reject) => {
    const start = (): void => {
      signal?.removeEventListener('abort', leave);
      resolve();
    };
    const leave = (): void => {
      waiting.splice(waiting.indexOf(start), 1);
      reject(signal?.reason as Error);
    };
    waiting.push(start);
    signal?.addEventListener('abort', leave, { once: true });
  });
}

/** Hands the slot straight to the next in line, so `running` only drops when nobody is waiting. */
function releaseSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

async function readInWorker(pdfBytes: Uint8Array, signal?: AbortSignal): Promise<string> {
  const worker = new Worker(workerUrl, {
    workerData: pdfBytes,
    resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB },
    // The worker parses untrusted input and needs none of this process's secrets.
    env: {},
  });

  let timeout: NodeJS.Timeout | undefined;
  let memoryCheck: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      worker.once('message', (text: string) => resolve(text));
      worker.once('error', (error: NodeJS.ErrnoException) =>
        reject(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new PdfTooComplexError() : error),
      );
      worker.once('exit', () => reject(new Error('The PDF worker exited without a result.')));

      timeout = setTimeout(() => reject(new PdfTooComplexError()), TIMEOUT_MS);
      // `resourceLimits` doesn't count typed arrays, which is where inflated streams live.
      memoryCheck = setInterval(() => {
        worker.getHeapStatistics().then(
          ({ external_memory }) => {
            if (external_memory > MAX_BUFFER_BYTES) reject(new PdfTooComplexError());
          },
          // Not running yet, or already finished.
          () => undefined,
        );
      }, MEMORY_CHECK_MS);

      onAbort = () => reject(signal?.reason as Error);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  } finally {
    clearTimeout(timeout);
    clearInterval(memoryCheck);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    await worker.terminate();
  }
}

/**
 * @throws {PdfTooComplexError} If reading exceeds the time, memory or text limit.
 * @throws {PdfReaderBusyError} If too many uploads are already waiting.
 */
export const extractUploadText: ExtractPdfText = async (pdfBytes, signal) => {
  await takeSlot(signal);
  try {
    signal?.throwIfAborted();
    const text = await readInWorker(pdfBytes, signal);
    if (text.length > MAX_TEXT_LENGTH) throw new PdfTooComplexError();
    return text;
  } finally {
    releaseSlot();
  }
};
