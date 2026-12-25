/**
 * The "Autofill" tab: the Application Pipeline as the candidate sees it — scrape or paste a Job
 * Description, Analyze, judge the fit, tailor, review, Fill, Save.
 *
 * Steps run in `background/applicationPipeline.ts` (so closing the panel doesn't kill a run) and
 * progress arrives through the run. Commands come from `panel/pipelineCommands.ts`; Run Notice
 * wording from `RunNoticeView.tsx`. This module owns command eligibility and the resume preview
 * lifecycle.
 */
import {
  withRememberedAnswer,
  type JobInfo,
  type Profile,
  type TailoredResume,
} from '@djobi/shared';
import { useEffect, useState } from 'react';
import type { BackendClient } from '../lib/backendClient';
import { saveForLater, type JobPageData } from '../lib/messages';
import type { PostingReadOutcome } from '../lib/pageClient';
import { pipelineCommands } from './pipelineCommands';
import {
  canEditRun,
  canFill,
  canSave,
  hasFilled,
  hasUnsavedFill,
  isBusy,
  isPreparing,
} from '../lib/run';
import type { RunNoticeAction } from '../lib/run';
import { CoverageReport } from './CoverageReport';
import { getDetectedPage, subscribeDetectedPage } from '../lib/tabStore/detectedPage';
import { type PipelineStatus } from '../lib/run';
import { DescriptionEditor } from './DescriptionEditor';
import { FitReport } from './FitReport';
import { FormOriginBanner } from './FormOriginBanner';
import { QuestionCards, type QuestionActions } from './QuestionCards';
import { questionPresentation } from './questionPresentation';
import { QuickFill } from './QuickFill';
import { ResumeReview } from './ResumeReview';
import { RunNoticeView } from './RunNoticeView';
import { SubmissionBanner } from './SubmissionBanner';
import type { ActiveRun } from './useActiveRun';
import { useAnswerDrafts } from './useAnswerDrafts';
import { useJobDescription } from './useJobDescription';
import { useResumePreview } from './useResumePreview';

/**
 * `'ready'` (no run yet) or the stored run's status. Bootstrap states belong to the shell; this tab
 * mounts only once a Profile exists.
 */
type AutofillStatus = 'ready' | PipelineStatus;

