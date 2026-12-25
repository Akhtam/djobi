/**
 * Decides, per form question, whether the Profile already answers it:
 *
 * - **Resolved** — the answer fits the field as-is; filled verbatim, never sent to the model.
 * - **Known but unmapped** — the fact is known but no option clearly names it (stored "No" vs.
 *   "I do not require sponsorship…"); sent to the model with the fact as `knownAnswer`, to map the
 *   wording, not decide it.
 * - **Screening, unanswered** — a {@link matchScreeningTopic} question the Profile has no answer to.
 *   Left for the candidate: a guess at e.g. work authorization is a false legal statement.
 * - **Unknown** — anything else; the model may draft it.
 *
 * Shared: the extension splits questions; the backend puts `knownAnswer` into the prompt.
 */
import { isCandidateOnly, matchScreeningTopic, type CustomAnswer } from './screeningAnswers.js';
import {
  matchByOverlap,
  matchPreparedAnswerToOption,
  questionsMatch,
  uniqueMatch,
} from './labelMatching.js';
import type { PendingQuestion, QuestionForModel } from './wire.js';

/**
 * The prepared-answer half of a {@link Profile}. Both fields are optional and tolerated missing
 * (older rows, stale panels), which reads as nothing being stored.
 */
export interface PreparedAnswerSource {
  screeningAnswers?: Partial<Record<string, string>>;
  customAnswers?: CustomAnswer[];
}

/**
 * A question the Profile answers outright. Filled straight into the page; never sent to the
 * backend.
 */
export interface ResolvedQuestion extends PendingQuestion {
  answer: string;
}

export interface SplitQuestions {
  resolved: ResolvedQuestion[];
  forModel: QuestionForModel[];
  /** Declarations and personal facts with no stored answer. Only the candidate may give these. */
  forCandidate: PendingQuestion[];
}

/**
 * What the Profile knows about `question`: a screening topic first, then a custom answer matched by
 * {@link questionsMatch}, then `matchByOverlap` for a conservative paraphrase.
 *
 * Screening topics use only {@link matchScreeningTopic}'s patterns — legal declarations like work
 * authorization are never decided by word overlap.
 */
export function preparedAnswerFor(
  profile: PreparedAnswerSource,
  question: string,
): string | undefined {
  const topic = matchScreeningTopic(question);
  const fromTopic = topic ? profile.screeningAnswers?.[topic] : undefined;
  if (fromTopic?.trim()) return fromTopic;

  const customAnswers = profile.customAnswers ?? [];
  const questionOf = (stored: CustomAnswer): string => stored.question;
  const stored =
    uniqueMatch(customAnswers, (candidate) => questionsMatch(candidate.question, question)) ??
    matchByOverlap(customAnswers, questionOf, question);
  return stored?.answer;
}

/**
 * `profile` with `answer` stored as what it says to `question` from now on — where
 * {@link preparedAnswerFor} will find it: a screening topic, or the custom answer to the same
 * question, or a new one.
 */
export function withRememberedAnswer<Source extends PreparedAnswerSource>(
  profile: Source,
  question: string,
  answer: string,
): Source {
  const topic = matchScreeningTopic(question);
  if (topic) {
    return { ...profile, screeningAnswers: { ...profile.screeningAnswers, [topic]: answer } };
  }

  const stored = profile.customAnswers ?? [];
  const existing = uniqueMatch(stored, (candidate) => questionsMatch(candidate.question, question));
  return {
    ...profile,
    customAnswers: existing
      ? stored.map((entry) => (entry === existing ? { ...entry, answer } : entry))
      : [...stored, { question, answer }],
  };
}

/**
 * Splits questions by who may answer them. A question with options is resolved
 * only if the stored answer names exactly one option.
 */
export function splitPreparedQuestions(
  profile: PreparedAnswerSource,
  questions: PendingQuestion[],
): SplitQuestions {
  const resolved: ResolvedQuestion[] = [];
  const forModel: QuestionForModel[] = [];
  const forCandidate: PendingQuestion[] = [];

  for (const question of questions) {
    const prepared = preparedAnswerFor(profile, question.question);

    if (prepared === undefined) {
      if (isCandidateOnly(question.question)) forCandidate.push(question);
      else forModel.push(question);
      continue;
    }

    if (!question.options?.length) {
      resolved.push({ ...question, answer: prepared });
      continue;
    }

    const option = matchPreparedAnswerToOption(question.options, prepared);
    if (option) resolved.push({ ...question, answer: option });
    else forModel.push({ ...question, knownAnswer: prepared });
  }

  return { resolved, forModel, forCandidate };
}
