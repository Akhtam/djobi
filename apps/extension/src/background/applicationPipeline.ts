/**
 * The Application Pipeline: the Analysis, Tailor, Fill and Save Steps.
 *
 * Runs in the service worker so a step survives the panel closing. Each step returns the patch it
 * checkpoints into `lib/tabStore/pipelineRun.ts` (the one place the run's shape lives); the panel
 * observes it through `chrome.storage.onChanged`.
 */
import {
  autofillApplicationPayload,
  failureMessage,
  findDuplicate,
  keywordCoverage,
  labelsMatch,
  manualApplicationPayload,
  ResumeProfileSchema,
  resumeFileName,
  splitPreparedQuestions,
} from '@djobi/shared';
import type {
  DetectedField,
  PendingQuestion,
  Profile,
  QuestionAnswer,
  ResolvedQuestion,
} from '@djobi/shared';
import { frameForFill, snapshotForRun } from './detectedFields';
import { asksForResume, fillReport, planFill } from './fillPlan';
import { httpBackendClient, type BackendClient } from '../lib/backendClient';
import { HttpError } from '../lib/callBackend';
import { autofillSource } from '../lib/fieldDisposition';
import { STEP_STATUS } from '../lib/run';
import type {
  ClaimResult,
  JobPageData,
  SavedState,
  ShowSavedToastCommandMessage,
} from '../lib/messages';
import { chromePageClient, notifyPage, type PageClient } from '../lib/pageClient';
import type { DetectedFrameRef } from '../lib/tabStore/detectedPage';
import {
  type AnalyzedRun,
  type ExtractedRun,
  type PipelineRunState,
  answersFor,
  asAnalyzedRun,
  asExtractedRun,
  canReview,
  isBusy,
} from '../lib/run';
import { isSameJobUrl } from '../lib/jobContext';
import {
  abandonPreparation,
  getPipelineRun,
  patchPipelineRun,
  type RunPatch,
} from '../lib/tabStore/pipelineRun';
import { updateSubmission } from '../lib/tabStore/submission';
import { abortLiveSteps, withRunClaim, type RunClaim } from './runClaim';
import { showSavedBadge } from './saveBadge';

/**
 * The tab's Detected Fields as the pipeline reads them — the two I/O calls into
 * `background/detectedFields.ts`. The pure `mergeRescan` is imported directly.
 */
export interface DetectedFieldsPort {
  snapshotForRun(tabId: number): Promise<JobPageData>;
  frameForFill(tabId: number): Promise<DetectedFrameRef | null>;
}

/** The backend routes the Application Pipeline calls, and only those. */
export type PipelineBackend = Pick<
  BackendClient,
  | 'extractJob'
  | 'tailorResume'
  | 'answerQuestions'
  | 'renderResumePdf'
  | 'getProfile'
  | 'saveApplication'
  | 'updateApplication'
  | 'setApplicationStage'
  | 'findApplicationDuplicates'
>;

/** The page calls the pipeline makes. Posting extraction (`readPosting`) is the panel's. */
export type PipelinePage = Pick<PageClient, 'fill' | 'scan'>;

/**
 * Everything the Application Pipeline reaches outside itself for — the seam a test replaces whole:
 * which backend, which page, and which tab's detection.
 */
export interface PipelineDeps {
  backend: PipelineBackend;
  page: PipelinePage;
  detection: DetectedFieldsPort;
  /** How a completed save is announced. Optional: it's pure output that tests may ignore. */
  saveNotice?: SaveNotice;
}

/**
 * Announces a recorded application on the surfaces that outlive the submission
 * (`background/saveBadge.ts`, `content/savedToast.ts`). Separate from {@link PageClient} since the
 * badge isn't the page and neither call awaits a reply.
 */
export interface SaveNotice {
  /** `unconfirmed`: Submit was pressed, but nothing shows the site accepted it. */
  announce(tabId: number, job: { company: string; roleTitle: string }, state: SavedState): void;
}

/** The production detection adapter: the tab's real Detected Fields. */
export const productionDetection: DetectedFieldsPort = { snapshotForRun, frameForFill };

/**
 * The production announcement: a toolbar badge plus a toast in whichever frame still exists. Both
 * are fire-and-forget and never reject into the Save Step.
 */