export function AutofillTab({
  client,
  profile,
  activeRun,
  onRefineAnswer,
  onProfileSaved,
  hidden,
  readPosting,
}: {
  /** The backend seam, handed down by the shell — see `panel/App.tsx`. */
  client: BackendClient;
  profile: Profile;
  /** The run for the page being shown, and the operations on it — see `useActiveRun`. */
  activeRun: ActiveRun;
  /** Hands one drafted answer to the Ask Tab. Offered only for freeform questions — see below. */
  onRefineAnswer: (fieldId: string, question: string, currentAnswer: string) => void;
  /** The Profile as just saved from here, with an answer added to it. */
  onProfileSaved: (profile: Profile) => void;
  /**
   * Injectable for tests; passed through to `panel/useJobDescription.ts`, which owns the scrape.
   */
  readPosting?: ((tabId: number) => Promise<PostingReadOutcome>) | undefined;
  /**
   * Whether another tab is showing. This module owns its footer (outside the scrolling pane), so it
   * hides itself; it stays mounted so an in-flight run survives.
   */
  hidden: boolean;
}) {
  const {
    tabId,
    tabUrl,
    changeToken,
    run,
    status: runStatus,
    review,
    updateAnswer,
    updateTailoredResume,
  } = activeRun;

  const [detectedPage, setDetectedPage] = useState<JobPageData | null>(null);
  const [savingForLater, setSavingForLater] = useState<'idle' | 'saving' | 'failed'>('idle');

  // The Job Description, wherever it currently lives — see `panel/useJobDescription.ts`. Draft
  // versus run, Job Key scoping and the scrape's races are all its business, not this module's.
  const jobDescription = useJobDescription(activeRun, readPosting);
  const commands = pipelineCommands(activeRun, profile, jobDescription);

  const status: AutofillStatus = runStatus ?? 'ready';
  const fillEnabled = canFill(runStatus);
  const saveEnabled = canSave(runStatus);
  const editEnabled = canEditRun(runStatus);
  const showSave = hasUnsavedFill(runStatus);
  const refill = hasFilled(runStatus);
  // The job is known and no resume is written for it yet.
  const beforeReview = status === 'analyzed' || status === 'tailoring' || status === 'tailor-error';
  // From the stored run, not an optimistic status: there is nothing to call off until it is there.
  const cancellable = run !== null && isBusy(run.status) && isPreparing(run.status);
  const { canReview, outcome, notices } = review;
  // Two places, one list. `slot` is the run's own axis — *how it went* versus *this step failed,
  // retry it from here* — so the split is a filter rather than a second reading of `status`.
  const outcomeNotices = notices.filter((notice) => notice.slot === 'outcome');
  const inlineNotices = notices.filter((notice) => notice.slot === 'inline');

  // The run's snapshot wins once analysis has started; before that, the live detection does.
  const jobPageData = run?.jobPageData ?? detectedPage;
  const jobInfo: JobInfo | null = run?.jobInfo ?? null;
  const tailoredResume: TailoredResume | null = run?.tailoredResume ?? null;
  const coverage = run?.coverage ?? [];
  // What to show about this run's questions — a pure derivation from `run` and the live detection,
  // with nothing about rendering in it. See `questionPresentation.ts`.
  const { cards, willStayBlank } = questionPresentation(run, detectedPage, outcome);
  const blankRequired = willStayBlank.filter((card) => card.required);
  const draftable = willStayBlank.filter((card) => !card.screening);
  const drafts = useAnswerDrafts(client, profile, activeRun);

  // The Tailored Resume preview, and the blob-URL lifecycle that comes with it.
  const resumePreview = useResumePreview(client, profile, tailoredResume);

  // Detection and previews are page-scoped; the Job Description survives same-job navigation and
  // handles its own reset (`panel/useJobDescription.ts`).
  useEffect(() => {
    if (tabId === null) return;
    const activeTabId = tabId;

    setSavingForLater('idle');
    setDetectedPage(null);
    // A blob URL means nothing on a different page.
    resumePreview.clear();

    // Opportunistic: the paste-and-Analyze screen never waits on detection.
    let current = true;
    function refreshDetectedPage() {
      void getDetectedPage(activeTabId).then((data) => {
        if (current) setDetectedPage(data);
      });
    }

    refreshDetectedPage();
    // The content script re-reports as the form mounts, and an API-oracle enrichment lands
    // separately. The store owns which shared-record writes affect this projection.
    const unsubscribe = subscribeDetectedPage(activeTabId, refreshDetectedPage);
    return () => {
      current = false;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- route identity is the reset signal
  }, [tabId, tabUrl, changeToken]);

  function handleAnalyze(force = false) {
    // Drop the old preview only if analysis actually started — Re-analyze can be pressed with an
    // empty description, and the old render shouldn't be lost for nothing.
    if (commands.analyze(force)) resumePreview.clear();
  }

  function handleFill() {
    if (!jobPageData || !jobInfo || !tailoredResume) return;
    commands.fill();
  }

  function handleResumeReviewChange(next: TailoredResume) {
    if (!run) return;
    updateTailoredResume(run.runId, next);
    // The preview no longer matches what Fill will attach; drop back to the preview button.
    resumePreview.clear();
  }

  function handleSaveForLater() {
    if (tabId === null || !run) return;
    setSavingForLater('saving');
    void saveForLater({ type: 'SAVE_FOR_LATER', tabId, runId: run.runId, profile }).then(
      ({ saved }) => setSavingForLater(saved ? 'idle' : 'failed'),
    );
  }

  const questionActions: QuestionActions = {
    onChange: ({ fieldId, question }, answer) => {
      if (run) updateAnswer(run.runId, { fieldId, question, answer });
    },
    onDraft: drafts.draft,
    onRefine: ({ fieldId, question, answer }) => onRefineAnswer(fieldId, question, answer),
    onRemember: async ({ question, answer }) => {
      try {
        // Onto the Profile as stored now, which may have been edited since the panel loaded it.
        const stored = await client.getProfile();
        if (!stored) return false;
        onProfileSaved(await client.saveProfile(withRememberedAnswer(stored, question, answer)));
        return true;
      } catch {
        return false;
      }
    },
  };

  function handleSaveApplication() {
    if (!saveEnabled) return;
    commands.save();
  }

  /** The retries and the duplicate override, named by `reviewOf` and performed here. */
  function runNoticeAction(action: RunNoticeAction): void {
    switch (action) {
      case 'analyze-anyway':
        return handleAnalyze(true);
      case 'retry-analysis':
        return handleAnalyze();
      case 'retry-tailor':
        return commands.tailor();
      case 'retry-fill':
        return handleFill();
      case 'retry-save':
        return handleSaveApplication();
    }
  }

  // Remounted per page, so one page's result never shows on another.
  const quickFillControl = tabId !== null && detectedPage && (
    <QuickFill key={`${tabId}:${changeToken}`} tabId={tabId} profile={profile} />
  );

  return (
    <>
      <div className="panel-body" hidden={hidden}>
        {tabId !== null && <SubmissionBanner tabId={tabId} />}
        {tabId !== null && <FormOriginBanner key={`${tabId}:${changeToken}`} tabId={tabId} />}

        {status === 'ready' && (
          <div className="review">
            <div className="review-header">
              <span className="eyebrow">
                {jobPageData ? 'Job page detected' : 'No form detected yet'}
              </span>
              <h2>Ready to analyze</h2>
            </div>
            <p className="hint">
              {jobPageData
                ? 'Pull the job description off this page or paste it in, give it a read, then analyze it against the form djobi found.'
                : 'Pull the job description off this page or paste it in. djobi holds on to it if this job opens its form on another page.'}
            </p>
            <label className="field-label" htmlFor="job-description">
              Job description
            </label>
            <textarea
              id="job-description"
              className="page-text-input"
              placeholder="Paste the job description here…"
              value={jobDescription.text}
              onChange={(e) => jobDescription.edit(e.target.value)}
            />
            <button
              type="button"
              className="btn-secondary"
              onClick={jobDescription.scrape}
              disabled={!jobDescription.canScrape}
            >
              {jobDescription.scrapeStatus.kind === 'loading'
                ? 'Extracting job posting…'
                : 'Extract job posting'}
            </button>
            {jobDescription.scrapeStatus.kind === 'success' && (
              <p className="scrape-feedback" role="status">
                Got the posting. Give it a read, edit if needed, then analyze.
              </p>
            )}
            {jobDescription.scrapeStatus.kind === 'idle' && jobDescription.source === 'scraped' && (
              <p className="scrape-feedback" role="status">
                Still using the posting djobi pulled earlier for this job.
              </p>
            )}
            {jobDescription.scrapeStatus.kind === 'error' && (
              <div className="inline-error" role="alert">
                <p>
                  {jobDescription.scrapeStatus.reason === 'unavailable'
                    ? "djobi couldn't read this page. Reload it to reconnect, or paste the job description in yourself."
                    : "Couldn't find a job description on this page worth trusting. Paste it in instead."}
                </p>
              </div>
            )}
            {jobDescription.text.trim() && !jobDescription.analysisUrl && (
              <p className="hint">
                Analyze works on job postings opened from a web page (http or https). Open the
                posting's link in this tab to continue.
              </p>
            )}
            <button
              type="button"
              className="btn-primary"
              onClick={() => handleAnalyze()}
              disabled={!jobDescription.text.trim() || !jobDescription.analysisUrl}
            >
              Analyze
            </button>
            {quickFillControl}
          </div>
        )}

        {(status === 'analyzing' || status === 'tailoring') && (
          <div className="state" role="status" aria-live="polite">
            <span className="spinner" />
            <p>
              {status === 'analyzing'
                ? 'Analyzing job posting…'
                : 'Tailoring your resume and drafting answers…'}
            </p>
            {cancellable && (
              <button type="button" className="btn-secondary" onClick={commands.cancel}>
                Cancel
              </button>
            )}
          </div>
        )}

        {/* Everything this run has to say about how it went, in `reviewOf`'s order. Above the review
            and not below it: the review is long, and a result the user has to scroll past it to
            find is a result they won't see. */}
        {outcomeNotices.map((notice) => (
          <RunNoticeView key={notice.kind} notice={notice} onAction={runNoticeAction} />
        ))}

        {(status === 'duplicate' || status === 'analyze-error') && (
          <DescriptionEditor
            jobDescription={jobDescription}
            editable
            onAnalyze={() => handleAnalyze()}
          />
        )}

        {beforeReview && jobInfo && (
          <div className="review">
            <div className="review-header">
              <span className="eyebrow">{jobInfo.company}</span>
              <h2>
                {jobInfo.roleTitle} at {jobInfo.company}
              </h2>
              {jobInfo.location && <p className="hint">{jobInfo.location}</p>}
            </div>
            <FitReport jobInfo={jobInfo} profile={profile} />
            <DescriptionEditor
              jobDescription={jobDescription}
              editable={editEnabled && status !== 'tailoring'}
              onAnalyze={() => handleAnalyze()}
            />
            {status !== 'tailoring' && quickFillControl}
          </div>
        )}

        {canReview && jobInfo && tailoredResume && jobPageData && (
          <div className="review">
            <div className="review-header">
              <span className="eyebrow">{jobInfo.company}</span>
              <h2>
                {jobInfo.roleTitle} at {jobInfo.company}
              </h2>
            </div>

            {willStayBlank.length > 0 && (
              <div className="inline-error inline-warning" role="status">
                <div className="inline-error-body">
                  {blankRequired.length > 0 ? (
                    <>
                      <p>
                        {blankRequired.length} required question
                        {blankRequired.length === 1 ? '' : 's'} won't be filled:
                      </p>
                      <ul className="unresolved-fields">
                        {blankRequired.map((card) => (
                          <li key={card.key}>{card.question}</li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>
                      {willStayBlank.length} optional question
                      {willStayBlank.length === 1 ? '' : 's'} won't be filled.
                    </p>
                  )}
                  <p>
                    Answer below{draftable.length > 0 ? ', or have djobi draft what it can' : ''}.
                  </p>
                </div>
                {draftable.length > 0 && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!editEnabled || drafts.drafting.size > 0}
                    onClick={() => drafts.draft(draftable)}
                  >
                    {drafts.drafting.size > 0 ? 'Drafting…' : 'Draft answers'}
                  </button>
                )}
              </div>
            )}

            <DescriptionEditor
              jobDescription={jobDescription}
              editable={editEnabled}
              onAnalyze={() => handleAnalyze()}
            />

            <div className="resume-preview">
              <div className="resume-preview-head">
                <span className="eyebrow">Tailored resume</span>
                <button
                  type="button"
                  className="btn-secondary resume-preview-toggle"
                  onClick={resumePreview.show}
                  disabled={resumePreview.state.kind === 'loading'}
                >
                  {resumePreview.state.kind === 'loading'
                    ? 'Rendering…'
                    : 'Preview tailored resume'}
                </button>
              </div>
              <div className="inline-error inline-warning" role="note">
                <div className="inline-error-body">
                  <p>
                    <strong>Read your tailored resume before you fill the form.</strong> Check every
                    bullet, and change anything that doesn't sound like your actual experience.
                  </p>
                </div>
              </div>
              {resumePreview.state.kind === 'error' && (
                <p className="preview-error" role="alert">
                  Couldn't build the preview. Try again.
                </p>
              )}
              {resumePreview.state.kind === 'ready' && (
                <iframe
                  className="resume-preview-frame"
                  src={resumePreview.state.url}
                  title="Tailored resume"
                />
              )}
            </div>

            {tailoredResume && (
              <ResumeReview
                tailoredResume={tailoredResume}
                profile={profile}
                editable={editEnabled}
                onChange={handleResumeReviewChange}
              />
            )}

            <CoverageReport coverage={coverage} />

            <QuestionCards
              cards={cards}
              profile={profile}
              editable={editEnabled}
              drafting={drafts.drafting}
              actions={questionActions}
            />
            {drafts.error && (
              <p className="preview-error" role="alert">
                Couldn't draft that: {drafts.error}
              </p>
            )}

            {/* This step failed — retry it from beside the answers it would have you re-fill. */}
            {inlineNotices.map((notice) => (
              <RunNoticeView key={notice.kind} notice={notice} onAction={runNoticeAction} />
            ))}
          </div>
        )}
      </div>

      {!hidden && beforeReview && status !== 'tailoring' && (
        <footer className="panel-footer">
          {savingForLater === 'failed' && (
            <p className="preview-error" role="alert">
              Couldn't save this job. Try again.
            </p>
          )}
          {run?.applicationId ? (
            run.applicationStage === 'saved' && (
              <p className="hint" role="status">
                Saved for later. It's in your applications.
              </p>
            )
          ) : (
            <button
              type="button"
              className="btn-secondary"
              onClick={handleSaveForLater}
              disabled={savingForLater === 'saving'}
            >
              {savingForLater === 'saving' ? 'Saving…' : 'Save for later'}
            </button>
          )}
          {status === 'analyzed' && (
            <button type="button" className="btn-primary" onClick={commands.tailor}>
              Tailor resume and draft answers
            </button>
          )}
        </footer>
      )}

      {!hidden && canReview && jobInfo && tailoredResume && (
        <footer className="panel-footer">
          {/*
            Save sits above Fill once the form has been filled, because from that point on it is the
            step the candidate is actually on: Fill has already happened, and the button below it
            reads "Fill form again" — a repeat, not the way forward. Ordering the repeat first put
            the recovery action where the next action belongs.
          */}
          {showSave && (
            <button
              type="button"
              className="btn-secondary"
              onClick={handleSaveApplication}
              disabled={!saveEnabled}
            >
              {status === 'saving' && <span className="spinner" />}
              {status === 'saving' ? 'Saving…' : 'Save application'}
            </button>
          )}
          <button
            type="button"
            className="btn-primary"
            onClick={handleFill}
            disabled={!fillEnabled}
          >
            {status === 'filling' && <span className="spinner" />}
            {refill ? 'Fill form again' : 'Fill form'}
          </button>
        </footer>
      )}
    </>
  );
}
