/**
 * What happens to an Application after the candidate presses the site's own Submit: recorded as
 * `saved`, moved to `applied` only once something shows it went out.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeBackendClient, type BackendClient } from '../lib/backendClient';
import { fakeChrome } from '../lib/fakeChrome';
import type { PipelineRunState } from '../lib/run';
import { handleTabNavigation } from '../lib/tabStore/lifecycle';
import { getPipelineRun, setPipelineRun } from '../lib/tabStore/pipelineRun';
import { getPendingSubmission } from '../lib/tabStore/submission';
import { pipelineRunFixture } from '../lib/testFixtures';
import { productionDetection, runSaveApplication, type PipelineDeps } from './applicationPipeline';
import { confirmSubmission, dismissSubmission, recordSubmission } from './submission';

const TAB = 7;
const answer = { fieldId: 'f-why', question: 'Why us?', answer: 'Drafted.', sourceStoryIds: [] };

function setUp(overrides: Partial<BackendClient> = {}) {
  const backend = createFakeBackendClient({
    saveApplication: vi.fn().mockResolvedValue({ id: 'application-1' }),
    updateApplication: vi.fn().mockResolvedValue({ id: 'application-1' }),
    setApplicationStage: vi.fn().mockResolvedValue({ id: 'application-1', stage: 'applied' }),
    ...overrides,
  });
  const announce = vi.fn();
  const deps: PipelineDeps = {
    backend,
    page: { fill: vi.fn(), scan: vi.fn() },
    detection: productionDetection,
    saveNotice: { announce },
  };
  return { deps, backend, announce };
}

const filledRun = (overrides: Partial<PipelineRunState> = {}) =>
  setPipelineRun(TAB, pipelineRunFixture({ status: 'filled', answers: [answer], ...overrides }));

beforeEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fakeChrome();
  await filledRun();
});

describe('a submission', () => {
  it('is saved without claiming the job was applied to', async () => {
    const { deps, backend, announce } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);

    expect(backend.saveApplication).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'saved' }),
      'run-1',
    );
    expect(backend.setApplicationStage).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith(TAB, expect.anything(), 'unconfirmed');
    expect(await getPendingSubmission(TAB)).toMatchObject({
      applicationId: 'application-1',
      company: 'Acme',
      roleTitle: 'Senior Engineer',
      confirmed: false,
    });
  });

  it('becomes applied when the site confirms it', async () => {
    const { deps, backend, announce } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    await confirmSubmission(TAB, 'page', deps);

    expect(backend.setApplicationStage).toHaveBeenCalledWith('application-1', 'applied', 'saved');
    expect(announce).toHaveBeenLastCalledWith(TAB, expect.anything(), 'applied');
    expect(await getPendingSubmission(TAB)).toBeNull();
    expect(await getPipelineRun(TAB)).toMatchObject({ applicationStage: 'applied' });
  });

  it('is still confirmed when the confirmation page replaced the form and its run', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    await handleTabNavigation(TAB, 'https://careers.acme.com/thanks');
    expect(await getPipelineRun(TAB)).toBeNull();

    await confirmSubmission(TAB, 'page', deps);
    expect(backend.setApplicationStage).toHaveBeenCalledTimes(1);
  });

  it('is confirmed even when the confirmation arrives before the save has finished', async () => {
    let finishSave!: (value: { id: string }) => void;
    const saveApplication = vi.fn(
      () => new Promise<{ id: string }>((resolve) => (finishSave = resolve)),
    );
    const { deps, backend } = setUp({ saveApplication });
    const submitting = recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    await vi.waitFor(() => expect(saveApplication).toHaveBeenCalled());
    await confirmSubmission(TAB, 'page', deps);
    expect(backend.setApplicationStage).not.toHaveBeenCalled();

    finishSave({ id: 'application-1' });
    await submitting;
    expect(backend.setApplicationStage).toHaveBeenCalledWith('application-1', 'applied', 'saved');
  });

  it('records what was typed on the page by hand', async () => {
    const { deps, backend } = setUp();
    const extra = { fieldId: 'f-notice', question: 'Notice period?', answer: 'Two weeks' };
    await recordSubmission(
      TAB,
      {
        runId: 'run-1',
        answers: [{ fieldId: 'f-why', question: 'Why us?', answer: 'Reworded by hand.' }, extra],
      },
      deps,
    );
    expect(backend.saveApplication).toHaveBeenCalledWith(
      expect.objectContaining({
        answers: [
          { ...answer, answer: 'Reworded by hand.' },
          { ...extra, sourceStoryIds: [] },
        ],
      }),
      expect.anything(),
    );
  });

  it('keeps the answers to two questions with one label apart', async () => {
    const explain = (fieldId: string, text: string) => ({
      fieldId,
      question: 'If yes, please explain',
      answer: text,
      sourceStoryIds: [],
    });
    const { deps, backend } = setUp();
    await filledRun({ answers: [explain('f-1', 'A'), explain('f-2', 'B')] });
    const report = [explain('f-1', 'A'), explain('f-2', 'B, by hand')].map(
      ({ sourceStoryIds: _, ...submitted }) => submitted,
    );
    await recordSubmission(TAB, { runId: 'run-1', answers: report }, deps);
    expect(backend.saveApplication).toHaveBeenCalledWith(
      expect.objectContaining({ answers: [explain('f-1', 'A'), explain('f-2', 'B, by hand')] }),
      expect.anything(),
    );
  });

  it('finds the drafted answer by its label when the page renumbered its fields', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(
      TAB,
      { runId: 'run-1', answers: [{ fieldId: 'f-9', question: 'Why us?', answer: 'By hand.' }] },
      deps,
    );
    expect(backend.saveApplication).toHaveBeenCalledWith(
      expect.objectContaining({ answers: [{ ...answer, answer: 'By hand.' }] }),
      expect.anything(),
    );
  });

  it('keeps the drafted answer when the page reports nothing readable for it', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(
      TAB,
      { runId: 'run-1', answers: [{ fieldId: 'f-why', question: 'Why us?', answer: ' ' }] },
      deps,
    );
    expect(backend.saveApplication).toHaveBeenCalledWith(
      expect.objectContaining({ answers: [answer] }),
      expect.anything(),
    );
  });

  it('updates the same record when the site refused the first attempt and it is sent again', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    await recordSubmission(
      TAB,
      { runId: 'run-1', answers: [{ fieldId: 'f-why', question: 'Why us?', answer: 'Fixed.' }] },
      deps,
    );
    expect(backend.saveApplication).toHaveBeenCalledTimes(1);
    expect(backend.updateApplication).toHaveBeenCalledTimes(1);
    expect(backend.setApplicationStage).not.toHaveBeenCalled();
  });

  it('needs no confirmation when the candidate already saved it as applied', async () => {
    const { deps, backend } = setUp();
    await runSaveApplication(TAB, deps);
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    expect(backend.saveApplication).toHaveBeenCalledTimes(1);
    expect(await getPendingSubmission(TAB)).toBeNull();
  });

  it('is settled by the candidate pressing Save, which says they applied', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    await setPipelineRun(TAB, { ...(await getPipelineRun(TAB))!, status: 'filled' });
    await runSaveApplication(TAB, deps);
    expect(backend.setApplicationStage).toHaveBeenCalledWith('application-1', 'applied', 'saved');
    expect(await getPendingSubmission(TAB)).toBeNull();
  });

  it('is ignored for a run this tab no longer holds, or one that was never filled', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(TAB, { runId: 'another-run', answers: [] }, deps);
    await filledRun({ status: 'review' });
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    expect(backend.saveApplication).not.toHaveBeenCalled();
    expect(await getPendingSubmission(TAB)).toBeNull();
  });

  it('leaves the failure on the run, and nothing to confirm, when it could not be saved', async () => {
    const { deps } = setUp({ saveApplication: vi.fn().mockRejectedValue(new Error('down')) });
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    expect(await getPipelineRun(TAB)).toMatchObject({ status: 'save-error' });
    expect(await getPendingSubmission(TAB)).toBeNull();
  });
});

describe('an unconfirmed submission', () => {
  it('can be confirmed by the candidate however late', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    await confirmSubmission(TAB, 'candidate', deps);
    expect(backend.setApplicationStage).toHaveBeenCalledTimes(1);
  });

  it('is not confirmed by a page the tab shows much later, which may be about another job', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    await confirmSubmission(TAB, 'page', deps);
    expect(backend.setApplicationStage).not.toHaveBeenCalled();
    expect(await getPendingSubmission(TAB)).toMatchObject({ confirmed: false });
  });

  it('stays saved when the candidate says it did not go out', async () => {
    const { deps, backend } = setUp();
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    await dismissSubmission(TAB);
    expect(await getPendingSubmission(TAB)).toBeNull();
    expect(backend.setApplicationStage).not.toHaveBeenCalled();
  });

  it('asks again when the Stage could not be changed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const setApplicationStage = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ id: 'application-1', stage: 'applied' });
    const { deps } = setUp({ setApplicationStage });
    await recordSubmission(TAB, { runId: 'run-1', answers: [] }, deps);
    await confirmSubmission(TAB, 'candidate', deps);
    expect(await getPendingSubmission(TAB)).toMatchObject({ confirmed: false, failed: true });

    await confirmSubmission(TAB, 'candidate', deps);
    expect(await getPendingSubmission(TAB)).toBeNull();
  });

  it('is nothing to a tab that has none', async () => {
    const { deps, backend } = setUp();
    await confirmSubmission(TAB, 'page', deps);
    expect(backend.setApplicationStage).not.toHaveBeenCalled();
  });
});