export const productionSaveNotice: SaveNotice = {
  announce(tabId, job, state) {
    void showSavedBadge(tabId, state);
    const message: ShowSavedToastCommandMessage = {
      type: 'SHOW_SAVED_TOAST',
      company: job.company,
      roleTitle: job.roleTitle,
      state,
    };
    notifyPage(tabId, message);
  },
};

/** The production adapters; `background/router.ts` uses them as its default. */
export const productionDeps: PipelineDeps = {
  backend: httpBackendClient,
  page: chromePageClient,
  detection: productionDetection,
  saveNotice: productionSaveNotice,
};

/**
 * The stored Profile, or the panel's copy when it can't be read. The panel stays open for hours, so
 * its copy may predate an edit made on the options page or dashboard.
 */
export async function currentProfile(deps: PipelineDeps, panelCopy: Profile): Promise<Profile> {
  return (await deps.backend.getProfile().catch(() => null)) ?? panelCopy;
}

/** `answer` as a Question Answer drawn from the Profile's prepared answers, not from a story. */
function preparedAnswer({ fieldId, question, answer }: ResolvedQuestion): QuestionAnswer {
  return { fieldId, question, answer, sourceStoryIds: [] };
}

/** `fields`' questions as asked of the Profile or the model. */
function questionsIn(fields: DetectedField[]): PendingQuestion[] {
  return (
    fields
      .filter((field) => autofillSource(field.category) === 'question')
      // Only labels cross to the backend; answers come back as one of them, and `fillForm.ts`
      // matches against this same `field.options` to find the element.
      .map((field) => ({
        fieldId: field.id,
        question: field.label,
        options: field.options?.map((option) => option.label),
      }))
  );
}

/** The answers the Profile alone gives to `fields`' questions. */
export function answersFromProfile(profile: Profile, fields: DetectedField[]): QuestionAnswer[] {
  return splitPreparedQuestions(profile, questionsIn(fields)).resolved.map(preparedAnswer);
}

/**
 * The form as the page holds it now, from the frame that reported it. If that frame is gone or none
 * reported, every frame djobi may fill is scanned. Only the scan is retried, never the fill itself,
 * since clicks and uploads aren't idempotent. `scanned` is `null` when nothing answers.
 */
export async function scanForm(
  tabId: number,
  deps: PipelineDeps,
): Promise<{ frameId: number | undefined; scanned: DetectedField[] | null }> {
  const known = (await deps.detection.frameForFill(tabId))?.frameId;
  const scan = known === undefined ? null : await deps.page.scan(tabId, known);
  if (scan) return { frameId: known, scanned: scan.fields };

  const found = await deps.page.scan(tabId);
  return { frameId: found?.frameId, scanned: found?.fields ?? null };
}

/**
 * The Tailor Step: the Tailored Resume and the Question Answers for an extracted job, side by side.
 * Question selection, the prepared-answer split, page order and Keyword Coverage stay here — they
 * need Detected Fields or the full Profile, which the backend doesn't receive.
 */
async function tailorStep(
  { run, signal }: RunClaim<ExtractedRun>,
  profile: Profile,
  jobPageData: JobPageData,
  deps: PipelineDeps,
): Promise<Partial<PipelineRunState>> {
  const { jobInfo } = run;
  const questions = questionsIn(jobPageData.fields);

  // Anything the profile already answers is settled here, not by the model. A question the profile
  // knows but can't map onto this form's wording still goes to the model, carrying the fact.
  const { resolved, forModel } = splitPreparedQuestions(profile, questions);

  // Only required questions are worth an unasked model call; the panel offers the rest one by one.
  // `knownAnswer` ones are settled by the backend without a draft, so they always go.
  const requiredFieldIds = new Set(
    jobPageData.fields.filter((field) => field.required).map((field) => field.id),
  );
  const toDraft = forModel.filter(
    (question) => question.knownAnswer !== undefined || requiredFieldIds.has(question.fieldId),
  );

  const [tailoredResume, drafted] = await Promise.all([
    deps.backend.tailorResume(profile, jobInfo, signal),
    toDraft.length > 0 ? deps.backend.answerQuestions(profile, jobInfo, toDraft, signal) : [],
  ]);

  // Back into the page's own field order, so the panel's review list reads down the form rather
  // than showing every prepared answer first.
  const answerByFieldId = new Map(
    [...resolved.map(preparedAnswer), ...drafted].map((answer) => [answer.fieldId, answer]),
  );
  const answers = questions
    .map((question) => answerByFieldId.get(question.fieldId))
    .filter((answer): answer is QuestionAnswer => answer !== undefined);

  return {
    status: STEP_STATUS.tailor.succeeded,
    tailoredResume,
    answers,
    // Measured here and checkpointed with the run, so a restored run shows the report for the
    // resume it actually produced.
    coverage: keywordCoverage(tailoredResume, jobInfo, profile),
    failure: null,
    // Reviewable now, so there is nothing to go back to.
    previous: null,
  };
}

