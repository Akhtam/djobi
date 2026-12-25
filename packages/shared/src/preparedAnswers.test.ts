import { describe, expect, it } from 'vitest';
import { matchScreeningTopic } from './screeningAnswers.js';
import { matchPreparedAnswerToOption } from './labelMatching.js';
import {
  preparedAnswerFor,
  splitPreparedQuestions,
  withRememberedAnswer,
} from './preparedAnswers.js';

const profile = {
  screeningAnswers: {
    work_authorization: 'Yes',
    sponsorship_required: 'No',
    veteran_status: 'I am not a protected veteran',
  } as Record<string, string>,
  customAnswers: [
    { question: 'How did you hear about us?', answer: 'LinkedIn' },
    {
      question: ' How are you currently using AI tools in your coding workflow?',
      answer: 'I use OpenRouter to switch between LLMs, and run agents in a Docker sandbox.',
    },
  ],
};

describe('matchScreeningTopic', () => {
  // One case per topic `SCREENING_TOPICS` lists, so a hand-written regex with a typo in it — or one
  // whose alternation drifts while a neighbor's does not — fails here instead of only showing up as
  // a screening question that silently reaches the model unanswered.
  it.each([
    ['Are you legally authorized to work in the United States?', 'work_authorization'],
    ['Do you have the right to work in the UK?', 'work_authorization'],
    ['Will you now or in the future require visa sponsorship?', 'sponsorship_required'],
    ['Are you willing to relocate to New York?', 'relocation'],
    ['Are you willing to work onsite?', 'remote_onsite'],
    ['How long is your daily commute?', 'remote_onsite'],
    ['What is your notice period?', 'notice_period'],
    ['What is the earliest you would be available to start?', 'start_date'],
    ['What are your salary expectations?', 'salary_expectation'],
    ['What is your desired compensation?', 'salary_expectation'],
    ['Are you at least 18 years old?', 'age_over_18'],
    ['Have you ever been convicted of a felony?', 'criminal_record'],
    ['Are you subject to a non-compete agreement?', 'non_compete'],
    ['Have you previously worked for this company?', 'previously_employed'],
    ['How did you hear about this role?', 'referral_source'],
    ['Are you Hispanic or Latino?', 'hispanic_latino'],
    ['What is your race/ethnicity?', 'race_ethnicity'],
    ['What is your gender?', 'gender'],
    ['Are you a protected veteran?', 'veteran_status'],
    ['Do you identify as having a disability?', 'disability_status'],
  ])('recognizes %j as %s', (question, topic) => {
    expect(matchScreeningTopic(question)).toBe(topic);
  });

  it('reads a question mentioning both authorization and sponsorship as a work-authorization question', () => {
    expect(matchScreeningTopic('Are you authorized to work in the US without sponsorship?')).toBe(
      'work_authorization',
    );
  });

  it('returns undefined for a question that is genuinely about this job', () => {
    expect(matchScreeningTopic('Why do you want to work at Acme?')).toBeUndefined();
    expect(matchScreeningTopic('Describe a hard technical problem you solved.')).toBeUndefined();
  });
});

describe('resolveAnswerOption', () => {
  it("maps a stored Yes onto an ATS's long-form spelling of it", () => {
    const options = [
      'Yes, I am legally authorized to work in the United States',
      'No, I am not legally authorized',
    ];

    expect(matchPreparedAnswerToOption(options, 'Yes')).toBe(options[0]);
    expect(matchPreparedAnswerToOption(options, 'No')).toBe(options[1]);
  });

  it("doesn't let No match None of the above — a prefix running into more letters is a different word", () => {
    expect(
      matchPreparedAnswerToOption(['None of the above', 'Something else'], 'No'),
    ).toBeUndefined();
  });

  it('prefers an exact match over a longer option that merely starts with the same word', () => {
    expect(matchPreparedAnswerToOption(['Yes', 'Yes, with conditions'], 'Yes')).toBe('Yes');
  });

  it('refuses an ambiguous match rather than guessing between two options', () => {
    const options = ['Yes, currently', 'Yes, from January'];

    expect(matchPreparedAnswerToOption(options, 'Yes')).toBeUndefined();
  });

  it('falls back to a unique substring match', () => {
    const options = ['I am not a protected veteran', 'I identify as a protected veteran'];

    expect(matchPreparedAnswerToOption(options, 'not a protected veteran')).toBe(options[0]);
  });
});

