/**
 * The store adapter for a tab's pipeline run: where it lives (`chrome.storage.session`) and how
 * writes are serialized (`tabStore/record.ts`'s per-tab lock). What a run *is* and which
 * transitions are allowed belong to `lib/run/`.
 */
import type { TailoredResume } from '@djobi/shared';
import {
  canEditRun,
  hasRecordedFill,
  isPreparing,
  panelEditsOf,
  STEP_STATUS,
  type PipelineFailure,
  type PipelineRunState,
  type PipelineStatus,
  type RunFailureKind,
} from '../run';
import { jobKeyForUrl } from '../jobContext';
import {
  allTabIds,
  read,
  subscribeRunRecord,
  withTabLock,
  write,
  type RunRecordChange,
} from './record';

export type PipelineRunChange = RunRecordChange;

/**
 * Subscribes to this tab's record writes as run projections plus flags for which owner moved.
 */
export function subscribePipelineRun(
  tabId: number,
  onChange: (change: PipelineRunChange) => void,
): () => void {
  return subscribeRunRecord(tabId, onChange);
}

export async function getPipelineRun(tabId: number): Promise<PipelineRunState | null> {
  return (await read(tabId)).run;
}

/** Puts a new run in the tab's slot, built from the one it replaces. */
export async function replacePipelineRun<Run extends PipelineRunState>(
  tabId: number,
  seed: (replaced: PipelineRunState | null) => Run,
): Promise<Run> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const run = seed(state.run);
    await write(tabId, { ...state, run });
    return run;
  });
}

export async function setPipelineRun(tabId: number, run: PipelineRunState): Promise<void> {
  await replacePipelineRun(tabId, () => run);
}

/** The fields to change, or how to work them out from the run as it is when the write happens. */
export type RunPatch =
  | Partial<Omit<PipelineRunState, 'runId'>>
  | ((run: PipelineRunState) => Partial<Omit<PipelineRunState, 'runId'>>);

/**
 * Merges `patch` onto the tab's run only if `runId` still matches, so completions from before a
 * navigation or re-analysis change nothing. Fields the candidate edits need the function form: a
 * value worked out earlier would undo what they typed since.
 */
export async function patchPipelineRun(
  tabId: number,
  expectedRunId: string,
  patch: RunPatch,
): Promise<boolean> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    if (!state.run || state.run.runId !== expectedRunId) return false;
    const changes = typeof patch === 'function' ? patch(state.run) : patch;
    await write(tabId, { ...state, run: { ...state.run, ...changes } });
    return true;
  });
}

/** The run a failed or cancelled attempt gives back, with what the candidate typed meanwhile. */
function givenBack(run: PipelineRunState): PipelineRunState | null {
  return run.previous && { ...run.previous, jobDescription: run.jobDescription };
}

/** Records that run `runId`'s analysis failed: on the run it gives back, else on itself. */
export async function failAnalysis(
  tabId: number,
  runId: string,
  failure: PipelineFailure,
): Promise<void> {
  await withTabLock(tabId, async () => {
    const state = await read(tabId);
    if (state.run?.runId !== runId) return;
    const run = givenBack(state.run) ?? {
      ...state.run,
      status: STEP_STATUS.analysis.failed,
    };
    await write(tabId, { ...state, run: { ...run, failure } });
  });
}

/**
 * Takes back an attempt that is not reviewable yet. Tailoring goes back to the analysis it started
 * from; anything earlier goes back to the previous run of the same job, or to none at all, with
 * the description kept as the tab's Job Context. Returns whether there was such an attempt.
 */
export async function abandonPreparation(tabId: number, runId: string): Promise<boolean> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const { run } = state;
    if (run?.runId !== runId || !isPreparing(run.status)) return false;

    if (run.status === STEP_STATUS.tailor.running) {
      await write(tabId, { ...state, run: { ...run, status: STEP_STATUS.analysis.succeeded } });
      return true;
    }

    const jobKey = jobKeyForUrl(run.tabUrl);
    const jobContext =
      jobKey && run.tabUrl && run.jobDescription.trim()
        ? {
            jobKey,
            sourceUrl: run.tabUrl,
            jobDescription: run.jobDescription,
            source: state.jobContext?.source ?? ('manual' as const),
          }
        : state.jobContext;
    await write(tabId, { ...state, jobContext, run: givenBack(run) });
    return true;
  });
}

