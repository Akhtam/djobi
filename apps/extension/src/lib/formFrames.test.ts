import { describe, expect, it } from 'vitest';
import { isTrustedFrame, webOrigin } from './formFrames';

const PAGE = 'https://www.acme.com/careers/1';

describe('isTrustedFrame', () => {
  it.each([
    ['the same host', 'https://www.acme.com/apply'],
    ['a subdomain of the site', 'https://careers.acme.com/apply'],
    ['a known ATS', 'https://job-boards.greenhouse.io/embed/job_app'],
    ["an ATS's own domain", 'https://greenhouse.io/x'],
  ])('trusts %s', (_name, url) => {
    expect(isTrustedFrame(url, PAGE, [])).toBe(true);
  });

  it.each([
    ['another site', 'https://ads.example.net/form'],
    ['a name that only ends like an ATS', 'https://evilgreenhouse.io/x'],
    ['a name that only starts like an ATS', 'https://greenhouse.io.example.net/x'],
    ['a name that only ends like the page', 'https://notacme.com/x'],
    ['an ATS name in the credentials', 'https://greenhouse.io@example.net/x'],
    ['an ATS without TLS', 'http://jobs.lever.co/acme'],
    ['the same host without TLS', 'http://www.acme.com/apply'],
    ['no address', undefined],
    ['a page with no host', 'about:srcdoc'],
  ])('does not trust %s', (_name, url) => {
    expect(isTrustedFrame(url, PAGE, [])).toBe(false);
  });

  it('does not trust another tenant of a shared host', () => {
    expect(isTrustedFrame('https://b.github.io/x', 'https://a.github.io/jobs', [])).toBe(false);
  });

  it('trusts exactly the origin that was approved', () => {
    const approved = ['https://forms.example.net'];
    expect(isTrustedFrame('https://forms.example.net/a?b', PAGE, approved)).toBe(true);
    expect(isTrustedFrame('https://x.forms.example.net/a', PAGE, approved)).toBe(false);
    expect(isTrustedFrame('http://forms.example.net/a', PAGE, approved)).toBe(false);
  });
});

describe('webOrigin', () => {
  it('is null for anything that is not a web page', () => {
    expect(webOrigin('https://acme.com/a')).toBe('https://acme.com');
    expect(webOrigin('data:text/html,x')).toBeNull();
    expect(webOrigin(undefined)).toBeNull();
  });
});
