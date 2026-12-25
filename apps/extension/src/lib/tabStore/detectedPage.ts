/**
 * Storage for what the content script detected on a tab, per frame (it runs in every frame, so a
 * tab typically holds an ATS iframe's form plus a host page with none).
 * `background/detectedFields.ts` owns the order of operations; this owns the storage.
 */
import type { DetectedField } from '@djobi/shared';
import type { JobPageData } from '../messages';
import { isTrustedFrame, webOrigin } from '../formFrames';
import { read, subscribePageRecord, withTabLock, write, type DetectedFrame } from './record';

/** Re-runs `onChange` only when the page-scoped half of the tab record moves. */
export function subscribeDetectedPage(tabId: number, onChange: () => void): () => void {
  return subscribePageRecord(tabId, onChange);
}

/**
 * Records one frame's detection; returns the new revision for {@link enrichDetectedFields}.
 * `pageUrl` is the tab's URL, which decides whether the form outlives a route change; `url` is the
 * frame's own, which decides whether it may be filled.
 */
export async function reportDetectedPage(
  tabId: number,
  frameId: number,
  data: JobPageData,
  pageUrl?: string,
  url?: string,
): Promise<string> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const revision = crypto.randomUUID();
    await write(tabId, {
      ...state,
      frames: { ...state.frames, [frameId]: { data, revision, pageUrl, url } },
    });
    return revision;
  });
}

/**
 * Applies enriched fields to a frame only if it hasn't been re-reported since `revision`, so a slow
 * enrichment can't overwrite a newer detection.
 */
export async function enrichDetectedFields(
  tabId: number,
  frameId: number,
  revision: string,
  fields: DetectedField[],
): Promise<void> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const frame = state.frames[frameId];
    if (!frame || frame.revision !== revision) return;

    // Usually nothing was enriched; skip the no-op write, since every write is a storage event each
    // panel subscriber must interpret.
    if (JSON.stringify(fields) === JSON.stringify(frame.data.fields)) return;

    await write(tabId, {
      ...state,
      frames: { ...state.frames, [frameId]: { ...frame, data: { ...frame.data, fields } } },
    });
  });
}

/** A detected frame together with the id needed to address it. */
export interface DetectedFrameRef {
  frameId: number;
  data: JobPageData;
}

/** The tab's reported frames, split by whether djobi may fill them. */
async function framesByTrust(
  tabId: number,
): Promise<{ fillable: [string, DetectedFrame][]; blocked: DetectedFrame[] }> {
  const { frames, approvedOrigins } = await read(tabId);
  const approved = (approvedOrigins ?? []).map(({ origin }) => origin);
  const fillable: [string, DetectedFrame][] = [];
  const blocked: DetectedFrame[] = [];
  for (const [id, frame] of Object.entries(frames)) {
    // The main frame is the page the candidate opened.
    if (id === '0' || isTrustedFrame(frame.url, frame.pageUrl, approved)) {
      fillable.push([id, frame]);
    } else {
      blocked.push(frame);
    }
  }
  return { fillable, blocked };
}

/**
 * The frame holding the tab's form — of those djobi may fill, the one that detected the most
 * fields — and its id. Never a frame from an unrelated site, however much of a form it holds: see
 * {@link getBlockedFormOrigin}.
 */
export async function getDetectedFrame(tabId: number): Promise<DetectedFrameRef | null> {
  const { fillable } = await framesByTrust(tabId);
  if (fillable.length === 0) return null;

  const [frameId, frame] = fillable.reduce((best, entry) =>
    entry[1].data.fields.length > best[1].data.fields.length ? entry : best,
  );
  // Keys round-trip through JSON as strings; the id has to go back over `chrome.tabs.sendMessage`
  // as the number it started as.
  return { frameId: Number(frameId), data: frame.data };
}

/**
 * The site of an embedded form djobi won't fill without the candidate's approval, when it is the only
 * form on the page.
 */
export async function getBlockedFormOrigin(tabId: number): Promise<string | null> {
  const { fillable, blocked } = await framesByTrust(tabId);
  if (fillable.some(([, frame]) => frame.data.fields.length > 0)) return null;

  const [largest] = blocked
    .filter((frame) => frame.data.fields.length > 0 && webOrigin(frame.url))
    .sort((first, second) => second.data.fields.length - first.data.fields.length);
  return webOrigin(largest?.url);
}

/** Lets djobi fill `origin`'s embedded form on this tab, until the tab moves to another job. */
export async function approveFormOrigin(tabId: number, origin: string): Promise<void> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const frame = Object.values(state.frames).find(({ url }) => webOrigin(url) === origin);
    if (!frame) return;
    await write(tabId, {
      ...state,
      approvedOrigins: [...(state.approvedOrigins ?? []), { origin, pageUrl: frame.pageUrl }],
    });
  });
}

/** The origins approved on this tab. */
export async function getApprovedOrigins(tabId: number): Promise<string[]> {
  return ((await read(tabId)).approvedOrigins ?? []).map(({ origin }) => origin);
}

/** The detected form itself, for callers that don't need to address the frame it lives in. */
export async function getDetectedPage(tabId: number): Promise<JobPageData | null> {
  return (await getDetectedFrame(tabId))?.data ?? null;
}