/**
 * The Fill Step for an analyzed run. Takes the claim because the identity gates below are only
 * correct where this step places them; {@link AnalyzedRun} encodes the precondition of having a
 * Tailored Resume.
 */
async function fillStep(
  claim: RunClaim<AnalyzedRun>,
  panelProfile: Profile,
  tabId: number,
  deps: PipelineDeps,
): Promise<RunPatch | null> {
  const { run, signal } = claim;
  const { jobPageData, tailoredResume } = run;
  const profile = await currentProfile(deps, panelProfile);

  // Rescan, so we fill what's there now; the run's own detection is the fallback.
  //
  // When the analyzed form already asked for a resume, render it alongside the scan (it's the
  // slowest request here). Its own controller, linked to the step's signal, aborts it if the run is
  // superseded or the fresh scan doesn't need it; the `catch` keeps a dropped render from becoming
  // an unhandled rejection, while a used one still throws through `early`.
  const earlyAbort = new AbortController();
  const abortEarly = () => earlyAbort.abort();
  signal.addEventListener('abort', abortEarly, { once: true });
  if (signal.aborted) abortEarly();
  const early = asksForResume(jobPageData.fields)
    ? deps.backend.renderResumePdf(profile, tailoredResume, earlyAbort.signal)
    : undefined;
  early?.catch(() => {});

  const { frameId, scanned } = await scanForm(tabId, deps).catch((error: unknown) => {
    abortEarly();
    throw error;
  });
  // A later page of the form asks questions the Tailor Step never saw. The Profile may know them.
  // An answer the candidate cleared stays cleared.
  const found = answersFromProfile(profile, answersFor(run).unanswered(scanned ?? [])).filter(
    ({ question }) => !run.answers.some((answer) => labelsMatch(answer.question, question)),
  );
  const answers = [...run.answers, ...found];

  const plan = planFill({ ...run, answers }, scanned, profile);
  const { fields, values, needsResume } = plan;

  // Rendering and filling can outlive a navigation or replacement analysis. Re-check after the
  // awaited scan before either operation can produce an upload or click against the wrong page.
  if (!needsResume) abortEarly();
  if (!(await claim.stillOurs())) {
    abortEarly();
    return null;
  }
  const resume = needsResume
    ? {
        name: resumeFileName(profile.fullName),
        type: 'application/pdf',
        // The one place this step spends model time, and therefore the one worth cancelling: a
        // superseding run aborts it rather than leaving a PDF rendering for a run nothing will use.
        bytes: await (early ?? deps.backend.renderResumePdf(profile, tailoredResume, signal)),
      }
    : undefined;

  // The render has settled (or was never needed); stop listening on the step's signal.
  signal.removeEventListener('abort', abortEarly);

  // PDF rendering is another await, so the run may have been superseded while it was in flight.
  // Keep this adjacent to the irreversible page command; there is no await between the check and
  // it.
  if (!(await claim.stillOurs())) return null;

  // No frame can own an empty command, so sending it would necessarily return `null` and erase the
  // useful distinction between "no form fields" and "a real fill whose response was lost".
  const filled =
    fields.length === 0
      ? { ok: true as const, filledFieldIds: [], resumeAttached: false }
      : await deps.page.fill(tabId, { runId: run.runId, fields, values, resume }, frameId);

  const { unresolvedRequiredFields, filledFieldCount, fillOutcome } = fillReport(
    plan,
    filled,
    resume !== undefined,
  );

  // The re-scan is checkpointed back onto the run so the panel reports what was actually filled —
  // `unresolvedRequiredFields` above is derived from these fields, and the panel lists them.
  return (current) => ({
    status: STEP_STATUS.fill.succeeded,
    unresolvedRequiredFields,
    filledFieldCount,
    fillOutcome,
    jobPageData: { ...jobPageData, fields },
    failure: null,
    // Added to the answers as they are now: the candidate may have edited them during the fill.
    answers: [
      ...current.answers,
      ...found.filter(
        ({ question }) => !current.answers.some((answer) => answer.question === question),
      ),
    ],
    // Without an answer from the page the file may have landed, so it counts as sent. A later page
    // that takes no resume doesn't unsend the one before it.
    sentResume:
      resume && (filled?.resumeAttached ?? true)
        ? { profile: ResumeProfileSchema.parse(profile), tailoredResume }
        : current.sentResume,
  });
}

