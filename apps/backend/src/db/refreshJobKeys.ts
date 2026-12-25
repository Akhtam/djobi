/**
 * Re-derives `applications.job_key` from `job_url`. The key's rules live in `@djobi/shared` and can
 * change without a schema change; a stored key left on the old rules would never match a new one, and
 * the Duplicate Guard would miss an Application the candidate already sent.
 */
import { jobKeyForUrl } from '@djobi/shared';
import { eq } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { applications } from './schema.js';

/** Updates the rows whose key is out of date and returns how many there were. Safe to repeat. */
export async function refreshJobKeys(db: PgDatabase<PgQueryResultHKT>): Promise<number> {
  const rows = await db
    .select({ id: applications.id, jobUrl: applications.jobUrl, jobKey: applications.jobKey })
    .from(applications);

  let updated = 0;
  for (const { id, jobUrl, jobKey } of rows) {
    const current = jobKeyForUrl(jobUrl);
    if (current === jobKey) continue;
    await db.update(applications).set({ jobKey: current }).where(eq(applications.id, id));
    updated++;
  }
  return updated;
}
