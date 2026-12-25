import type { DetectedField } from '@djobi/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeBackendClient } from '../lib/backendClient';
import { fakeChrome } from '../lib/fakeChrome';
import type { FillPageCommand } from '../lib/pageClient';
import { getPipelineRun, setPipelineRun } from '../lib/tabStore/pipelineRun';
import { pipelineRunFixture, profile as emptyProfile } from '../lib/testFixtures';
import { productionDetection, type PipelineDeps } from './applicationPipeline';
import { runQuickFill } from './quickFill';

function field(id: string, label: string, overrides: Partial<DetectedField> = {}): DetectedField {
  return {
    id,
    label,
    inputType: 'text',
    selector: `#${id}`,
    category: 'question',
    required: true,
    elementRole: 'native',
    ...overrides,
  };
}

const email = field('email', 'Email', { category: 'email' });
const notice = field('notice', 'What is your notice period?');
const why = field('why', 'Why us?');
const resume = field('resume', 'Resume', { category: 'resume_upload', inputType: 'file' });
const profile = {
  ...emptyProfile,
  customAnswers: [{ question: 'What is your notice period?', answer: 'Two weeks' }],
};

function setUp(fields: DetectedField[] | null) {
  const fill = vi.fn((_tabId: number, command: FillPageCommand) =>
    Promise.resolve({
      ok: true as const,
      filledFieldIds: Object.keys(command.values),
      resumeAttached: false,
    }),
  );
  const backend = createFakeBackendClient({
    extractJob: vi.fn(),
    tailorResume: vi.fn(),
    answerQuestions: vi.fn(),
    renderResumePdf: vi.fn(),
  });
  const deps: PipelineDeps = {
    backend,
    page: { fill, scan: vi.fn().mockResolvedValue(fields && { fields }) },
    detection: productionDetection,
  };
  return { deps, fill, backend };
}

beforeEach(() => {
  vi.unstubAllGlobals();
  fakeChrome();
});

describe('runQuickFill', () => {
  it('fills what the Profile already knows and names what is left, without any model call', async () => {
    const { deps, fill, backend } = setUp([email, notice, why, resume]);

    expect(await runQuickFill(7, profile, deps)).toEqual({
      status: 'done',
      outcome: 'incomplete',
      filledFieldCount: 2,
      remaining: ['Why us?', 'Resume'],
    });
    const [, command] = fill.mock.calls[0]!;
    expect(command.values).toEqual({ email: 'jane@example.com', notice: 'Two weeks' });
    // No run to name, so the page watches for no submission and nothing is saved by it.
    expect(command.runId).toBeUndefined();
    for (const call of [
      'extractJob',
      'tailorResume',
      'answerQuestions',
      'renderResumePdf',
    ] as const)
      expect(backend[call]).not.toHaveBeenCalled();
    expect(await getPipelineRun(7)).toBeNull();
  });

  it('uses the stored Profile over the panel’s copy', async () => {
    const { deps, fill } = setUp([email]);
    deps.backend.getProfile = () => Promise.resolve({ ...profile, email: 'new@example.com' });
    await runQuickFill(7, profile, deps);
    expect(fill.mock.calls[0]![1].values).toEqual({ email: 'new@example.com' });
  });

  it('says so when there is no form', async () => {
    const { deps, fill } = setUp(null);
    expect(await runQuickFill(7, profile, deps)).toMatchObject({ outcome: 'no-fields-detected' });
    expect(fill).not.toHaveBeenCalled();
  });

  it('keeps off a form the Fill Step is writing to', async () => {
    const { deps, fill } = setUp([email]);
    await setPipelineRun(7, pipelineRunFixture({ status: 'filling' }));
    expect(await runQuickFill(7, profile, deps)).toEqual({ status: 'busy' });
    expect(fill).not.toHaveBeenCalled();
  });
});
