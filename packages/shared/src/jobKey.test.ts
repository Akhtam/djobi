import { describe, expect, it } from 'vitest';
import { isSameJobUrl, jobKeyForUrl } from './jobKey.js';

describe('jobKeyForUrl', () => {
  it('treats Ashby overview and application routes as the same job', () => {
    const overview = 'https://jobs.ashbyhq.com/acme/9f8b1c2d';
    const application = 'https://jobs.ashbyhq.com/acme/9f8b1c2d/application';

    expect(jobKeyForUrl(application)).toBe(jobKeyForUrl(overview));
    expect(isSameJobUrl(overview, application)).toBe(true);
  });

  it('treats Lever posting and apply routes as the same job', () => {
    expect(
      isSameJobUrl('https://jobs.lever.co/acme/role-1', 'https://jobs.lever.co/acme/role-1/apply'),
    ).toBe(true);
  });

  it('does not carry context to another posting on the same ATS', () => {
    expect(
      isSameJobUrl(
        'https://jobs.ashbyhq.com/acme/role-1/application',
        'https://jobs.ashbyhq.com/acme/role-2',
      ),
    ).toBe(false);
  });

  it('preserves hash-based SPA routes so different jobs do not share context', () => {
    expect(
      isSameJobUrl('https://careers.example.com/#/jobs/1', 'https://careers.example.com/#/jobs/2'),
    ).toBe(false);
    expect(
      isSameJobUrl(
        'https://careers.example.com/#/jobs/1',
        'https://careers.example.com/#/jobs/1/application',
      ),
    ).toBe(true);
  });

  it('preserves a hash-bang SPA route, the other shape a hash-routed board uses', () => {
    expect(jobKeyForUrl('https://careers.acme.com/#!/jobs/1')).not.toBe(
      jobKeyForUrl('https://careers.acme.com/#!/jobs/2'),
    );
    expect(jobKeyForUrl('https://careers.acme.com/#!/jobs/1?utm_source=x')).toBe(
      jobKeyForUrl('https://careers.acme.com/#!/jobs/1'),
    );
  });

  /**
   * `null` is what the Duplicate Guard falls back on: a row whose `jobUrl` has no derivable
   * identity is matched by its exact URL instead, exactly as well as it was before keys existed.
   */
  it.each([
    ['a string that is not a URL', 'not a url'],
    ['a scheme a posting is never served over', 'chrome-extension://abc/panel.html'],
    ['a file URL', 'file:///Users/jane/posting.html'],
    ['nothing at all', null],
  ])('has no key for %s', (_label, url) => {
    expect(jobKeyForUrl(url)).toBeNull();
  });

  it('still ignores ordinary document anchors', () => {
    expect(
      isSameJobUrl(
        'https://careers.example.com/jobs/1#requirements',
        'https://careers.example.com/jobs/1#qualifications',
      ),
    ).toBe(true);
  });

  it('ignores tracking parameters without discarding meaningful query parameters', () => {
    expect(
      isSameJobUrl(
        'https://careers.example.com/job?id=42&utm_source=linkedin',
        'https://careers.example.com/job?id=42',
      ),
    ).toBe(true);
    expect(
      isSameJobUrl(
        'https://careers.example.com/job?id=42',
        'https://careers.example.com/job?id=43',
      ),
    ).toBe(false);
  });

  const workday = 'https://acme.wd5.myworkdayjobs.com';
  const posting = `${workday}/en-US/Careers/job/Berlin/Engineer_R123`;

  it.each([
    ['a Workday manual application', posting, `${posting}/apply/applyManually`],
    ['a Workday resume autofill', posting, `${posting}/apply/autofillWithResume`],
    ['a Workday repeat application', posting, `${posting}/apply/useMyLastApplication`],
    ['a Workday link without its language', posting, `${workday}/Careers/job/Berlin/Engineer_R123`],
    [
      "Greenhouse's two board hosts",
      'https://boards.greenhouse.io/acme/jobs/42',
      'https://job-boards.greenhouse.io/acme/jobs/42',
    ],
    [
      "Greenhouse's EU hosts",
      'https://boards.eu.greenhouse.io/acme/jobs/42',
      'https://job-boards.eu.greenhouse.io/acme/jobs/42',
    ],
    [
      'an embedded Greenhouse form',
      'https://boards.greenhouse.io/acme/jobs/42',
      'https://boards.greenhouse.io/embed/job_app?for=acme&token=42',
    ],
    [
      'a gh_jid that repeats the path',
      'https://job-boards.greenhouse.io/acme/jobs/42',
      'https://job-boards.greenhouse.io/acme/jobs/42?gh_jid=42',
    ],
    [
      'where the link was found',
      'https://careers.example.com/jobs/42',
      'https://careers.example.com/jobs/42?ref=linkedin&fbclid=abc123&gclid=x9',
    ],
  ])('treats %s as the same job', (_label, first, second) => {
    expect(isSameJobUrl(first, second)).toBe(true);
  });

  it.each([
    [
      'two Workday requisitions',
      `${workday}/en-US/Careers/job/Berlin/Engineer_R123`,
      `${workday}/en-US/Careers/job/Berlin/Engineer_R124`,
    ],
    [
      'two Workday sites of one company',
      `${workday}/en-US/Careers/job/Berlin/Engineer_R123`,
      `${workday}/en-US/Interns/job/Berlin/Engineer_R123`,
    ],
    [
      'a gh_jid that is the only thing naming the job',
      'https://example.com/careers?gh_jid=42',
      'https://example.com/careers?gh_jid=43',
    ],
    [
      'a ref that is a job number',
      'https://example.com/apply-here?ref=ENG-12',
      'https://example.com/apply-here?ref=ENG-13',
    ],
    [
      'two embedded Greenhouse forms',
      'https://boards.greenhouse.io/embed/job_app?for=acme&token=42',
      'https://boards.greenhouse.io/embed/job_app?for=acme&token=43',
    ],
    [
      'a language-like path outside Workday',
      'https://example.com/en-US/jobs/1',
      'https://example.com/de-DE/jobs/1',
    ],
  ])('keeps apart %s', (_label, first, second) => {
    expect(isSameJobUrl(first, second)).toBe(false);
  });
});
