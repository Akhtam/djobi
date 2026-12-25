/**
 * What follows the candidate pressing a site's own Submit on a form djobi filled.
 *
 * Pressing Submit isn't applying: the site may reject the form. So the Application is recorded as
 * `saved` at once (the page may be about to go away) and becomes `applied` when the page confirms
 * it (`content/submissionConfirmation.ts`) or the candidate does, in the panel.
 */
import { failureMessage } from '@djobi/shared';
import type { ClaimResult, SubmittedAnswer } from '../lib/messages';
import { STEP_STATUS } from '../lib/run';
import { getPipelineRun, patchPipelineRun } from '../lib/tabStore/pipelineRun';
import {
  beginSubmission,
  getPendingSubmission,
  updateSubmission,
} from '../lib/tabStore/submission';
import { productionDeps, runSaveApplication, type PipelineDeps } from './applicationPipeline';

/**
 * How long a page may confirm a submission. Later, the tab may well be showing the confirmation of
 * another job; the candidate can still confirm this one.
 */
const PAGE_CONFIRMS_WITHIN_MS = 10 * 60_000;

export async function recordSubmission(
  tabId: number,
  report: { runId: string; answers: readonly SubmittedAnswer[] },
  deps: PipelineDeps = productionDeps,
): Promise<void> {
  const { runId } = report;
  const begun = await beginSubmission(tabId, runId, report.answers);
  if (!begun) return;

  if (begun.needsSave) await saveUnconfirmed(tabId, runId, deps);
  else await settle(tabId, deps);
}

/** Records a pending submission's run as `saved`. */
async function saveUnconfirmed(
  tabId: number,
  runId: string,
  deps: PipelineDeps,
  onClaimed?: (outcome: ClaimResult) => void,
): Promise<void> {
  const applicationId = await runSaveApplication(tabId, deps, runId, onClaimed, 'saved');
  // A failed save can be retried from the run (see `saveFromPanel`), unless that is gone as well.
  const canRetry = (await getPipelineRun(tabId))?.runId === runId;
  await updateSubmission(tabId, (submission) => {
    if (submission.runId !== runId) return submission;
    if (applicationId) return { ...submission, applicationId };
    return canRetry ? submission : null;
  });
  await settle(tabId, deps);
}

/**
 * The panel's Save. It is the candidate saying they applied — except when it retries the save that
 * a press of the site's Submit started, which says no more than that press did.
 */
export async function saveFromPanel(
  tabId: number,
  deps: PipelineDeps = productionDeps,
  runId?: string,
  onClaimed?: (outcome: ClaimResult) => void,
): Promise<void> {
  const [run, submission] = await Promise.all([getPipelineRun(tabId), getPendingSubmission(tabId)]);
  const retries =
    run?.status === STEP_STATUS.save.failed &&
    submission?.runId === run.runId &&
    (runId === undefined || runId === run.runId);
  if (retries) await saveUnconfirmed(tabId, run.runId, deps, onClaimed);
  else await runSaveApplication(tabId, deps, runId, onClaimed);
}

/** Something shows the submission went out: the page itself, or the candidate saying so. */
export async function confirmSubmission(
  tabId: number,
  by: 'page' | 'candidate',
  deps: PipelineDeps = productionDeps,
): Promise<void> {
  await updateSubmission(tabId, (submission) =>
    by === 'page' && Date.now() - submission.at > PAGE_CONFIRMS_WITHIN_MS
      ? submission
      : { ...submission, confirmed: true, failed: false },
  );
  await settle(tabId, deps);
}

/** The candidate says it didn't go out. The Application stays `saved`. */
export async function dismissSubmission(tabId: number): Promise<void> {
  await updateSubmission(tabId, () => null);
}

/**
 * Marks the Application `applied` once the submission is both confirmed and recorded — which
 * happen in either order, so both paths end here.
 */
async function settle(tabId: number, deps: PipelineDeps): Promise<void> {
  const submission = await getPendingSubmission(tabId);
  if (!submission?.confirmed || !submission.applicationId) return;
  const { applicationId, company, roleTitle } = submission;

  try {
    await deps.backend.setApplicationStage(applicationId, 'applied', 'saved');
  } catch (error) {
    console.error(`[djobi] could not mark the application as applied: ${failureMessage(error)}`);
    await updateSubmission(tabId, (current) => ({ ...current, confirmed: false, failed: true }));
    return;
  }

  await updateSubmission(tabId, (current) =>
    current.applicationId === applicationId ? null : current,
  );
  const run = await getPipelineRun(tabId);
  if (run?.applicationId === applicationId)
    await patchPipelineRun(tabId, run.runId, { applicationStage: 'applied' });
  deps.saveNotice?.announce(tabId, { company, roleTitle }, 'applied');
}
