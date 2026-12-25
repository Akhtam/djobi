/**
 * Which frames of a tab may receive the candidate's details. The content script runs in every frame,
 * ads included, and any of them can hold something that looks like an application form.
 */

/** Applicant tracking systems whose forms employers embed. Subdomains count. */
const ATS_DOMAINS = [
  'greenhouse.io',
  'ashbyhq.com',
  'lever.co',
  'smartrecruiters.com',
  'workable.com',
  'icims.com',
  'myworkdayjobs.com',
];

function parse(url: string | undefined): URL | null {
  try {
    const parsed = new URL(url ?? '');
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null;
  } catch {
    return null;
  }
}

function isWithin(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/** `url`'s origin, or `null` when it isn't a web page. */
export function webOrigin(url: string | undefined): string | null {
  return parse(url)?.origin ?? null;
}

/**
 * Whether an embedded frame at `frameUrl` may be filled on the page at `pageUrl` without asking: it
 * is the page's own host or a subdomain of it, a known ATS, or one the candidate approved. Sibling
 * subdomains (`jobs.acme.com` in `www2.acme.com`) are asked about, because telling them from two
 * tenants of one host (`a.github.io`, `b.github.io`) takes a public-suffix list.
 */
export function isTrustedFrame(
  frameUrl: string | undefined,
  pageUrl: string | undefined,
  approvedOrigins: readonly string[],
): boolean {
  const frame = parse(frameUrl);
  if (!frame) return false;
  if (approvedOrigins.includes(frame.origin)) return true;
  if (frame.protocol === 'https:' && ATS_DOMAINS.some((ats) => isWithin(frame.hostname, ats))) {
    return true;
  }

  const page = parse(pageUrl);
  if (!page || (page.protocol === 'https:' && frame.protocol !== 'https:')) return false;
  return isWithin(frame.hostname, page.hostname.replace(/^www\./, ''));
}