/**
 * Writes `run`'s snapshot: onto its Application, or as a new one when it has none — or none any
 * more, because the candidate deleted it on the dashboard.
 */
async function writeRecord(
  run: AnalyzedRun,
  stage: 'saved' | 'applied',
  { backend }: PipelineDeps,
): Promise<{ id: string; applicationStage: 'saved' | 'applied' }> {
  // Read fresh at save time; if it can't be read, provenance fields are stored as `null` rather
  // than failing the save.
  const profile = await backend.getProfile().catch(() => null);
  const payload = autofillApplicationPayload(run, profile);
  const reached = run.applicationStage === 'applied' ? 'applied' : stage;

  const id = run.applicationId;
  if (id) {
    try {
      await backend.updateApplication(id, payload);
      if (run.applicationStage === 'saved' && stage === 'applied')
        await backend.setApplicationStage(id, 'applied', 'saved');
      return { id, applicationStage: reached };
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 404)) throw error;
    }
  }
  const created = await backend.saveApplication({ ...payload, stage: reached }, run.saveKey);
  return { id: created.id, applicationStage: reached };
}

/**
 * Saves the current filled snapshot: creates it once, then replaces it on later saves.
 *
 * `stage` is what the save says about the job: `applied` when the candidate says so, `saved` while
 * a submission is unconfirmed. An existing Application only ever moves from `saved` to `applied`.
 *
 * `cancellation: 'none'`: aborting an in-flight write can't tell whether the row landed, so a
 * superseding run lets it finish (its checkpoint is dropped by run identity). The create sends
 * `run.saveKey` as the idempotency key, so a retried first save lands on the same row, edits
 * included; later saves go through `updateApplication`, which is idempotent.
 *
 * Resolves with the Application's id, or `null` when nothing was saved — the run may be gone by
 * then, if the page it was for navigated away.
 */
export async function runSaveApplication(
  tabId: number,
  deps: PipelineDeps = productionDeps,
  expectedRunId?: string,
  onClaimed?: (outcome: ClaimResult) => void,
  stage: 'saved' | 'applied' = 'applied',
): Promise<string | null> {
  let savedId: string | null = null;
  await withRunClaim(
    tabId,
    {
      step: 'save',
      mode: 'transition',
      cancellation: 'none',
      expectedRunId,
      requires: asAnalyzedRun,
      onClaimed,
    },
    async ({ run }) => {
      const written = await writeRecord(run, stage, deps);
      const { id } = written;
      savedId = id;
      // The site may have confirmed the submission while the save was in flight.
      const stageOf = (current: PipelineRunState | null) =>
        current?.applicationId === id && current.applicationStage === 'applied'
          ? 'applied'
          : written.applicationStage;
      const latest = await getPipelineRun(tabId);
      const applicationStage = stageOf(latest?.runId === run.runId ? latest : null);

      // After the write, and only on the path where it succeeded: the badge and the toast are a
      // report of a row that exists. `run.jobInfo` is present because `asAnalyzedRun` narrowed it.
      const { company, roleTitle } = run.jobInfo;
      const recorded = applicationStage === 'applied' ? 'applied' : 'unconfirmed';
      deps.saveNotice?.announce(tabId, { company, roleTitle }, recorded);
      // The candidate said they applied, so there is nothing left to confirm.
      if (applicationStage === 'applied')
        await updateSubmission(tabId, (submission) =>
          submission.runId === run.runId || submission.applicationId === id ? null : submission,
        );

      return (current) => ({
        status: STEP_STATUS.save.succeeded,
        applicationId: id,
        applicationStage: stageOf(current),
        failure: null,
      });
    },
  );
  return savedId;
}