describe('preparedAnswerFor', () => {
  it('answers from a screening topic', () => {
    expect(preparedAnswerFor(profile, 'Will you require sponsorship?')).toBe('No');
  });

  it('answers from a custom entry when no topic matches, matching loosely on wording', () => {
    expect(preparedAnswerFor(profile, 'How did you hear about us?')).toBe('LinkedIn');
  });

  it('answers a form question that paraphrases a custom entry rather than restating it', () => {
    // The stored question was written months before this form's, so the two share their subject and
    // nothing else. Containment alone left the prepared answer unused and drafted a fresh one.
    expect(preparedAnswerFor(profile, 'How do you currently use AI tools in your work?')).toBe(
      'I use OpenRouter to switch between LLMs, and run agents in a Docker sandbox.',
    );
  });

  it('still declines a question that merely shares a word with a custom entry', () => {
    expect(
      preparedAnswerFor(profile, 'What tools does your team use for code review?'),
    ).toBeUndefined();
  });

  it.each([
    ['How many years have you used React?', 'How many years have you used React Native?'],
    ['Are you able to work in Portland?', 'Are you able to work in South Portland?'],
    [
      'Why are you interested in the Software Engineer role?',
      'Why are you interested in the Senior Software Engineer role?',
    ],
    ['How have you used Oracle?', 'How have you used Oracle Cloud?'],
  ])('does not reuse an answer when %j becomes %j', (storedQuestion, asked) => {
    const specificProfile = {
      customAnswers: [{ question: storedQuestion, answer: 'Only true for the stored subject.' }],
    };

    expect(preparedAnswerFor(specificProfile, asked)).toBeUndefined();
  });

  it('returns undefined for a topic the profile has left blank', () => {
    expect(preparedAnswerFor(profile, 'Are you willing to relocate?')).toBeUndefined();
  });

  it("returns undefined for a question that isn't prepared at all", () => {
    expect(preparedAnswerFor(profile, 'Why do you want to work here?')).toBeUndefined();
  });

  it('treats a profile with neither field as simply having no prepared answers', () => {
    // A profile stored before these fields existed. Having none is an ordinary state — it must mean
    // "ask the model everything", not abort the Analysis Step.
    const legacy = {} as never;

    expect(preparedAnswerFor(legacy, 'Will you require sponsorship?')).toBeUndefined();
    expect(preparedAnswerFor(legacy, 'How did you hear about us?')).toBeUndefined();
  });
});

describe('splitPreparedQuestions', () => {
  it('resolves a free-text question from the profile, keeping it away from the model entirely', () => {
    const { resolved, forModel } = splitPreparedQuestions(profile, [
      { fieldId: 'f1', question: 'Are you legally authorized to work in the US?' },
    ]);

    expect(resolved).toEqual([
      {
        fieldId: 'f1',
        question: 'Are you legally authorized to work in the US?',
        answer: 'Yes',
      },
    ]);
    expect(forModel).toEqual([]);
  });

  it("resolves a choice question to the form's own wording of the stored answer", () => {
    const { resolved } = splitPreparedQuestions(profile, [
      {
        fieldId: 'f1',
        question: 'Will you require sponsorship?',
        options: ['No, I will not require sponsorship', 'Yes, I will require sponsorship'],
      },
    ]);

    expect(resolved[0].answer).toBe('No, I will not require sponsorship');
  });

  it('sends a known-but-unmappable question to the model carrying the fact, rather than dropping it', () => {
    const { resolved, forModel } = splitPreparedQuestions(profile, [
      {
        fieldId: 'f1',
        question: 'Will you require sponsorship?',
        options: ['I have unrestricted work rights', 'I need employer support to work'],
      },
    ]);

    expect(resolved).toEqual([]);
    expect(forModel).toEqual([
      {
        fieldId: 'f1',
        question: 'Will you require sponsorship?',
        options: ['I have unrestricted work rights', 'I need employer support to work'],
        knownAnswer: 'No',
      },
    ]);
  });

  it('leaves a screening question with no stored answer to the candidate, never to the model', () => {
    const disability = { fieldId: 'f1', question: 'Do you identify as having a disability?' };
    const { resolved, forModel, forCandidate } = splitPreparedQuestions(profile, [disability]);

    expect(resolved).toEqual([]);
    expect(forModel).toEqual([]);
    expect(forCandidate).toEqual([disability]);
  });

  it('does the same for a profile that predates prepared answers', () => {
    const { forModel, forCandidate } = splitPreparedQuestions({} as never, [
      { fieldId: 'f1', question: 'Will you require sponsorship?', options: ['Yes', 'No'] },
      { fieldId: 'f2', question: 'Why do you want to work at Acme?' },
    ]);

    expect(forModel.map((question) => question.fieldId)).toEqual(['f2']);
    expect(forCandidate.map((question) => question.fieldId)).toEqual(['f1']);
  });

  it('treats a stored answer of only spaces as no answer', () => {
    const { resolved, forCandidate } = splitPreparedQuestions(
      { screeningAnswers: { work_authorization: '  ' } },
      [{ fieldId: 'f1', question: 'Are you legally authorized to work in the US?' }],
    );

    expect(resolved).toEqual([]);
    expect(forCandidate).toHaveLength(1);
  });

  it('leaves an unprepared question to the model with no knownAnswer attached', () => {
    const { resolved, forModel } = splitPreparedQuestions(profile, [
      { fieldId: 'f1', question: 'Why do you want to work at Acme?' },
    ]);

    expect(resolved).toEqual([]);
    expect(forModel[0].knownAnswer).toBeUndefined();
  });
});

