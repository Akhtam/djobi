/**
 * The recorded address together with Better Auth's real limiter in production mode, since what
 * matters is who shares a sign-in limit with whom.
 */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db/client.js', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const schema = await import('./db/schema.js');
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: new URL('./db/migrations', import.meta.url).pathname });
  return { db };
});

const PROXY = '10.0.0.2';

beforeEach(() => {
  // Better Auth reads both when first imported.
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'production');
});
afterEach(() => vi.unstubAllEnvs());

/** Signs in with a wrong password; `status` is 401 when allowed and 429 when limited. */
async function signInFrom(): Promise<
  (peer: string | undefined, forwardedFor?: string) => Promise<number>
> {
  const { auth } = await import('./auth.js');
  const { recordClientAddress } = await import('./clientAddress.js');
  let peer: string | undefined;
  const app = new Hono();
  app.use(recordClientAddress(() => peer));
  app.post('/api/auth/*', (c) => auth.handler(c.req.raw));

  return async (from, forwardedFor) => {
    peer = from;
    const res = await app.request('http://127.0.0.1:5391/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
      },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong password' }),
    });
    return res.status;
  };
}

// The limiter's store outlives `resetModules`, so each case uses its own addresses.
describe('sign-in rate limit', () => {
  it('ignores X-Forwarded-For from a client that connects directly', async () => {
    const signIn = await signInFrom();

    const statuses = [];
    for (let i = 1; i <= 4; i++) statuses.push(await signIn('203.0.113.7', `198.51.100.${i}`));

    expect(statuses).toEqual([401, 401, 401, 429]);
    expect(await signIn('203.0.113.8')).toBe(401);
  });

  it('separates clients behind a trusted proxy, whatever they claim', async () => {
    vi.stubEnv('TRUSTED_PROXIES', `${PROXY}, 10.0.1.0/24`);
    const signIn = await signInFrom();

    const statuses = [];
    for (let i = 1; i <= 4; i++) {
      statuses.push(await signIn(PROXY, `198.51.100.${i}, 203.0.114.7, 10.0.1.9`));
    }

    expect(statuses).toEqual([401, 401, 401, 429]);
    expect(await signIn(PROXY, '203.0.114.8, 10.0.1.9')).toBe(401);
  });

  it('limits an untrusted peer by its own address when proxies are configured', async () => {
    vi.stubEnv('TRUSTED_PROXIES', PROXY);
    const signIn = await signInFrom();

    const statuses = [];
    for (let i = 1; i <= 4; i++) statuses.push(await signIn('203.0.115.7', `198.51.100.${i}`));

    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('does not believe the header when the peer address is unknown', async () => {
    const signIn = await signInFrom();

    const statuses = [];
    for (let i = 1; i <= 4; i++) statuses.push(await signIn(undefined, `198.51.100.${i}`));

    expect(statuses).toEqual([401, 401, 401, 429]);
  });
});
