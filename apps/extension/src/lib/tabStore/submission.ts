/**
 * A tab's submission that nothing has confirmed yet: the candidate pressed the site's Submit on a
 * form djobi filled. Kept beside the run rather than on it, because a confirmation page is usually
 * another URL, and leaving the job's URL drops the run.
 */
import { labelsMatch, type QuestionAnswer } from '@djobi/shared';
import type { SubmittedAnswer } from '../messages';
import { hasFilled, STEP_STATUS, type PipelineRunState } from '../run';
import { read, subscribePageRecord, withTabLock, write, type PendingSubmission } from './record';

export type { PendingSubmission };

export async function getPendingSubmission(tabId: number): Promise<PendingSubmission | null> {
  return (await read(tabId)).submission;
}

export function subscribePendingSubmission(tabId: number, onChange: () => void): () => void {
  return subscribePageRecord(tabId, onChange);
}

/**
 * `answers` with what was on the page laid over them. A blank is not laid over: the page can't tell
 * "cleared" from "could not be read".
 *
 * Two questions may share a label, so field id and label decide together. The label alone counts
 * only when one answer that no other field claims has it; anything less certain is recorded as its
 * own answer.
 */
function withSubmitted(
  answers: QuestionAnswer[],
  submitted: readonly SubmittedAnswer[],
): QuestionAnswer[] {
  const merged = [...answers];
  const given = submitted.filter(({ answer }) => answer.trim());
  const exact = given.map(({ fieldId, question }) =>
    answers.findIndex(
      (existing) => existing.fieldId === fieldId && labelsMatch(existing.question, question),
    ),
  );
  for (const [position, { fieldId, question, answer }] of given.entries()) {
    const byLabel = answers.flatMap((existing, index) =>
      !exact.includes(index) && labelsMatch(existing.question, question) ? [index] : [],
    );
    const index =
      exact[position] !== -1 ? exact[position]! : byLabel.length === 1 ? byLabel[0]! : -1;
    const existing = merged[index];
    if (!existing) merged.push({ fieldId, question, answer, sourceStoryIds: [] });
    else if (!labelsMatch(existing.answer, answer)) merged[index] = { ...existing, answer };
  }
  return merged;
}

/**
 * Takes a reported submission onto the tab: the page's answers onto the run and, unless the
 * candidate already recorded the job as applied, an unconfirmed submission beside it.
 *
 * Returns whether the run now needs saving, or `null` when the report is not about a filled run
 * this tab holds (or its save is in flight, which is the candidate's own and says `applied`).
 */
export async function beginSubmission(
  tabId: number,
  runId: string,
  submitted: readonly SubmittedAnswer[],
): Promise<{ needsSave: boolean } | null> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const { run } = state;
    if (run?.runId !== runId || !hasFilled(run.status) || run.status === STEP_STATUS.save.running)
      return null;

    const answers = withSubmitted(run.answers, submitted);
    const needsSave =
      run.status !== STEP_STATUS.save.succeeded ||
      JSON.stringify(answers) !== JSON.stringify(run.answers);
    const next: PipelineRunState = {
      ...run,
      answers,
      ...(needsSave ? { status: STEP_STATUS.fill.succeeded } : {}),
    };
    const submission: PendingSubmission | null =
      run.applicationStage === 'applied'
        ? state.submission
        : {
            runId,
            applicationId: run.applicationId,
            company: run.jobInfo?.company ?? '',
            roleTitle: run.jobInfo?.roleTitle ?? '',
            at: Date.now(),
            confirmed: false,
            failed: false,
          };
    await write(tabId, { ...state, run: next, submission });
    return { needsSave };
  });
}

/** Changes the pending submission, or drops it when `change` returns `null`. */
export async function updateSubmission(
  tabId: number,
  change: (submission: PendingSubmission) => PendingSubmission | null,
): Promise<PendingSubmission | null> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    if (!state.submission) return null;
    const submission = change(state.submission);
    if (submission !== state.submission) await write(tabId, { ...state, submission });
    return submission;
  });
}
