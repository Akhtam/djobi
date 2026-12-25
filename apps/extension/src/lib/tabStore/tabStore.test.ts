import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeChrome } from '../fakeChrome';
import {
  approveFormOrigin,
  enrichDetectedFields,
  getBlockedFormOrigin,
  getDetectedFrame,
  getDetectedPage,
  reportDetectedPage,
} from './detectedPage';
import { getJobContext, setJobContext } from './jobContext';
import {
  clearTabState,
  handleDocumentReplaced,
  handleTabNavigation,
  registerTabStateCleanup,
} from './lifecycle';
import { asAnalyzedRun } from '../run';
import {
  applyPanelEdit,
  getPipelineRun,
  patchPipelineRun,
  recoverInterruptedPipelineRuns,
  setPipelineRun,
  subscribePipelineRun,
  transitionPipelineRun,
  type PipelineRunChange,
} from './pipelineRun';
import { seedLegacyTabState } from './testing';
import { pipelineRunFixture } from '../testFixtures';

const run = pipelineRunFixture();

const PAGE = 'https://careers.acme.com/jobs/1';
const ATS_FRAME = 'https://job-boards.greenhouse.io/embed/job_app?for=acme';
const OTHER_SITE = 'https://ads.example.net';

function textField(id: string) {
  return {
    id,
    label: id,
    inputType: 'text',
    selector: `#${id}`,
    category: 'unknown' as const,
    required: false,
    elementRole: 'native' as const,
  };
}

/** The shared in-memory `chrome.storage.session`, plus the `chrome.tabs.onRemoved` cleanup hooks into. */
function stubChrome() {
  const { closeTab, navigate, replaceDocument } = fakeChrome();
  return {
    fireTabRemoved: closeTab,
    fireTabUpdated: navigate,
    fireDocumentReplaced: replaceDocument,
  };
}

