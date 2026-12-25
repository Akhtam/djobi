/**
 * Content script on every page. Watches for a job application form and reports it as it changes
 * (`detect.ts`); answers `SCRAPE_JOB_DESCRIPTION`, `SCAN_PAGE` and `FILL_FORM`; shows the saved
 * toast; and, after a fill, watches for the candidate's own submit and the site confirming it.
 */
import {
  notify,
  type ContentCommandMessage,
  type JobPageData,
  type ReportConfirmationMessage,
  type ReportSubmissionMessage,
} from '../lib/messages';
import { detectFields } from './detectFields';
import { isJobApplicationPage, watchForJobApplicationPage } from './detect';
import { fillPage } from './fillForm';
import { resolveField } from './detectedFieldDom';
import { readAnswers } from './readAnswers';
import { watchForConfirmation } from './submissionConfirmation';
import { armSubmitWatch } from './submitWatch';
import { showSavedToast } from './savedToast';
import { extractJobDescriptionWhenReady } from './extractJobDescription';

/**
 * Scans the live page into the shape the background stores and the Application Pipeline consumes.
 */
function scan(): JobPageData {
  return { fields: detectFields(document) };
}

/**
 * The last report sent (route and fields), so unrelated DOM changes don't re-send an identical report — each report
 * bumps the frame's revision and would cancel in-flight API enrichment.
 */
let lastReported: string | null = null;

/**
 * Set once this content script is orphaned by an extension reload (`sendMessage` throws "Extension
 * context invalidated"); it then stops watching and warns once.
 */
let orphaned = false;
/**
 * Assigned once `watchForJobApplicationPage` returns — which is *after* its first synchronous
 * report.
 */
let stopWatching: (() => void) | null = null;

function report(): void {
  if (orphaned) return;

  const data = scan();
  // The route is part of what was reported: the worker drops a form when the tab moves to another
  // job, and two postings on one board often have identical forms.
  const payload = JSON.stringify([window.location.href, data]);
  if (payload === lastReported) return;

  try {
    notify({ type: 'REPORT_JOB_PAGE', ...data });
    lastReported = payload;
  } catch (error) {
    // A flag, not just `stopWatching()`: the first report can fire before the stop function exists.
    orphaned = true;
    stopWatching?.();
    console.warn(
      '[djobi] stopped watching this page — the extension was reloaded, so this content script is orphaned. Reload the page to reconnect.',
      error,
    );
  }
}

stopWatching = watchForJobApplicationPage(document, report);
if (orphaned) stopWatching();

/**
 * Back/forward can restore this document from Chrome's cache with this script still running. The
 * worker dropped the form when the tab left it, so it's reported again even though nothing changed.
 */
function reportRestoredPage(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  lastReported = null;
  if (isJobApplicationPage(document)) report();
}
window.addEventListener('pageshow', reportRestoredPage);

/** Set by the last fill; a re-fill or a new run replaces it rather than reporting beside it. */
let stopSubmitWatch: (() => void) | null = null;
let stopConfirmationWatch: (() => void) | null = null;

/**
 * Tears down the page watchers — for tests, since this module is a singleton over a shared jsdom
 * `document`.
 */
export function stopReporting(): void {
  stopWatching?.();
  window.removeEventListener('pageshow', reportRestoredPage);
  stopSubmitWatch?.();
  stopSubmitWatch = null;
  stopConfirmationWatch?.();
  stopConfirmationWatch = null;
}

/**
 * Left in the site's own `sessionStorage` when a form is submitted, so the page that opens next in
 * this tab knows to look for a confirmation. No other page is read for one.
 */
const SUBMITTED_AT = 'djobi-submitted-at';
/** How long the next page may take to open. */
const NEXT_PAGE_WITHIN_MS = 60_000;