/**
 * Records run `runId`'s job in the `saved` Stage, before anything is tailored for it. The run then
 * applies onto that record. Resolves with whether the job is on file.
 */
export async function runSaveForLater(
  tabId: number,
  runId: string,
  panelProfile: Profile,
  deps: PipelineDeps = productionDeps,
): Promise<boolean> {
  const run = asExtractedRun(await getPipelineRun(tabId));
  if (run?.runId !== runId) return false;
  if (run.applicationId) return true;

  try {
    const { jobInfo } = run;
    const payload = manualApplicationPayload(await currentProfile(deps, panelProfile), {
      jobUrl: run.tabUrl ?? '',
      jobDescription: run.analyzedJobDescription,
      jobInfo,
      company: jobInfo.company,
      roleTitle: jobInfo.roleTitle,
      stage: 'saved',
    });
    const { id } = await deps.backend.saveApplication(
      { ...payload, source: 'autofill' },
      run.saveKey,
    );
    await patchPipelineRun(tabId, runId, { applicationId: id, applicationStage: 'saved' });
    return true;
  } catch (error) {
    console.error(`[djobi] could not save the job for later: ${failureMessage(error)}`);
    return false;
  }
}

/** What a new run takes over from the run it replaces, when both have the same job URL. */
function inheritedFrom(
  replaced: PipelineRunState | null,
  tabUrl: string | null,
): Partial<
  Pick<
    PipelineRunState,
    'applicationId' | 'applicationStage' | 'saveKey' | 'inheritedJob' | 'previous'
  >
> {
  if (!replaced || !isSameJobUrl(replaced.tabUrl, tabUrl)) return {};
  const { applicationId, applicationStage, saveKey, jobInfo } = replaced;
  const inheritedJob = jobInfo
    ? { roleTitle: jobInfo.roleTitle, jobDescription: replaced.analyzedJobDescription }
    : replaced.inheritedJob;

  // A step in flight on it is superseded, so it comes back in the state that step started from.
  const settled = isBusy(replaced.status)
    ? { ...replaced, status: replaced.fillOutcome ? ('filled' as const) : ('review' as const) }
    : replaced;
  const previous = canReview(replaced.status) ? { ...settled, previous: null } : replaced.previous;
  return { applicationId, applicationStage, saveKey, inheritedJob, previous };
}

/**
 * Whether the posting is the one a record was taken over for. An unchanged text is, however the
 * model words the role this time; a changed one is when it still names the same role.
 */
function isInheritedJob(
  job: NonNullable<PipelineRunState['inheritedJob']>,
  jobDescription: string,
  roleTitle: string,
): boolean {
  return (
    job.jobDescription.trim() === jobDescription.trim() || labelsMatch(job.roleTitle, roleTitle)
  );
}

/**
 * The Analysis Step: reads the candidate-reviewed `jobDescription` (the only posting input) into
 * Job Info, for the candidate to judge the fit before anything is written for the job.
 *
 * Unless `force` is set, a posting already applied to ends the run at `duplicate` before any LLM
 * call. The guard lives here because Analyze, Re-analyze and Try again all funnel through this
 * function. A job only saved for later isn't a duplicate: the run carries on with that record.
 *
 * One URL may list several jobs, so a record is kept or picked up only once the role is known, and
 * a run that turns out to be about another job faces the guard after all.
 */
