/**
 * When a tab's record is dropped. Two independent questions, answered by two Chrome events:
 *
 * - **Is this still the same job?** (`tabs.onUpdated`, any URL change) A different posting clears
 *   everything; the same posting keeps the run, the Job Context and its detected form. A
 *   submission waiting for confirmation is kept either way: the confirmation is on the next page.
 * - **Is this still the same document?** (`webNavigation.onCommitted`) A new document invalidates
 *   the frames it replaced. An in-page route change (`pushState`, `#apply`) doesn't fire this: its
 *   form is still on the page, and dropping it would leave Analyze with no questions.
 */
import { isSameJobUrl } from '../jobContext';
import { read, removeRecord, withTabLock, write } from './record';

export async function clearTabState(tabId: number): Promise<void> {
  return removeRecord(tabId);
}

/** Keeps what belongs to the job at `nextUrl` and drops the rest. */
export async function handleTabNavigation(tabId: number, nextUrl: string): Promise<void> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const frames = Object.fromEntries(
      Object.entries(state.frames).filter(([, frame]) => isSameJobUrl(frame.pageUrl, nextUrl)),
    );
    const jobContext =
      state.jobContext && isSameJobUrl(state.jobContext.sourceUrl, nextUrl)
        ? state.jobContext
        : null;
    const run = state.run && isSameJobUrl(state.run.tabUrl, nextUrl) ? state.run : null;

    const approvedOrigins = state.approvedOrigins?.filter(({ pageUrl }) =>
      isSameJobUrl(pageUrl, nextUrl),
    );

    // Most navigations are in tabs djobi holds nothing for; don't write a record for each.
    const unchanged =
      Object.keys(frames).length === Object.keys(state.frames).length &&
      approvedOrigins?.length === state.approvedOrigins?.length &&
      jobContext === state.jobContext &&
      run === state.run;
    if (!unchanged) await write(tabId, { ...state, frames, jobContext, run, approvedOrigins });
  });
}

/**
 * Drops the detection of a replaced document: every frame when the main frame (`0`) was replaced,
 * otherwise only the iframe that was.
 */
export async function handleDocumentReplaced(tabId: number, frameId: number): Promise<void> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const frames = Object.fromEntries(
      Object.entries(state.frames).filter(([id]) => frameId !== 0 && Number(id) !== frameId),
    );
    if (Object.keys(frames).length === Object.keys(state.frames).length) return;
    await write(tabId, { ...state, frames });
  });
}

/** Wires service-worker invalidation for tab closure, navigation and document replacement. */
export function registerTabStateCleanup(): void {
  chrome.tabs.onRemoved.addListener((tabId) => {
    void clearTabState(tabId);
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url !== undefined) void handleTabNavigation(tabId, changeInfo.url);
  });
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    void handleDocumentReplaced(tabId, frameId);
  });
}
