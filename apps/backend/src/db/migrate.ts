/**
 * Applies `src/db/migrations` with drizzle-orm's runtime migrator, then brings stored Job Keys up to
 * date (`refreshJobKeys.ts`). The one way to migrate: `pnpm db:migrate` runs this file, and Docker
 * Compose's one-shot `migrate` service runs its build. Both `src/` and `dist/` sit two levels below
 * the package root, so the folder resolves from either.
 */
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { refreshJobKeys } from './refreshJobKeys.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    'DATABASE_URL is not set — copy apps/backend/.env.example to .env and fill it in.',
  );
}

const migrationsFolder = fileURLToPath(new URL('../../src/db/migrations', import.meta.url));
const pool = new Pool({ connectionString: databaseUrl });
try {
  const db = drizzle(pool);
  await migrate(db, { migrationsFolder });
  console.log('Migrations applied.');
  const updated = await refreshJobKeys(db);
  if (updated > 0) console.log(`Updated ${updated} Job Keys.`);
} finally {
  await pool.end();
}