export async function runAnalysis(
  tabId: number,
  tabUrl: string | null,
  jobDescription: string,
  deps: PipelineDeps = productionDeps,
  force = false,
): Promise<void> {
  if (!jobDescription.trim()) return; // nothing to analyze — mirrors the panel's own guard

  await withRunClaim(
    tabId,
    {
      step: 'analysis',
      mode: 'replace',
      cancellation: 'supersede',
      // The only step that mints a run identity; every later completion is scoped to it, so a new
      // Analyze or a navigation supersedes it safely.
      seed: (runId, replaced) => ({
        runId,
        status: STEP_STATUS.analysis.running,
        tabUrl,
        jobPageData: { fields: [] },
        jobDescription,
        analyzedJobDescription: jobDescription,
        jobInfo: null,
        tailoredResume: null,
        answers: [],
        coverage: [],
        unresolvedRequiredFields: [],
        filledFieldCount: 0,
        fillOutcome: null,
        applicationId: null,
        applicationStage: null,
        saveKey: runId,
        inheritedJob: null,
        sentResume: null,
        failure: null,
        duplicateOf: null,
        previous: null,
        ...inheritedFrom(replaced, tabUrl),
      }),
    },
    async ({ run, signal }) => {
      // The run's own Application is not a duplicate of itself.
      let existing =
        force || run.applicationId ? null : await findDuplicate(deps.backend, tabUrl, signal);
      if (existing && existing.stage !== 'saved') {
        return { status: 'duplicate', duplicateOf: existing };
      }
      // The lookup doesn't notice being superseded once its answer is in; no paid work after that.
      if (signal.aborted) return null;

      const jobInfo = await deps.backend.extractJob(jobDescription, signal);
      const analyzed = { status: STEP_STATUS.analysis.succeeded, jobInfo, inheritedJob: null };
      const { inheritedJob } = run;
      const own = { applicationId: null, applicationStage: null, saveKey: run.runId };
      const inherits =
        !inheritedJob || isInheritedJob(inheritedJob, jobDescription, jobInfo.roleTitle);

      if (!inherits && !force) {
        existing = await findDuplicate(deps.backend, tabUrl, signal);
        if (existing && existing.stage !== 'saved') {
          return { ...own, status: 'duplicate', duplicateOf: existing, inheritedJob: null };
        }
      }
      if (existing && labelsMatch(existing.roleTitle, jobInfo.roleTitle)) {
        return { ...analyzed, ...own, applicationId: existing.id, applicationStage: 'saved' };
      }
      return inherits ? analyzed : { ...analyzed, ...own };
    },
  );
}

/** Runs the Tailor Step for an analyzed job. `profile` is the panel's copy, used as a fallback. */
export async function runTailor(
  tabId: number,
  profile: Profile,
  deps: PipelineDeps = productionDeps,
  expectedRunId?: string,
  onClaimed?: (outcome: ClaimResult) => void,
): Promise<void> {
  await withRunClaim(
    tabId,
    {
      step: 'tailor',
      mode: 'transition',
      cancellation: 'supersede',
      expectedRunId,
      requires: asExtractedRun,
      onClaimed,
    },
    async (claim) => {
      // Waits (bounded) for in-flight API-oracle enrichment, so questions carry the API's wording
      // of choices — otherwise drafted answers may match no element at fill time.
      const [jobPageData, stored] = await Promise.all([
        deps.detection.snapshotForRun(tabId),
        currentProfile(deps, profile),
      ]);
      if (claim.signal.aborted || !(await claim.checkpoint({ jobPageData }))) return null;

      return tailorStep(claim, stored, jobPageData, deps);
    },
  );
}

/**
 * Calls off run `runId` while nothing of it is on the page yet: stops the work it is paying for and
 * goes back to what the candidate had before (see `abandonPreparation`).
 */
export async function cancelRun(tabId: number, runId: string): Promise<void> {
  if ((await getPipelineRun(tabId))?.runId !== runId) return;
  if (await abandonPreparation(tabId, runId)) abortLiveSteps(tabId);
}

export async function runFill(
  tabId: number,
  profile: Profile,
  deps: PipelineDeps = productionDeps,
  expectedRunId?: string,
  onClaimed?: (outcome: ClaimResult) => void,
): Promise<void> {
  await withRunClaim(
    tabId,
    {
      step: 'fill',
      mode: 'transition',
      cancellation: 'supersede',
      expectedRunId,
      requires: asAnalyzedRun,
      onClaimed,
    },
    (claim) => fillStep(claim, profile, tabId, deps),
  );
}
