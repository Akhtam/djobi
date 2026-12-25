import { EMPTY_PROFILE, type Profile } from '@djobi/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockTailorResume, mockAnswerQuestions } = vi.hoisted(() => ({
  mockTailorResume: vi.fn(),
  mockAnswerQuestions: vi.fn(),
}));
vi.mock('../llm/tailorResume.js', () => ({ tailorResume: mockTailorResume }));
vi.mock('../llm/answerQuestions.js', () => ({ answerQuestions: mockAnswerQuestions }));

const { createTestApp } = await import('../testApp.js');
const { app } = createTestApp();

const profile: Profile = {
  ...EMPTY_PROFILE,
  phone: '555-0100',
  skills: ['TypeScript'],
  summary: 'Backend engineer.',
  screeningAnswers: { relocation: 'Yes' },
};
const jobInfo = {
  company: 'Acme',
  team: null,
  roleTitle: 'Engineer',
  seniority: null,
  location: null,
  requirements: [],
  keywords: [],
};
const question = { fieldId: 'f-why', question: 'Why us?' };

function post(path: string, body: unknown) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mockTailorResume.mockReset().mockResolvedValue({ skills: ['TypeScript'], workExperience: [] });
  mockAnswerQuestions.mockReset().mockResolvedValue([]);
});

describe('POST /tailor-resume', () => {
  it('tailors to the job it is given, without re-reading the posting', async () => {
    const res = await post('/tailor-resume', { jobInfo, profile });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skills: ['TypeScript'], workExperience: [] });
    expect(mockTailorResume).toHaveBeenCalledWith(
      expect.objectContaining({ skills: ['TypeScript'], summary: 'Backend engineer.' }),
      jobInfo,
      expect.any(AbortSignal),
    );
  });

  it('never passes on contact details or screening answers', async () => {
    await post('/tailor-resume', { jobInfo, profile });
    const [sent] = mockTailorResume.mock.calls[0];
    for (const field of ['phone', 'email', 'location', 'screeningAnswers', 'customAnswers'])
      expect(sent).not.toHaveProperty(field);
  });

  it('answers 400 without a job', async () => {
    expect((await post('/tailor-resume', { profile })).status).toBe(400);
    expect(mockTailorResume).not.toHaveBeenCalled();
  });
});

describe('POST /answer-questions', () => {
  it('drafts the questions it is given', async () => {
    const answers = [{ ...question, answer: 'Because.', sourceStoryIds: [] }];
    mockAnswerQuestions.mockResolvedValue(answers);

    const res = await post('/answer-questions', { jobInfo, profile, questions: [question] });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ answers });
    const [sent, ...rest] = mockAnswerQuestions.mock.calls[0];
    expect(rest).toEqual([jobInfo, [question], expect.any(AbortSignal)]);
    expect(sent).toMatchObject({ summary: 'Backend engineer.' });
    expect(sent).not.toHaveProperty('phone');
    expect(sent).not.toHaveProperty('screeningAnswers');
  });

  it('answers 400 when the profile is missing a required part', async () => {
    const res = await post('/answer-questions', {
      jobInfo,
      profile: { ...profile, skills: undefined },
      questions: [question],
    });
    expect(res.status).toBe(400);
    expect(mockAnswerQuestions).not.toHaveBeenCalled();
  });
});

it('has no /analyze', async () => {
  expect((await post('/analyze', {})).status).toBe(404);
});
