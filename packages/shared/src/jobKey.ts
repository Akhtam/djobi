/**
 * A URL identity for a *job posting*, stable across that posting's ATS screens and ad-link query
 * params. The extension scopes Job Context to it; the backend stores it and matches the Duplicate
 * Guard on it. Shared so both sides derive it identically.
 *
 * Stored keys follow this file: `apps/backend/src/db/migrate.ts` re-derives them on every migration
 * run, so a change here needs no migration of its own.
 */

/** `/application` (Ashby), `/apply` (Lever, Workday) and the way in Workday adds after `/apply`. */
const APPLICATION_ROUTE =
  /\/(?:application|apply(?:\/(?:applyManually|autofillWithResume|useMyLastApplication))?)$/i;
const TRACKING_PARAMS = new Set([
  'gh_src',
  'source',
  'lever-source',
  'lever-origin',
  'fbclid',
  'gclid',
  'msclkid',
  'trk',
]);
/** Params that usually say where a link was found, but on some sites number the job. */
const AMBIGUOUS_PARAMS = new Set(['ref', 'src']);

/** Rewrites the addresses Greenhouse gives one posting to `boards.…/<board>/jobs/<id>`. */
function normalizeGreenhouse(url: URL): void {
  if (!/^(?:job-)?boards\.(?:eu\.)?greenhouse\.io$/.test(url.hostname)) return;
  url.hostname = url.hostname.replace(/^job-/, '');

  const board = url.searchParams.get('for');
  const token = url.searchParams.get('token');
  if (url.pathname === '/embed/job_app' && board && token) {
    url.pathname = `/${board}/jobs/${token}`;
    url.searchParams.delete('for');
    url.searchParams.delete('token');
  }
}

/** Drops the language Workday puts first in the path, which its links include only sometimes. */
function normalizeWorkday(url: URL): void {
  if (!url.hostname.endsWith('.myworkdayjobs.com')) return;
  url.pathname = url.pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, '');
}

function normalizeRoute(url: URL): void {
  url.pathname = url.pathname.replace(/\/+$/, '').replace(APPLICATION_ROUTE, '') || '/';
  const segments = url.pathname.split('/');
  for (const [key, value] of [...url.searchParams]) {
    const name = key.toLowerCase();
    if (
      name.startsWith('utm_') ||
      TRACKING_PARAMS.has(name) ||
      (AMBIGUOUS_PARAMS.has(name) && !/\d/.test(value)) ||
      (name === 'gh_jid' && segments.includes(value))
    ) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
}

/**
 * A URL identity for the job rather than the current ATS screen: strips application-route suffixes,
 * tracking params and the known alternative addresses of Greenhouse and Workday, but keeps the rest
 * of the path and any query param that may name the job, so distinct postings stay distinct.
 *
 * @returns The key, or `null` if `value` is absent or not an http(s) URL.
 */
export function jobKeyForUrl(value: string | null | undefined): string | null {
  if (!value) return null;

  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

    // Plain fragments are anchors and dropped; `#/…` and `#!/…` are SPA routes that identify a job.
    const hashRoutePrefix = url.hash.startsWith('#!/')
      ? '#!'
      : url.hash.startsWith('#/')
        ? '#'
        : null;
    let hashRoute = '';
    if (hashRoutePrefix) {
      const route = new URL(url.hash.slice(hashRoutePrefix.length), 'https://hash-route.invalid');
      normalizeRoute(route);
      hashRoute = `${hashRoutePrefix}${route.pathname}${route.search}`;
    }

    url.hash = '';
    normalizeGreenhouse(url);
    normalizeWorkday(url);
    normalizeRoute(url);
    return `${url.toString()}${hashRoute}`;
  } catch {
    return null;
  }
}

/** Whether two browser URLs are screens belonging to the same job posting. */
export function isSameJobUrl(
  first: string | null | undefined,
  second: string | null | undefined,
): boolean {
  const firstKey = jobKeyForUrl(first);
  const secondKey = jobKeyForUrl(second);
  return firstKey !== null && secondKey !== null && firstKey === secondKey;
}
