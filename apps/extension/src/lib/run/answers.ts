/**
 * Which drafted Question Answer fills which Detected Field, for one run. `findAnswerForField`
 * (`@djobi/shared`) is the rule; the panel's warning and the Fill Step both read it through here.
 */
import { findAnswerForField, normalizeLabel, type DetectedField } from '@djobi/shared';
import { autofillSource } from '../fieldDisposition';
import type { PipelineRunState } from './state';

/** The run's answers, resolved against whatever fields a caller has in hand. */
export interface RunAnswers {
  /** The reviewed answer for `field`, or `undefined` if this run drafted none it can match. */
  valueFor(field: DetectedField): string | undefined;
  /**
   * The `question` fields among `fields` this run has nothing to write into, de-duplicated by
   * {@link normalizeLabel} (the panel passes overlapping analyzed and live lists).
   */
  unanswered(fields: readonly DetectedField[]): DetectedField[];
}

/** Nothing analyzed: no answers to match, and so no question this run has left unanswered. */
const NONE: RunAnswers = { valueFor: () => undefined, unanswered: () => [] };

/**
 * The answer resolution for `run`. A `null` run resolves nothing and reports nothing unanswered —
 * before analysis, warning about unanswered questions would be noise.
 */
export function answersFor(run: Pick<PipelineRunState, 'answers'> | null): RunAnswers {
  if (!run) return NONE;

  const { answers } = run;

  return {
    valueFor: (field) => findAnswerForField(field, answers)?.answer,

    unanswered(fields) {
      const named = new Set<string>();
      const unanswered: DetectedField[] = [];
      for (const field of fields) {
        if (autofillSource(field.category) !== 'question') continue;
        if (findAnswerForField(field, answers)?.answer.trim()) continue;
        const name = normalizeLabel(field.label);
        if (named.has(name)) continue;
        named.add(name);
        unanswered.push(field);
      }
      return unanswered;
    },
  };
}