describe('withRememberedAnswer', () => {
  const none = { screeningAnswers: {}, customAnswers: [] };

  it('keeps a screening answer under its topic, so every wording of it is answered', () => {
    const profile = withRememberedAnswer(none, 'Will you require visa sponsorship?', 'No');
    expect(profile).toEqual({
      screeningAnswers: { sponsorship_required: 'No' },
      customAnswers: [],
    });
  });

  it('keeps any other answer under the question, replacing the one it had', () => {
    const once = withRememberedAnswer(none, 'What are you proudest of?', 'A launch.');
    const twice = withRememberedAnswer(once, 'what are you proudest of', 'A rescue.');
    expect(twice.customAnswers).toEqual([
      { question: 'What are you proudest of?', answer: 'A rescue.' },
    ]);
  });

  it('leaves the rest of the profile, and the profile it was given, alone', () => {
    const profile = { fullName: 'Jane', ...none, customAnswers: [{ question: 'A?', answer: 'a' }] };
    const next = withRememberedAnswer(profile, 'What are you proudest of?', 'A launch.');
    expect(next.fullName).toBe('Jane');
    expect(next.customAnswers).toHaveLength(2);
    expect(profile.customAnswers).toHaveLength(1);
  });
});

describe('an essay question that contains a screening word', () => {
  const profile = {
    screeningAnswers: {
      disability_status: 'Decline to self-identify',
      race_ethnicity: 'Decline to self-identify',
      sponsorship_required: 'No',
    },
    customAnswers: [],
  };

  it.each([
    'Describe your experience building products for users with disabilities',
    'Describe a race condition you debugged',
    'What is a race condition?',
    'Tell us about a time you won over an executive sponsor',
    'Do you have experience working with veterans?',
  ])('is drafted, and remembered as itself: %s', (question) => {
    expect(splitPreparedQuestions(profile, [{ fieldId: 'q', question }])).toMatchObject({
      resolved: [],
      forModel: [{ question }],
      forCandidate: [],
    });
    const remembered = withRememberedAnswer(profile, question, 'My essay.');
    expect(remembered.screeningAnswers).toEqual(profile.screeningAnswers);
    expect(remembered.customAnswers).toEqual([{ question, answer: 'My essay.' }]);
  });

  it.each([
    ['Do you have a disability? If so, please describe any accommodation.', 'disability_status'],
    ['Please describe your disability status', 'disability_status'],
    ['How would you describe yourself (race/ethnicity)?', 'race_ethnicity'],
    ['How do you identify your race?', 'race_ethnicity'],
    ['Describe the visa sponsorship you require', 'sponsorship_required'],
    ['Will you require sponsorship? Tell us about your visa.', 'sponsorship_required'],
  ] as const)('is still a declaration when it asks about the candidate: %s', (question, topic) => {
    expect(splitPreparedQuestions(profile, [{ fieldId: 'q', question }]).resolved).toEqual([
      { fieldId: 'q', question, answer: profile.screeningAnswers[topic] },
    ]);
  });
});

it.each(['Do you identify as transgender?', 'What are your pronouns?', 'Date of birth'])(
  'leaves “%s” to the candidate, as no model can know it',
  (question) => {
    const profile = { screeningAnswers: {}, customAnswers: [] };
    expect(splitPreparedQuestions(profile, [{ fieldId: 'q', question }])).toMatchObject({
      forModel: [],
      forCandidate: [{ question }],
    });
  },
);
