/**
 * What `AutofillTab` shows about a run's questions: a card for each, and which of them Fill will
 * leave blank. A pure derivation from the run and the live detection.
 */
import {
  findAnswerForField,
  matchScreeningTopic,
  normalizeLabel,
  type DetectedField,
  type QuestionAnswer,
} from '@djobi/shared';
import { autofillSource } from '../lib/fieldDisposition';
import type { JobPageData } from '../lib/messages';
import type { FillOutcome, PipelineRunState } from '../lib/run';

export interface QuestionCard {
  /** Unique among the cards and stable while an answer is typed. A field id alone can repeat. */
  key: string;
  /** With `question`, what an edit is written back under. */
  fieldId: string;
  question: string;
  /** `''` when there is none. */
  answer: string;
  required: boolean;
  /** The form's own choices, for a question that takes one of them. */
  choices: string[] | null;
  /** May go to the Ask Tab: only a plain text box can take prose back. */
  refinable: boolean;
  /** A declaration such as work authorization, which djobi never drafts. */
  screening: boolean;
}

export interface QuestionPresentation {
  /** Every question the run or the page knows, in the form's order. */
  cards: QuestionCard[];
  /**
   * Cards Fill will write nothing for. Once a fill has reported, only the ones it never saw: it
   * gives its own account of the rest (`unresolvedRequiredFields`).
   */
  willStayBlank: QuestionCard[];
}

function cardFor(
  field: DetectedField | null,
  { fieldId, question, answer }: Pick<QuestionAnswer, 'fieldId' | 'question' | 'answer'>,
): QuestionCard {
  return {
    key: `${fieldId}:${question}`,
    fieldId,
    question,
    answer,
    required: field?.required ?? false,
    choices: field?.options?.map((option) => option.label) ?? null,
    refinable: field === null || (field.elementRole === 'native' && !field.options),
    screening: matchScreeningTopic(question) !== undefined,
  };
}

export function questionPresentation(
  run: PipelineRunState | null,
  detectedPage: JobPageData | null,
  outcome: FillOutcome | null,
): QuestionPresentation {
  if (!run) return { cards: [], willStayBlank: [] };

  const isQuestion = (field: DetectedField) => autofillSource(field.category) === 'question';
  const onRun = run.jobPageData.fields.filter(isQuestion);
  const onPage = detectedPage?.fields.filter(isQuestion) ?? [];

  const cards: QuestionCard[] = [];
  const shown = new Set<QuestionAnswer>();
  const named = new Set<string>();
  // The run's fields first: they carry the API's wording and choices.
  for (const field of [...onRun, ...onPage]) {
    const name = normalizeLabel(field.label);
    const answer = findAnswerForField(field, run.answers);
    if (answer ? shown.has(answer) : named.has(name)) continue;
    if (answer) shown.add(answer);
    named.add(name);
    cards.push(cardFor(field, answer ?? { fieldId: field.id, question: field.label, answer: '' }));
  }
  // Answers to questions on another page of the form.
  for (const answer of run.answers) if (!shown.has(answer)) cards.push(cardFor(null, answer));

  const seenByFill = new Set(onRun.map((field) => normalizeLabel(field.label)));
  const willStayBlank = cards.filter(
    ({ answer, question }) =>
      !answer.trim() && (outcome === null || !seenByFill.has(normalizeLabel(question))),
  );
  return { cards, willStayBlank };
}
