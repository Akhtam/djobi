import type { DetectedField } from '@djobi/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { readAnswers } from './readAnswers';

function field(id: string, overrides: Partial<DetectedField> = {}): DetectedField {
  return {
    id,
    label: `Question ${id}`,
    inputType: 'text',
    selector: `#${id}`,
    category: 'question',
    required: false,
    elementRole: 'native',
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('readAnswers', () => {
  it('reads what each kind of question shows the candidate', () => {
    document.body.innerHTML = `
      <textarea id="text"></textarea>
      <select id="select"><option value="1">One year</option><option value="2" selected>Two years</option></select>
      <div id="radio"><label><input type="radio" name="r" /> Yes</label><label><input type="radio" name="r" checked /> No</label></div>
      <div id="aria"><button aria-pressed="true">Hybrid</button><button aria-pressed="false">Remote</button></div>`;
    document.querySelector<HTMLTextAreaElement>('#text')!.value = 'Typed by hand';

    expect(
      readAnswers(document, [
        field('text'),
        field('select'),
        field('radio', { elementRole: 'radiogroup' }),
        field('aria', { elementRole: 'radiogroup' }),
      ]).map(({ fieldId, answer }) => [fieldId, answer]),
    ).toEqual([
      ['text', 'Typed by hand'],
      ['select', 'Two years'],
      ['radio', 'No'],
      ['aria', 'Hybrid'],
    ]);
  });

  it('leaves out what is empty, unreadable, gone or no question', () => {
    document.body.innerHTML = `
      <input id="empty" />
      <select id="unset"><option value="">Select…</option></select>
      <div id="many"><label><input type="checkbox" checked /> A</label><label><input type="checkbox" checked /> B</label></div>
      <input id="combo" role="combobox" value="Lis" />
      <input id="email" value="jane@example.com" />`;

    expect(
      readAnswers(document, [
        field('empty'),
        field('unset'),
        // One answer is one label; two can't be told apart from a label with a comma in it.
        field('many', { elementRole: 'checkboxgroup' }),
        // The text in a combobox may be a search that was never committed.
        field('combo', { elementRole: 'combobox' }),
        field('email', { category: 'email' }),
        field('gone'),
      ]),
    ).toEqual([]);
  });

  it('leaves out declarations djobi did not fill: they are the candidate’s to share', () => {
    document.body.innerHTML = '<input id="visa" value="Yes" />';
    const visa = field('visa', { label: 'Will you require visa sponsorship?' });
    expect(readAnswers(document, [visa])).toEqual([]);
    expect(readAnswers(document, [visa], new Set(['visa']))).toHaveLength(1);
  });

  it.each([
    'Do you identify as transgender?',
    'What is your sexual orientation?',
    'Are you a member of the LGBTQ+ community?',
    'What are your pronouns?',
    'Date of birth',
    'Religion',
    'Marital status',
  ])('leaves out “%s” when the candidate answered it by hand', (label) => {
    document.body.innerHTML = '<input id="own" value="Mine to share" />';
    expect(readAnswers(document, [field('own', { label })])).toEqual([]);
  });
});
