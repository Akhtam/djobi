import { describe, expect, it } from 'vitest';
import type { DetectedField, QuestionAnswer } from '@djobi/shared';
import type { JobPageData } from '../lib/messages';
import type { FillOutcome } from '../lib/run';
import { pipelineRunFixture } from '../lib/testFixtures';
import { questionPresentation } from './questionPresentation';

function field(overrides: Partial<DetectedField> = {}): DetectedField {
  return {
    id: 'field-1',
    label: 'Why do you want to work here?',
    inputType: 'textarea',
    selector: '#why',
    category: 'question',
    required: false,
    elementRole: 'native',
    ...overrides,
  };
}

function page(fields: DetectedField[]): JobPageData {
  return { fields };
}

const run = (fields: DetectedField[], answers: QuestionAnswer[] = []) =>
  pipelineRunFixture({ jobPageData: page(fields), answers });

const answerTo = ({ id, label }: DetectedField, answer: string): QuestionAnswer => ({
  fieldId: id,
  question: label,
  answer,
  sourceStoryIds: [],
});

const why = field({ id: 'why', label: 'Why us?', required: true });
const visa = field({
  id: 'visa',
  label: 'Will you require visa sponsorship?',
  inputType: 'select',
  options: [
    { label: 'Yes', selector: null },
    { label: 'No', selector: null },
  ],
});
const start = field({ id: 'start', label: 'What would you change first?' });

describe('questionPresentation', () => {
  it('has a card for every question on the form, in its order, answered or not', () => {
    const email = field({ id: 'email', label: 'Email', category: 'email' });
    const { cards } = questionPresentation(
      run([email, why, visa, start], [answerTo(start, 'The build.'), answerTo(why, 'Because.')]),
      null,
      null,
    );
    expect(cards.map(({ question, answer }) => [question, answer])).toEqual([
      ['Why us?', 'Because.'],
      ['Will you require visa sponsorship?', ''],
      ['What would you change first?', 'The build.'],
    ]);
  });

  it('keeps an answer whose question is on another page of the form', () => {
    const { cards } = questionPresentation(run([start], [answerTo(why, 'Because.')]), null, null);
    expect(cards.map(({ question }) => question)).toEqual([
      'What would you change first?',
      'Why us?',
    ]);
  });

  it('adds what the page shows now, naming a question both know once', () => {
    const { cards } = questionPresentation(
      run([why], [answerTo(why, 'Because.')]),
      page([{ ...why, id: 'remounted' }, start]),
      null,
    );
    expect(cards.map(({ fieldId }) => fieldId)).toEqual(['why', 'start']);
  });

  it('gives each of two answers under one field id its own card', () => {
    const reused = { ...start, id: 'why' };
    const { cards } = questionPresentation(
      run([reused], [answerTo(why, 'Because.'), answerTo(reused, 'The build.')]),
      null,
      null,
    );
    expect(cards.map(({ answer }) => answer)).toEqual(['The build.', 'Because.']);
    expect(new Set(cards.map(({ key }) => key)).size).toBe(2);
  });

  it('carries the choices, and which questions only the candidate may answer', () => {
    const combobox = field({ id: 'city', label: 'Which office?', elementRole: 'combobox' });
    const { cards } = questionPresentation(run([why, visa, combobox]), null, null);
    expect(cards.map(({ choices }) => choices)).toEqual([null, ['Yes', 'No'], null]);
    expect(cards.map(({ screening }) => screening)).toEqual([false, true, false]);
    // Prose can only go back into a plain text box.
    expect(cards.map(({ refinable }) => refinable)).toEqual([true, false, false]);
  });

  it('has nothing to show before a run', () => {
    expect(questionPresentation(null, page([why]), null)).toEqual({ cards: [], willStayBlank: [] });
  });

  describe('what will stay blank', () => {
    const blank = (outcome: FillOutcome | null, live: DetectedField[] = []) =>
      questionPresentation(
        run([why, visa], [answerTo(why, ' ')]),
        page(live),
        outcome,
      ).willStayBlank.map(({ fieldId }) => fieldId);

    it('is every unanswered question, before the form is filled', () => {
      expect(blank(null, [start])).toEqual(['why', 'visa', 'start']);
    });

    it('is only what the fill never saw, once it has reported on the rest itself', () => {
      expect(blank('incomplete')).toEqual([]);
      expect(blank('incomplete', [why, start])).toEqual(['start']);
    });
  });
});
