/**
 * Reads back what a form's questions hold, at the moment the candidate submits it: they may have
 * reworded an answer, or answered a question djobi left blank, on the page itself.
 */
import { matchScreeningTopic, type DetectedField } from '@djobi/shared';
import { autofillSource } from '../lib/fieldDisposition';
import type { SubmittedAnswer } from '../lib/messages';
import { choiceLabel, choicesIn, resolveField } from './detectedFieldDom';
import { isChosen } from './fillForm';
import { collapseWhitespace, isFormControl, isInstanceOf } from './pageSignals';

/** What `field` shows as its answer, or `''` when there is none or it can't be told. */
function answerIn(doc: Document, field: DetectedField): string {
  const el = resolveField(doc, field);
  // A combobox's text may be a search the candidate never committed.
  if (!el || field.elementRole === 'combobox') return '';

  if (field.elementRole !== 'native') {
    const chosen = choicesIn(el).filter((choice) => isChosen(choice as HTMLElement));
    return chosen.length === 1 ? choiceLabel(doc, chosen[0]!) : '';
  }
  if (isInstanceOf(el, 'HTMLSelectElement'))
    return el.value ? collapseWhitespace(el.selectedOptions[0]?.textContent ?? '') : '';
  return isFormControl(el) ? el.value : '';
}

/**
 * The answers on the page to the questions among `fields`. Declarations such as sponsorship or
 * disability are left out unless djobi filled them (`filledIds`): what the candidate discloses to
 * an employer by hand is not djobi's to record.
 */
export function readAnswers(
  doc: Document,
  fields: readonly DetectedField[],
  filledIds: ReadonlySet<string> = new Set(),
): SubmittedAnswer[] {
  return fields
    .filter((field) => autofillSource(field.category) === 'question')
    .filter((field) => filledIds.has(field.id) || !matchScreeningTopic(field.label))
    .map((field) => ({
      fieldId: field.id,
      question: field.label,
      answer: answerIn(doc, field),
    }))
    .filter(({ answer }) => answer.trim() !== '');
}