describe('tabStore', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  describe('detected pages', () => {
    it('returns null for a tab nothing has reported for', async () => {
      stubChrome();

      expect(await getDetectedPage(999)).toBeNull();
    });

    it('returns the reported page for a tab', async () => {
      stubChrome();

      await reportDetectedPage(1, 0, { fields: [] });

      expect(await getDetectedPage(1)).toEqual({ fields: [] });
    });

    it("prefers the frame that detected the most fields, so an ATS iframe's real form isn't shadowed by a stray file input on the host page", async () => {
      stubChrome();

      // Host page (main frame) sees one stray input; the embedded ATS iframe holds the real form.
      await reportDetectedPage(1, 0, { fields: [textField('stray')] });
      await reportDetectedPage(
        1,
        4,
        { fields: [textField('first_name'), textField('email'), textField('phone')] },
        PAGE,
        ATS_FRAME,
      );

      // The iframe's three fields beat the host page's one stray input.
      expect((await getDetectedPage(1))?.fields).toHaveLength(3);
    });

    it('keeps frames independent, so a later report from one frame does not erase another', async () => {
      stubChrome();

      await reportDetectedPage(1, 4, { fields: [textField('a'), textField('b')] }, PAGE, ATS_FRAME);
      await reportDetectedPage(1, 0, { fields: [] });

      expect((await getDetectedPage(1))?.fields).toHaveLength(2);
    });

    describe('a form embedded from an unrelated site', () => {
      const larger = { fields: [textField('a'), textField('b'), textField('c')] };
      const reportForeignForm = () =>
        reportDetectedPage(1, 5, larger, PAGE, `${OTHER_SITE}/form?x=1`);

      it("never beats the page's own form, however many fields it has", async () => {
        stubChrome();
        await reportDetectedPage(1, 0, { fields: [textField('email')] }, PAGE, PAGE);
        await reportForeignForm();

        expect(await getDetectedFrame(1)).toMatchObject({ frameId: 0 });
        expect(await getBlockedFormOrigin(1)).toBeNull();
      });

      it('is offered for approval when it is the only form, and used only once approved', async () => {
        stubChrome();
        await reportForeignForm();
        expect(await getDetectedFrame(1)).toBeNull();
        expect(await getBlockedFormOrigin(1)).toBe(OTHER_SITE);

        await approveFormOrigin(1, OTHER_SITE);

        expect(await getDetectedFrame(1)).toMatchObject({ frameId: 5 });
        expect(await getBlockedFormOrigin(1)).toBeNull();
      });

      it('cannot be approved under an origin the page does not hold', async () => {
        stubChrome();
        await reportForeignForm();

        await approveFormOrigin(1, 'https://elsewhere.example.net');

        expect(await getDetectedFrame(1)).toBeNull();
      });

      it('keeps its approval across routes of the same job, and loses it on another job', async () => {
        stubChrome();
        await reportForeignForm();
        await approveFormOrigin(1, OTHER_SITE);

        await handleTabNavigation(1, `${PAGE}#apply`);
        expect(await getDetectedFrame(1)).toMatchObject({ frameId: 5 });

        await handleTabNavigation(1, 'https://careers.acme.com/jobs/2');
        await reportDetectedPage(1, 5, larger, 'https://careers.acme.com/jobs/2', OTHER_SITE);
        expect(await getDetectedFrame(1)).toBeNull();
      });
    });

    it('applies an API-oracle enrichment to the frame it was fetched for', async () => {
      stubChrome();
      const reportedAt = await reportDetectedPage(1, 0, {
        fields: [textField('a')],
      });

      await enrichDetectedFields(1, 0, reportedAt, [textField('a'), textField('enriched')]);

      expect((await getDetectedPage(1))?.fields.map((f) => f.id)).toEqual(['a', 'enriched']);
    });

    it('drops a stale enrichment whose frame has been re-reported since — a slow API response for a page we navigated away from must not overwrite fresher detection', async () => {
      stubChrome();
      const staleReportedAt = await reportDetectedPage(1, 0, {
        fields: [textField('old')],
      });
      await reportDetectedPage(1, 0, { fields: [textField('new')] });

      await enrichDetectedFields(1, 0, staleReportedAt, [textField('enriched-from-old-posting')]);

      expect((await getDetectedPage(1))?.fields.map((f) => f.id)).toEqual(['new']);
    });

    it('writes nothing when the oracle enriched nothing, so a report costs one storage event', async () => {
      // The usual case: no oracle recognizes the URL, or the fetch failed, and the fields come back
      // exactly as they went in. Every write to this key is an event each panel subscriber has to
      // interpret, and doing it twice per report for no change is what made the panel's optimistic
      // status so easy to knock over.
      stubChrome();
      const fields = [textField('a')];
      const reportedAt = await reportDetectedPage(1, 0, { fields });

      let writes = 0;
      chrome.storage.onChanged.addListener(() => {
        writes += 1;
      });
      await enrichDetectedFields(1, 0, reportedAt, [textField('a')]);

      expect(writes).toBe(0);
      expect((await getDetectedPage(1))?.fields.map((f) => f.id)).toEqual(['a']);
    });
  });

  describe('pipeline run', () => {
    it('returns null for a tab with no run', async () => {
      stubChrome();

      expect(await getPipelineRun(999)).toBeNull();
    });

    it('round-trips a run', async () => {
      stubChrome();

      await setPipelineRun(1, run);

      expect(await getPipelineRun(1)).toEqual(run);
    });

    it("keeps different tabs' runs independent", async () => {
      stubChrome();

      await setPipelineRun(1, run);
      await setPipelineRun(2, { ...run, status: 'filled' });

      expect(await getPipelineRun(1)).toEqual(run);
      expect(await getPipelineRun(2)).toMatchObject({ status: 'filled' });
    });

    it('merges a patch onto an existing run', async () => {
      stubChrome();
      await setPipelineRun(1, run);

      expect(await patchPipelineRun(1, run.runId, { status: 'filled' })).toBe(true);

      expect(await getPipelineRun(1)).toEqual({ ...run, status: 'filled' });
    });

    it('does nothing when patching a tab with no run', async () => {
      stubChrome();

      expect(await patchPipelineRun(1, run.runId, { status: 'filled' })).toBe(false);

      expect(await getPipelineRun(1)).toBeNull();
    });

    it('does nothing when patching a different run', async () => {
      stubChrome();
      await setPipelineRun(1, run);

      expect(await patchPipelineRun(1, 'superseded-run', { status: 'filled' })).toBe(false);

      expect(await getPipelineRun(1)).toEqual(run);
    });

    describe('applyPanelEdit', () => {
      it('writes an edit against an editable run', async () => {
        stubChrome();
        await setPipelineRun(1, { ...run, status: 'review' });

        const result = await applyPanelEdit(1, run.runId, {
          answers: [],
          jobDescription: 'Edited by the panel',
        });

        expect(result).toEqual({
          applied: true,
          run: { ...run, status: 'review', answers: [], jobDescription: 'Edited by the panel' },
        });
        expect(await getPipelineRun(1)).toMatchObject({ jobDescription: 'Edited by the panel' });
      });

      it('refuses an edit while a save is in flight, and writes nothing', async () => {
        stubChrome();
        await setPipelineRun(1, { ...run, status: 'saving' });

        const result = await applyPanelEdit(1, run.runId, {
          answers: [],
          jobDescription: 'Too late.',
        });

        expect(result).toEqual({ applied: false, run: null });
        expect(await getPipelineRun(1)).toMatchObject({ status: 'saving' });
      });

      it('refuses an edit meant for a run this tab no longer holds', async () => {
        stubChrome();
        await setPipelineRun(1, { ...run, status: 'review' });

        const result = await applyPanelEdit(1, 'superseded-run', {
          answers: [],
          jobDescription: 'Wrong run.',
        });

        expect(result).toEqual({ applied: false, run: null });
        expect(await getPipelineRun(1)).toEqual({ ...run, status: 'review' });
      });

      it('refuses an edit against a tab with no run', async () => {
        stubChrome();

        const result = await applyPanelEdit(1, run.runId, {
          answers: [],
          jobDescription: 'Nothing to edit.',
        });

        expect(result).toEqual({ applied: false, run: null });
      });

      it('takes a recorded run back to filled when the edit actually changes it', async () => {
        stubChrome();
        await setPipelineRun(1, { ...run, status: 'saved' });

        const result = await applyPanelEdit(1, run.runId, {
          answers: [],
          jobDescription: 'Edited after saving.',
        });

        expect(result.run).toMatchObject({ status: 'filled' });
        expect(await getPipelineRun(1)).toMatchObject({ status: 'filled' });
      });

      it('leaves a recorded run alone when the edit reproduces what is already stored', async () => {
        // A no-op resend (an undo, or a duplicate send) must not demote a `saved` run.
        stubChrome();
        await setPipelineRun(1, { ...run, status: 'saved' });

        const result = await applyPanelEdit(1, run.runId, {
          answers: run.answers,
          jobDescription: run.jobDescription,
        });

        expect(result.run).toMatchObject({ status: 'saved' });
        expect(await getPipelineRun(1)).toMatchObject({ status: 'saved' });
      });

      it('leaves the stored resume untouched when tailoredResume is omitted', async () => {
        stubChrome();
        await setPipelineRun(1, { ...run, status: 'review' });

        await applyPanelEdit(1, run.runId, { answers: [], jobDescription: 'Edited.' });

        expect(await getPipelineRun(1)).toMatchObject({ tailoredResume: run.tailoredResume });
      });
    });

    it('lets only one concurrent operation claim an allowed status', async () => {
      stubChrome();
      await setPipelineRun(1, { ...run, status: 'review' });

      const [first, second] = await Promise.all([
        transitionPipelineRun(1, ['review'], { status: 'filling' }),
        transitionPipelineRun(1, ['review'], { status: 'filling' }),
      ]);

      expect([first, second].filter(Boolean)).toHaveLength(1);
      expect(await getPipelineRun(1)).toMatchObject({ status: 'filling' });
    });

    it('stores a run and a detected page side by side, without either clobbering the other', async () => {
      stubChrome();

      await reportDetectedPage(1, 0, { fields: [textField('email')] });
      await setPipelineRun(1, run);

      expect((await getDetectedPage(1))?.fields).toHaveLength(1);
      expect(await getPipelineRun(1)).toEqual(run);
    });

    it('classifies shared-record writes at the run subscription seam', async () => {
      stubChrome();
      await setPipelineRun(1, run);
      const changes: PipelineRunChange[] = [];
      const unsubscribe = subscribePipelineRun(1, (change) => changes.push(change));

      await reportDetectedPage(1, 0, { fields: [] });
      await patchPipelineRun(1, run.runId, { jobDescription: 'Edited by the panel' });
      await patchPipelineRun(1, run.runId, { status: 'filling' });

      expect(changes).toEqual([
        expect.objectContaining({
          previous: run,
          current: run,
          progressMoved: false,
          pageStateMoved: true,
        }),
        expect.objectContaining({ progressMoved: false, pageStateMoved: false }),
        expect.objectContaining({ progressMoved: true, pageStateMoved: false }),
      ]);
      unsubscribe();
    });

    it('does not classify a tailoredResume-only patch as background progress', async () => {
      // tailoredResume is panel-writable (see lib/run/state.ts's PANEL_EDITABLE_FIELDS) — a
      // candidate editing the resume mid-fill must not read as the background's own progress and
      // stand `panel/runView.ts`'s optimistic status down.
      stubChrome();
      await setPipelineRun(1, run);
      const changes: PipelineRunChange[] = [];
      const unsubscribe = subscribePipelineRun(1, (change) => changes.push(change));

      await patchPipelineRun(1, run.runId, {
        tailoredResume: { skills: ['Rust'], workExperience: [] },
      });

      expect(changes).toEqual([expect.objectContaining({ progressMoved: false })]);
      unsubscribe();
    });

    it('recovers operations abandoned by an earlier service-worker instance without touching idle runs', async () => {
      stubChrome();
      await setPipelineRun(1, { ...run, status: 'analyzing', jobInfo: null, tailoredResume: null });
      await setPipelineRun(2, { ...run, runId: 'run-2', status: 'filling' });
      await setPipelineRun(3, { ...run, runId: 'run-3', status: 'saving' });
      await setPipelineRun(4, { ...run, runId: 'run-4', status: 'review' });

      await recoverInterruptedPipelineRuns();

      expect(await getPipelineRun(1)).toMatchObject({
        status: 'analyze-error',
        failure: {
          step: 'analysis',
          kind: 'temporary',
        },
      });
      expect(await getPipelineRun(2)).toMatchObject({
        status: 'fill-error',
        failure: {
          step: 'fill',
          kind: 'temporary',
        },
      });
      expect(await getPipelineRun(3)).toMatchObject({
        status: 'save-error',
        failure: {
          step: 'save',
          kind: 'temporary',
        },
      });
      expect(await getPipelineRun(4)).toEqual({ ...run, runId: 'run-4', status: 'review' });
    });
  });

  /**
   * `chrome.storage.session` outlives an extension reload, so an entry can have been written by a
   * different build than the one reading it. These pin the parse that makes that survivable.
   */
  describe('surviving a version skew across an extension reload', () => {
    /** Seeds the persisted shape from an older build, bypassing this build's writers. */
    async function seedRaw(tabId: number, entry: unknown) {
      await seedLegacyTabState(tabId, entry);
    }

    it('applies schema defaults to a field written before `required` and `elementRole` existed', async () => {
      stubChrome();
      await seedRaw(7, {
        frames: {
          '0': {
            revision: 1,
            data: {
              fields: [
                {
                  id: 'f1',
                  label: 'Email',
                  inputType: 'email',
                  selector: '#f1',
                  category: 'email',
                },
              ],
            },
          },
        },
        run: null,
      });

      expect((await getDetectedPage(7))?.fields[0]).toMatchObject({
        id: 'f1',
        required: false,
        elementRole: 'native',
      });
    });

    it('drops a field that no longer fits the schema, keeping the rest of the form', async () => {
      stubChrome();
      await seedRaw(7, {
        frames: {
          '0': {
            revision: 1,
            data: {
              fields: [
                { id: 'stale', category: 'a-category-this-build-does-not-have' },
                {
                  id: 'f2',
                  label: 'Email',
                  inputType: 'email',
                  selector: '#f2',
                  category: 'email',
                },
              ],
            },
          },
        },
        run: null,
      });

      expect((await getDetectedPage(7))?.fields.map((f) => f.id)).toEqual(['f2']);
    });

    it('tolerates an entry whose frames key is missing entirely', async () => {
      stubChrome();
      await seedRaw(7, { run: null });

      expect(await getDetectedPage(7)).toBeNull();
    });

    it('conservatively marks a completed run from before fill outcomes were persisted as unverified', async () => {
      stubChrome();
      const { fillOutcome: _fillOutcome, ...legacyRun } = run;
      await seedRaw(7, { frames: {}, run: { ...legacyRun, status: 'filled' } });

      expect(await getPipelineRun(7)).toMatchObject({
        status: 'filled',
        fillOutcome: 'unverified',
      });
    });

    /**
     * The other half of that rule. `unverified` is a statement about a fill that happened, so a
     * legacy run that never reached one must not carry it — the panel would report an unverified
     * fill on a run still waiting to be filled.
     */
    it('leaves a legacy run that never filled without an outcome at all', async () => {
      stubChrome();
      const { fillOutcome: _fillOutcome, ...legacyRun } = run;
      await seedRaw(7, { frames: {}, run: { ...legacyRun, status: 'review' } });

      expect(await getPipelineRun(7)).toMatchObject({ status: 'review', fillOutcome: null });
    });

    it('normalizes a legacy message-only failure without retaining its raw detail', async () => {
      stubChrome();
      await seedRaw(7, {
        frames: {},
        run: {
          ...run,
          status: 'analyze-error',
          failure: {
            step: 'analysis',
            message: 'provider internals that must not reach the panel',
          },
        },
      });

      expect(await getPipelineRun(7)).toMatchObject({
        failure: { step: 'analysis', kind: 'unknown' },
      });
      expect((await getPipelineRun(7))?.failure).not.toHaveProperty('message');
    });
  });

  describe('asAnalyzedRun', () => {
    it('narrows a run whose Analysis Step has completed', () => {
      expect(asAnalyzedRun(run)).toBe(run);
    });

    it('rejects a run still missing its Analysis Step results', () => {
      expect(asAnalyzedRun(null)).toBeNull();
      expect(asAnalyzedRun({ ...run, jobInfo: null })).toBeNull();
      expect(asAnalyzedRun({ ...run, tailoredResume: null })).toBeNull();
    });
  });

  it('clears everything for a tab at once', async () => {
    stubChrome();
    await reportDetectedPage(1, 0, { fields: [] });
    await setJobContext(1, run.tabUrl!, run.jobDescription, 'scraped');
    await setPipelineRun(1, run);

    await clearTabState(1);

    expect(await getDetectedPage(1)).toBeNull();
    expect(await getJobContext(1)).toBeNull();
    expect(await getPipelineRun(1)).toBeNull();
  });

  it("clears a tab's state when the tab closes, once cleanup is registered — the old in-memory store leaked an entry per tab visited", async () => {
    const { fireTabRemoved } = stubChrome();
    registerTabStateCleanup();
    await setPipelineRun(1, run);

    fireTabRemoved(1);
    await Promise.resolve();

    expect(await getPipelineRun(1)).toBeNull();
  });

  it('clears frames and a review run when the same tab navigates to a new URL', async () => {
    const { fireTabUpdated } = stubChrome();
    registerTabStateCleanup();
    await reportDetectedPage(1, 0, { fields: [textField('email')] });
    await setPipelineRun(1, run);

    fireTabUpdated(1, 'https://example.com/another-job');
    await vi.waitFor(async () => expect(await getPipelineRun(1)).toBeNull());

    expect(await getDetectedPage(1)).toBeNull();
  });

  it('retains the Job Description and run while Ashby moves the same job to /application', async () => {
    const { fireTabUpdated } = stubChrome();
    registerTabStateCleanup();
    const overviewUrl = 'https://jobs.ashbyhq.com/acme/job-id';
    await reportDetectedPage(1, 0, { fields: [textField('overview-field')] });
    await setJobContext(1, overviewUrl, 'Retained Ashby description', 'scraped');
    await setPipelineRun(1, { ...run, tabUrl: overviewUrl });

    fireTabUpdated(1, `${overviewUrl}/application`);
    await vi.waitFor(async () => expect(await getDetectedPage(1)).toBeNull());

    expect(await getJobContext(1)).toMatchObject({
      sourceUrl: overviewUrl,
      jobDescription: 'Retained Ashby description',
    });
    expect(await getPipelineRun(1)).toMatchObject({ tabUrl: overviewUrl });
  });

  /**
   * Clearing the editor removes the context rather than storing an empty draft. An empty one would
   * be restored over whatever the candidate does next — the panel reads a stored draft back on
   * mount — so "I deleted this" would come back as "I have a blank draft for this job".
   */
  it('removes a retained draft when the candidate empties the editor', async () => {
    stubChrome();
    const url = 'https://jobs.ashbyhq.com/acme/job-1';
    await setJobContext(1, url, 'A description worth keeping', 'scraped');

    await setJobContext(1, url, '   ', 'manual');

    expect(await getJobContext(1)).toBeNull();
  });

  /**
   * A URL with no posting identity cannot scope a draft to a job, and storing one under a key that
   * doesn't identify anything would restore it onto an unrelated page.
   */
  it('stores nothing for a URL no Job Key can be derived from', async () => {
    stubChrome();

    await setJobContext(1, 'not-a-url', 'A description', 'manual');

    expect(await getJobContext(1)).toBeNull();
  });

  it('clears a retained draft when navigation identifies a different job', async () => {
    const { fireTabUpdated } = stubChrome();
    registerTabStateCleanup();
    await setJobContext(1, 'https://jobs.ashbyhq.com/acme/job-1', 'Job one', 'scraped');

    fireTabUpdated(1, 'https://jobs.ashbyhq.com/acme/job-2');
    await vi.waitFor(async () => expect(await getJobContext(1)).toBeNull());
  });

  /**
   * A route change moves the URL without replacing the page, and the content script has nothing new
   * to say about a form that didn't change. Dropping it left Analyze with no questions.
   */
  describe('what survives a navigation', () => {
    const JOB = 'https://boards.greenhouse.io/acme/jobs/1';
    const OTHER_JOB = 'https://boards.greenhouse.io/acme/jobs/2';
    const fieldIds = async (tabId = 1) => (await getDetectedPage(tabId))?.fields.map((f) => f.id);

    it.each([`${JOB}#app`, `${JOB}?gh_src=ad`])(
      'keeps the detected form when the same job moves to %s',
      async (nextUrl) => {
        stubChrome();
        await reportDetectedPage(1, 0, { fields: [textField('why')] }, JOB);

        await handleTabNavigation(1, nextUrl);

        expect(await fieldIds()).toEqual(['why']);
      },
    );

    it('drops the form, run and draft together when the tab moves to a different job', async () => {
      stubChrome();
      await reportDetectedPage(1, 0, { fields: [textField('why')] }, JOB);
      await setJobContext(1, JOB, 'Job one', 'scraped');
      await setPipelineRun(1, { ...run, tabUrl: JOB });

      await handleTabNavigation(1, OTHER_JOB);

      expect(await getDetectedPage(1)).toBeNull();
      expect(await getJobContext(1)).toBeNull();
      expect(await getPipelineRun(1)).toBeNull();
    });

    it('keeps a form already reported for the new job when the URL event arrives after it', async () => {
      stubChrome();
      await reportDetectedPage(1, 0, { fields: [textField('old'), textField('old-2')] }, JOB);
      await reportDetectedPage(1, 4, { fields: [textField('new')] }, OTHER_JOB, ATS_FRAME);

      await handleTabNavigation(1, OTHER_JOB);

      expect(await fieldIds()).toEqual(['new']);
    });

    it('drops a form whose page is unknown, as an entry from an older build is', async () => {
      stubChrome();
      await reportDetectedPage(1, 0, { fields: [textField('why')] });

      await handleTabNavigation(1, `${JOB}#app`);

      expect(await getDetectedPage(1)).toBeNull();
    });

    it('stores nothing for a tab djobi holds nothing about', async () => {
      stubChrome();

      await handleTabNavigation(77, 'https://news.example.com/');
      await handleDocumentReplaced(77, 0);

      expect(await chrome.storage.session.get(null)).toEqual({});
    });

    it('removes the record once nothing is left in it, rather than keeping an empty one', async () => {
      stubChrome();
      await reportDetectedPage(1, 0, { fields: [textField('why')] }, JOB);

      await handleTabNavigation(1, OTHER_JOB);

      expect(await chrome.storage.session.get(null)).toEqual({});
    });

    it('drops every frame when the main document is replaced, keeping the run and draft', async () => {
      const { fireDocumentReplaced } = stubChrome();
      registerTabStateCleanup();
      await reportDetectedPage(1, 0, { fields: [textField('host')] }, JOB);
      await reportDetectedPage(1, 4, { fields: [textField('a'), textField('b')] }, JOB, ATS_FRAME);
      await setJobContext(1, JOB, 'Job one', 'scraped');
      await setPipelineRun(1, { ...run, tabUrl: JOB });

      fireDocumentReplaced(1);
      await vi.waitFor(async () => expect(await getDetectedPage(1)).toBeNull());

      expect(await getJobContext(1)).toMatchObject({ jobDescription: 'Job one' });
      expect(await getPipelineRun(1)).toMatchObject({ runId: run.runId });
    });

    it('drops only the iframe that was replaced', async () => {
      stubChrome();
      await reportDetectedPage(1, 0, { fields: [textField('host')] }, JOB);
      await reportDetectedPage(1, 4, { fields: [textField('a'), textField('b')] }, JOB, ATS_FRAME);

      await handleDocumentReplaced(1, 4);

      expect(await fieldIds()).toEqual(['host']);
    });

    it('leaves the form alone when a frame that never reported is replaced', async () => {
      stubChrome();
      await reportDetectedPage(1, 0, { fields: [textField('host')] }, JOB);

      await handleDocumentReplaced(1, 9);

      expect(await fieldIds()).toEqual(['host']);
    });

    it("never lets a dropped document's enrichment land on the one that replaced it", async () => {
      stubChrome();
      const stale = await reportDetectedPage(1, 0, { fields: [textField('old')] }, JOB);
      await handleDocumentReplaced(1, 0);
      await reportDetectedPage(1, 0, { fields: [textField('new')] }, JOB);

      await enrichDetectedFields(1, 0, stale, [textField('old-enriched')]);

      expect(await fieldIds()).toEqual(['new']);
    });
  });
});
