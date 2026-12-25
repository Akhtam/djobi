import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { BOOTSTRAP_USER_ID } from './bootstrapUser.js';
import { refreshJobKeys } from './refreshJobKeys.js';

const client = new PGlite();
const db = drizzle(client);

beforeAll(async () => {
  await migrate(db, { migrationsFolder: 'src/db/migrations' });
});
afterAll(() => client.close());

async function insert(jobUrl: string, jobKey: string | null) {
  await client.query(
    `INSERT INTO applications
       (user_id, company, role_title, job_url, job_key, job_info, tailored_resume, answers)
     VALUES ($1, 'Acme', 'Engineer', $2, $3, '{}', '{}', '[]')`,
    [BOOTSTRAP_USER_ID, jobUrl, jobKey],
  );
}

it('brings keys stored under older rules up to date, and changes nothing the next time', async () => {
  const workday = 'https://acme.wd5.myworkdayjobs.com';
  await insert(`${workday}/en-US/Careers/job/R1/apply/applyManually`, `${workday}/en-US/old-key`);
  await insert('https://example.com/jobs/legacy?utm_source=x', null);
  await insert('https://example.com/jobs/current', 'https://example.com/jobs/current');
  await insert('not a url', null);

  await expect(refreshJobKeys(db)).resolves.toBe(2);

  const { rows } = await client.query<{ job_key: string | null }>(
    'SELECT job_key FROM applications ORDER BY job_url',
  );
  expect(rows.map((row) => row.job_key)).toEqual([
    `${workday}/Careers/job/R1`,
    'https://example.com/jobs/current',
    'https://example.com/jobs/legacy',
    null,
  ]);
  await expect(refreshJobKeys(db)).resolves.toBe(0);
});