/** `sessionStorage` is refused in some sandboxed frames; then only this document is watched. */
function rememberSubmission(at: number | null): void {
  try {
    if (at === null) sessionStorage.removeItem(SUBMITTED_AT);
    else sessionStorage.setItem(SUBMITTED_AT, String(at));
  } catch {
    // Nothing to remember with; the candidate can still confirm in the panel.
  }
}

function submittedJustNow(): boolean {
  try {
    const at = Number(sessionStorage.getItem(SUBMITTED_AT) ?? NaN);
    return Date.now() - at < NEXT_PAGE_WITHIN_MS;
  } catch {
    return false;
  }
}

/** Sends a report nobody waits for: the page is usually about to go away. */
function tell(message: ReportSubmissionMessage | ReportConfirmationMessage): void {
  try {
    notify(message);
  } catch {
    // Orphaned: nobody to tell, and `report()` already warned once.
  }
}

function awaitConfirmation(formFields: Element[]): void {
  stopConfirmationWatch?.();
  stopConfirmationWatch = watchForConfirmation(document, formFields, () => {
    rememberSubmission(null);
    tell({ type: 'REPORT_CONFIRMATION' });
  });
}

if (submittedJustNow()) awaitConfirmation([]);

/**
 * How long after a submission another one is a new attempt. One press fires a click and then the
 * form's own `submit` event.
 */
const NEW_ATTEMPT_MS = 1_000;

/**
 * Watches for the candidate submitting the form we filled, and reports each attempt: the site may
 * reject the first one. The page is read at that moment, for what they changed on it by hand.
 */
function watchForSubmission(runId: string, filledIds: ReadonlySet<string>): void {
  let rearmId: ReturnType<typeof setTimeout> | undefined;

  function arm(): void {
    const disarm = armSubmitWatch(document, () => {
      const { fields } = scan();
      tell({ type: 'REPORT_SUBMISSION', runId, answers: readAnswers(document, fields, filledIds) });
      rememberSubmission(Date.now());
      awaitConfirmation(fields.flatMap((field) => resolveField(document, field) ?? []));
      rearmId = setTimeout(arm, NEW_ATTEMPT_MS);
    });
    stopSubmitWatch = () => {
      clearTimeout(rearmId);
      disarm();
    };
  }

  stopSubmitWatch?.();
  arm();
}

chrome.runtime.onMessage.addListener(
  (message: ContentCommandMessage, _sender, sendResponse: (response: unknown) => void) => {
    if (message.type === 'SCAN_PAGE') {
      // Not gated on `isJobApplicationPage`: the user asked to fill this tab, so the only question
      // is whether there are fields here.
      const data = scan();
      // Frames with no fields stay silent, so the reply comes from the frame holding the form.
      if (data.fields.length === 0) return false;
      sendResponse(data);
      return false;
    }

    if (message.type === 'SCRAPE_JOB_DESCRIPTION') {
      void extractJobDescriptionWhenReady(document).then((candidate) =>
        sendResponse({ candidate }),
      );
      return true;
    }

    if (message.type === 'SHOW_SAVED_TOAST') {
      showSavedToast(document, message);
      return false;
    }

    if (message.type !== 'FILL_FORM') return false;

    const resumeFile = message.resumeFile
      ? new File([new Uint8Array(message.resumeFile.bytes)], message.resumeFile.name, {
          type: message.resumeFile.type,
        })
      : undefined;
    const pending = fillPage(document, message.fields, message.values, resumeFile);

    // A non-owner must decline synchronously. Sending `null` or holding its channel open would let
    // an empty third-party frame beat the real form's asynchronous verified response.
    if (pending === null) return false;
    const { runId } = message;
    void pending.then((result) => {
      // Armed from the fill's own result, in the frame that owns the form: this frame filled it, so
      // this frame is the one whose submission means the run went out. Quick Fill names no run, so
      // there is nothing its submission would save.
      if (runId) watchForSubmission(runId, new Set(result.filledFieldIds));
      sendResponse(result);
    });

    return true; // keep the message channel open for the async sendResponse above
  },
);