/**
 * Applies a candidate's edit to run `runId`, inside the locked read-modify-write. Refused if the
 * run was replaced or isn't `editable` (e.g. a save is in flight). `saved` reverts to `filled` only
 * if the edited fields actually differ from what's stored.
 *
 * Returns whether it wrote — a refusal fires no `onChanged`, so `panel/runView.ts` needs this.
 */
export async function applyPanelEdit(
  tabId: number,
  runId: string,
  edits: Pick<PipelineRunState, 'answers' | 'jobDescription'> & {
    tailoredResume?: TailoredResume | undefined;
  },
): Promise<{ applied: boolean; run: PipelineRunState | null }> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    const run = state.run;
    if (!run || run.runId !== runId || !canEditRun(run.status)) {
      return { applied: false, run: null };
    }

    const before = panelEditsOf(run);
    // An absent `tailoredResume` leaves the stored one untouched; an explicit `undefined` means the
    // same.
    const { tailoredResume, ...rest } = edits;
    const after = {
      ...before,
      ...rest,
      ...(tailoredResume !== undefined ? { tailoredResume } : {}),
    };
    const changed = JSON.stringify(after) !== JSON.stringify(before);

    const updated: PipelineRunState = {
      ...run,
      ...after,
      ...(changed && hasRecordedFill(run.status) ? { status: STEP_STATUS.fill.succeeded } : {}),
    };
    await write(tabId, { ...state, run: updated });
    return { applied: true, run: updated };
  });
}

/**
 * Atomically claims the run by changing its status only if it's in `allowedStatuses` (from
 * `startableFrom(step)`), returning the updated snapshot or `null`. `claimable` is checked on the
 * run *before* the patch, in the same locked section, so a failed precondition never leaves a
 * busy status behind.
 */
export async function transitionPipelineRun(
  tabId: number,
  allowedStatuses: readonly PipelineStatus[],
  patch: Partial<Omit<PipelineRunState, 'runId'>>,
  claimable?: (run: PipelineRunState) => boolean,
): Promise<PipelineRunState | null> {
  return withTabLock(tabId, async () => {
    const state = await read(tabId);
    if (!state.run || !allowedStatuses.includes(state.run.status)) return null;
    if (claimable && !claimable(state.run)) return null;
    const run = { ...state.run, ...patch };
    await write(tabId, { ...state, run });
    return run;
  });
}

/**
 * What each step becomes if its worker died mid-step. Worded per step because the consequences
 * differ; keyed by step so a new one is a compile error.
 */
const INTERRUPTED: Record<keyof typeof STEP_STATUS, RunFailureKind> = {
  analysis: 'temporary',
  tailor: 'temporary',
  fill: 'temporary',
  save: 'temporary',
};

/**
 * Turns steps owned by a previous worker into retryable errors. Runs once at worker start, before
 * any message is routed: a busy status present then must belong to the dead worker. Each repair is
 * a compare-and-transition driven by `STEP_STATUS`.
 */
export async function recoverInterruptedPipelineRuns(): Promise<void> {
  const tabIds = await allTabIds();
  const steps = Object.entries(STEP_STATUS) as [
    keyof typeof STEP_STATUS,
    (typeof STEP_STATUS)[keyof typeof STEP_STATUS],
  ][];

  await Promise.all(
    tabIds.flatMap((tabId) =>
      steps.map(async ([step, { running, failed }]) => {
        const failure = { step, kind: INTERRUPTED[step] };
        const run = await transitionPipelineRun(tabId, [running], { status: failed, failure });
        if (run && step === 'analysis') await failAnalysis(tabId, run.runId, failure);
      }),
    ),
  );
}
