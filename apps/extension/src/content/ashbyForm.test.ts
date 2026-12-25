/**
 * Detection, enrichment and filling against **real, captured Ashby postings**:
 * `__fixtures__/notion-ashby.html` with `__fixtures__/notion-ashby-api.json` (what the oracle's
 * query answers for it), and `__fixtures__/ashby-ashby.html`, whose resume is optional. Covers
 * markup nobody would invent — a hidden checkbox behind the Yes/No buttons, a second, unlabeled
 * file input, and `required` stated on some controls only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { DetectedField } from '@djobi/shared';
import { enrichWithApiOracle } from '../background/apiDetectors';
import { detectFields } from './detectFields';
import { fillForm, fillPage } from './fillForm';
import { readAnswers } from './readAnswers';

const POSTING = 'https://jobs.ashbyhq.com/notion/1fc309c8-da20-4ff2-84c7-8b863ece2b0a';

const FAST = { settleMs: 0, optionWaitAttempts: 2, optionWaitIntervalMs: 0 };

function fixture(name: string): string {
  return readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf8');
}

function detect(name = 'notion-ashby.html'): DetectedField[] {
  document.body.innerHTML = fixture(name);
  return detectFields(document);
}

/** The one field whose label contains `needle`; throws rather than asserting on nothing. */
function find(fields: DetectedField[], needle: string): DetectedField {
  const matches = fields.filter((field) => field.label.includes(needle));
  if (matches.length !== 1) throw new Error(`${matches.length} fields match "${needle}", wanted 1`);
  return matches[0]!;
}

/** The two buttons behave as on the live page: pressing one marks it and clears the other. */
function wireYesNoButtons(): void {
  for (const button of document.querySelectorAll('button[aria-pressed]')) {
    button.addEventListener('click', () => {
      for (const other of button.parentElement!.querySelectorAll('button'))
        other.setAttribute('aria-pressed', String(other === button));
    });
  }
}

