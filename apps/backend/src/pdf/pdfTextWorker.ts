/** Worker-thread entry for `extractUploadText.ts`: reads one PDF, posts its text, and exits. */
import { parentPort, workerData } from 'node:worker_threads';
// `.ts`, unlike the rest of the backend: in development Node loads this file itself, and it doesn't
// map `.js` to `.ts`. The build rewrites it (`rewriteRelativeImportExtensions`).
import { extractPdfText } from './extractPdfText.ts';

parentPort?.postMessage(await extractPdfText(workerData as Uint8Array));