function answering(body: string = fixture('notion-ashby-api.json')) {
  return vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => new Response(body, { status: 200 }),
  ) as Mock<(url: string, init?: RequestInit) => Promise<Response>> & typeof fetch;
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a live Ashby posting's application form", () => {
  it('offers Yes and No as the choices of a Yes/No question', () => {
    const field = find(detect(), 'sponsor an immigration case');

    expect(field.options?.map((option) => option.label)).toEqual(['Yes', 'No']);
    expect(field).toMatchObject({ category: 'question', elementRole: 'radiogroup' });
  });

  it('answers a Yes/No question, and reads the answer back', async () => {
    const fields = detect();
    wireYesNoButtons();
    const field = find(fields, 'work from our offices');

    expect(await fillForm(document, fields, { [field.id]: 'No' }, FAST)).toEqual([field.id]);
    expect(readAnswers(document, fields)).toMatchObject([{ fieldId: field.id, answer: 'No' }]);
  });

  it('reports each question once, and none for the captcha', () => {
    expect(detect().map((field) => field.label)).toEqual([
      '', // the "Autofill from resume" upload
      'Full Name',
      'Email',
      'Phone',
      'Resume',
      'LinkedIn Profile',
      'Location',
      'What pronouns would you like our team to use when addressing you?',
      expect.stringMatching(/^We work from our offices/),
      expect.stringMatching(/^Will you now or in the future require Notion to sponsor/),
      'How did you hear about this opportunity? (select all that apply)',
      'Gender',
      'Race',
      'Veteran Status',
    ]);
  });

  it('attaches the resume to the Resume question, not the autofill upload, when it is optional', async () => {
    const fields = detect('ashby-ashby.html');
    const resume = find(fields, 'Resume');
    expect(resume.required).toBe(false);

    const file = new File(['%PDF'], 'resume.pdf', { type: 'application/pdf' });
    const result = await fillPage(document, fields, {}, file, FAST);

    expect(result).toMatchObject({ resumeAttached: true });
    const holding = [...document.querySelectorAll<HTMLInputElement>('input[type="file"]')].filter(
      (input) => input.files?.length,
    );
    expect(holding.map((input) => input.id)).toEqual(['_systemfield_resume']);
  });

  it.each([
    ['the application page', `${POSTING}/application`],
    ['the overview', POSTING],
    ["the form embedded in a company's own site", `${POSTING}/application?embed=js`],
  ])('learns which questions are required from the schema, on %s', async (_name, url) => {
    const fields = detect();
    const enriched = await enrichWithApiOracle(url, fields, answering());

    // The page marks these with a style only.
    for (const needle of ['Location', 'work from our offices', 'sponsor an immigration case']) {
      expect(find(fields, needle).required).toBe(false);
      expect(find(enriched, needle).required).toBe(true);
    }
    expect(find(enriched, 'How did you hear').required).toBe(false);
    // The page's own choices, still tied to their elements.
    expect(find(enriched, 'sponsor an immigration case').options).toEqual(
      find(fields, 'sponsor an immigration case').options,
    );
    expect(find(enriched, 'What pronouns').options).toEqual(find(fields, 'What pronouns').options);
  });

  it('asks for the posting the URL names', async () => {
    const fetchImpl = answering();
    await enrichWithApiOracle(
      'https://jobs.ashbyhq.com/Acme%20Labs/9b9df4e6-0f3c-4a0c-9d35-4c4f8e1f2a11/application',
      detect(),
      fetchImpl,
    );

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    expect(JSON.parse(init!.body as string).variables).toEqual({
      organizationHostedJobsPageName: 'Acme Labs',
      jobPostingId: '9b9df4e6-0f3c-4a0c-9d35-4c4f8e1f2a11',
    });
  });

  it('asks once per posting, and again for another posting at the same endpoint', async () => {
    const fetchImpl = answering();
    const fields = detect();
    await enrichWithApiOracle(POSTING, fields, fetchImpl);
    await enrichWithApiOracle(`${POSTING}/application`, fields, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const other = 'https://jobs.ashbyhq.com/notion/939da8ac-3f55-4e23-8b13-ed4867a8f4e0';
    await enrichWithApiOracle(other, fields, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a job list', 'https://jobs.ashbyhq.com/notion'],
    ['a path that is not a posting', 'https://jobs.ashbyhq.com/notion/form/some-form'],
    [
      'a malformed company name',
      'https://jobs.ashbyhq.com/%E0%A4%A/1fc309c8-da20-4ff2-84c7-8b863ece2b0a',
    ],
    [
      'a look-alike host',
      'https://jobs.ashbyhq.com.evil.example/notion/1fc309c8-da20-4ff2-84c7-8b863ece2b0a',
    ],
  ])('asks nothing for %s', async (_name, url) => {
    const fetchImpl = answering();
    const fields = detect();
    expect(await enrichWithApiOracle(url, fields, fetchImpl)).toBe(fields);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['a removed posting', '{"data":{"jobPosting":null}}'],
    ['a rejected query', '{"errors":[{"message":"Cannot query field"}]}'],
  ])('keeps the scanned form for %s', async (_name, body) => {
    const fields = detect();
    expect(await enrichWithApiOracle(POSTING, fields, answering(body))).toEqual(fields);
  });

  it('takes the choices of a dropdown that is still closed from the schema, but not hidden questions', async () => {
    const entry = (title: string, isHidden: boolean) => ({
      isRequired: true,
      isHidden,
      field: { title, type: 'ValueSelect', selectableValues: [{ label: 'Berlin', value: 'b' }] },
    });
    const body = JSON.stringify({
      data: {
        jobPosting: {
          applicationForm: {
            sections: [
              { isHidden: null, fieldEntries: [entry('Office', false), entry('Internal', true)] },
            ],
          },
          surveyForms: [],
        },
      },
    });
    document.body.innerHTML =
      '<label for="a">Office</label><input id="a" role="combobox"><label for="b">Internal</label><input id="b" role="combobox">';
    const enriched = await enrichWithApiOracle(POSTING, detectFields(document), answering(body));

    expect(enriched).toMatchObject([
      { label: 'Office', required: true, options: [{ label: 'Berlin', selector: null }] },
      { label: 'Internal', required: false },
    ]);
  });
});
