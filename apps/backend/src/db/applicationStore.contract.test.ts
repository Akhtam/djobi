/**
 * One suite run against both `ApplicationStore` adapters — in-memory and Postgres (PGlite) — so
 * they agree on ordering, duplicate matching, which fields a write leaves alone, and per-user
 * isolation. Adapter-specific behavior (dropping an unreadable row from a list) stays in
 * `database.integration.test.ts`.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Application, NewApplication } from '@djobi/shared';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./client.js', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const schema = await import('./schema.js');
  const contractClient = new PGlite();
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const db = drizzle(contractClient, { schema });
  const applyMigrations = () => migrate(db, { migrationsFolder: 'src/db/migrations' });
  return { db, contractClient, applyMigrations };
});

const { inMemoryApplicationStore } = await import('./applicationStore.js');
const { postgresApplicationStore } = await import('./postgresApplicationStore.js');
const { BOOTSTRAP_USER_ID } = await import('./bootstrapUser.js');
const { contractClient, applyMigrations } = (await import('./client.js')) as unknown as {
  contractClient: PGlite;
  applyMigrations: () => Promise<void>;
};

/** The user every non-scoping test in this suite writes and reads as. */
const USER_A = BOOTSTRAP_USER_ID;
/** A second account, present only in the "user scoping" block below. */
const USER_B = '00000000-0000-4000-8000-000000000099';

beforeAll(async () => {
  // The real migrations, so this suite also proves they apply and match `schema.ts`.
  await applyMigrations();
  await contractClient.query('INSERT INTO users (id) VALUES ($1)', [USER_B]);
});

const JOB_INFO = {
  company: 'Acme',
  team: 'Platform',
  roleTitle: 'Engineer',
  seniority: 'Senior',
  location: 'Remote',
  requirements: [],
  keywords: [],
};

/** A `NewApplication` as the routes hand one over — every default already applied by zod. */
function newApplication(overrides: Partial<NewApplication> = {}): NewApplication {
  return {
    company: 'Acme',
    roleTitle: 'Engineer',
    jobUrl: 'https://example.com/jobs/1',
    jobInfo: JOB_INFO,
    tailoredResume: { skills: ['TypeScript'], workExperience: [] },
    answers: [],
    source: 'autofill',
    stage: 'applied',
    notes: [],
    ...overrides,
  };
}

/**
 * Waits 2ms so both adapters order the next write the same way (they break `created_at` ties
 * differently).
 */
function afterAMoment(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 2));
}

const ADAPTERS = [
  ['in-memory', async () => inMemoryApplicationStore()],
  [
    'postgres',
    async () => {
      await contractClient.exec('TRUNCATE applications;');
      return postgresApplicationStore;
    },
  ],
] as const;

describe.each(ADAPTERS)('ApplicationStore contract — %s', (_name, freshStore) => {
  let store: Awaited<ReturnType<typeof freshStore>>;

  beforeEach(async () => {
    store = await freshStore();
  });

  it('assigns an id and a createdAt on create, and reads the row back by that id', async () => {
    const { id } = await store.create(USER_A, newApplication({ company: 'Globex' }));

    const stored = await store.byId(USER_A, id);
    expect(stored).toMatchObject({ id, company: 'Globex', jobUrl: 'https://example.com/jobs/1' });
    expect(stored?.createdAt).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(stored!.createdAt))).toBe(false);
  });

  it('defaults a created application to applied, autofill and no notes', async () => {
    const { id } = await store.create(USER_A, newApplication());

    expect(await store.byId(USER_A, id)).toMatchObject({
      stage: 'applied',
      source: 'autofill',
      notes: [],
    });
  });

  it('answers null for an id no row has', async () => {
    expect(await store.byId(USER_A, '00000000-0000-4000-8000-0000000000ff')).toBeNull();
  });

  describe('a repeated idempotency key', () => {
    it('writes no second row, and saves what the candidate changed before retrying', async () => {
      const first = await store.create(
        USER_A,
        newApplication({ company: 'First attempt', rawDescription: 'Old text' }),
        'retry-key',
      );
      const second = await store.create(
        USER_A,
        newApplication({ company: 'Corrected', rawDescription: 'New text' }),
        'retry-key',
      );

      expect(second.id).toBe(first.id);
      expect(second.application).toMatchObject({ company: 'Corrected' });
      expect((await store.list(USER_A)).map((row) => row.id)).toEqual([first.id]);
      expect(await store.byId(USER_A, first.id)).toMatchObject({
        company: 'Corrected',
        rawDescription: 'New text',
      });
    });

    it('changes nothing when the retry is identical', async () => {
      const first = await store.create(USER_A, newApplication(), 'retry-key');
      const second = await store.create(USER_A, newApplication(), 'retry-key');

      expect(second).toEqual(first);
    });

    it('leaves stage, notes, source and createdAt as the record has them', async () => {
      const { id } = await store.create(USER_A, newApplication({ source: 'manual' }), 'retry-key');
      await store.setStage(USER_A, id, 'onsite');
      await store.appendNote(USER_A, id, { category: 'general', text: 'Kept' });
      const before = (await store.byId(USER_A, id))!;
      await afterAMoment();

      await store.create(
        USER_A,
        newApplication({ company: 'Corrected', source: 'autofill', stage: 'applied', notes: [] }),
        'retry-key',
      );

      expect(await store.byId(USER_A, id)).toEqual({ ...before, company: 'Corrected' });
    });

    it('re-derives the job key, so the guard matches the corrected url', async () => {
      await store.create(
        USER_A,
        newApplication({ jobUrl: 'https://example.com/jobs/1' }),
        'retry-key',
      );
      await store.create(
        USER_A,
        newApplication({ jobUrl: 'https://example.com/jobs/42' }),
        'retry-key',
      );

      const count = async (url: string) => (await store.duplicateSummary(USER_A, url)).count;
      expect(await count('https://example.com/jobs/42?utm_source=x')).toBe(1);
      expect(await count('https://example.com/jobs/1')).toBe(0);
    });

    it("never touches another user's row under the same key", async () => {
      const mine = await store.create(USER_A, newApplication({ company: 'Mine' }), 'shared-key');
      const theirs = await store.create(
        USER_B,
        newApplication({ company: 'Theirs' }),
        'shared-key',
      );

      expect(theirs.id).not.toBe(mine.id);
      expect(await store.byId(USER_A, mine.id)).toMatchObject({ company: 'Mine' });
    });
  });

  it('lists without the fields only one Application at a time shows, which byId still has', async () => {
    const { id } = await store.create(
      USER_A,
      newApplication({ rawDescription: 'The whole posting', extractionVersion: 'v1' }),
    );

    const [listed] = await store.list(USER_A);

    expect(listed).toMatchObject({ id, company: 'Acme', jobInfo: JOB_INFO });
    for (const field of ['rawDescription', 'extractionVersion', 'bulletProvenance'])
      expect(listed).not.toHaveProperty(field);
    expect(await store.byId(USER_A, id)).toMatchObject({
      rawDescription: 'The whole posting',
      extractionVersion: 'v1',
    });
  });

  /** Ids come straight from URLs, and Postgres raises on comparing its uuid column with one of these. */
  describe.each(['not-a-uuid', '1', '00000000-0000-4000-8000-00000000000', "' OR 1=1 --"])(
    'an id no row could have (%s)',
    (id) => {
      it.each([
        ['byId', () => store.byId(USER_A, id)],
        ['setStage', () => store.setStage(USER_A, id, 'rejected')],
        ['appendNote', () => store.appendNote(USER_A, id, { category: 'general', text: 'x' })],
        ['deleteNote', () => store.deleteNote(USER_A, id, 'some-note')],
        ['deleteApplication', () => store.deleteApplication(USER_A, id)],
        [
          'replaceSnapshot',
          () => {
            const { source: _s, stage: _g, notes: _n, ...snapshot } = newApplication();
            return store.replaceSnapshot(USER_A, id, snapshot);
          },
        ],
      ])('%s answers null, as for any missing row', async (_method, call) => {
        await store.create(USER_A, newApplication());

        await expect(call()).resolves.toBeNull();
        expect(await store.list(USER_A)).toHaveLength(1);
      });
    },
  );

  it('two keyless creates never collide, matching a caller with nothing to retry', async () => {
    const first = await store.create(USER_A, newApplication({ company: 'First' }));
    const second = await store.create(USER_A, newApplication({ company: 'Second' }));

    expect(second.id).not.toBe(first.id);
    expect((await store.list(USER_A)).map((row) => row.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });

  it('treats an empty idempotency key as absent', async () => {
    const first = await store.create(USER_A, newApplication({ company: 'First' }), '');
    const second = await store.create(USER_A, newApplication({ company: 'Second' }), '');

    expect(second.id).not.toBe(first.id);
  });

  it('the same idempotency key is scoped per user, not shared across accounts', async () => {
    const forA = await store.create(USER_A, newApplication({ company: 'A' }), 'shared-key');
    const forB = await store.create(USER_B, newApplication({ company: 'B' }), 'shared-key');

    expect(forB.id).not.toBe(forA.id);
    expect(await store.byId(USER_A, forA.id)).toMatchObject({ company: 'A' });
    expect(await store.byId(USER_B, forB.id)).toMatchObject({ company: 'B' });
  });

  it('lists every application, most recently created first', async () => {
    const first = await store.create(USER_A, newApplication({ company: 'First' }));
    await afterAMoment();
    const second = await store.create(USER_A, newApplication({ company: 'Second' }));

    expect((await store.list(USER_A)).map((row) => row.id)).toEqual([second.id, first.id]);
  });

  it('lists by exact job url, and excludes a posting reached through a different one', async () => {
    const exact = await store.create(
      USER_A,
      newApplication({ jobUrl: 'https://example.com/jobs/7' }),
    );
    await store.create(
      USER_A,
      newApplication({ jobUrl: 'https://example.com/jobs/7?utm_source=ad' }),
    );

    expect(
      (await store.byJobUrl(USER_A, 'https://example.com/jobs/7')).map((row) => row.id),
    ).toEqual([exact.id]);
  });

  describe('duplicateSummary', () => {
    it('answers a zero count and no latest when nothing matches', async () => {
      expect(await store.duplicateSummary(USER_A, 'https://example.com/jobs/none')).toEqual({
        count: 0,
        latest: null,
      });
    });

    it('matches a posting revisited through a tracking parameter, and counts both', async () => {
      await store.create(USER_A, newApplication({ jobUrl: 'https://example.com/jobs/9' }));
      await afterAMoment();
      const newest = await store.create(
        USER_A,
        newApplication({ company: 'Newest', jobUrl: 'https://example.com/jobs/9?gh_src=ad' }),
      );

      const summary = await store.duplicateSummary(
        USER_A,
        'https://example.com/jobs/9?utm_source=x',
      );

      expect(summary.count).toBe(2);
      expect(summary.latest).toMatchObject({ id: newest.id, company: 'Newest', stage: 'applied' });
    });

    it('reports the newest match, and its current stage rather than its stage at save time', async () => {
      const older = await store.create(
        USER_A,
        newApplication({ jobUrl: 'https://example.com/jobs/11' }),
      );
      await store.setStage(USER_A, older.id, 'rejected');

      const summary = await store.duplicateSummary(USER_A, 'https://example.com/jobs/11');

      expect(summary).toMatchObject({ count: 1, latest: { id: older.id, stage: 'rejected' } });
    });

    it('says when the candidate applied, which may be long after the job was saved', async () => {
      const { id, application } = await store.create(USER_A, newApplication({ stage: 'saved' }));
      const latest = async () =>
        (await store.duplicateSummary(USER_A, 'https://example.com/jobs/1')).latest;
      expect(await latest()).toMatchObject({ createdAt: application!.createdAt, appliedAt: null });

      await afterAMoment();
      await store.setStage(USER_A, id, 'applied');
      const sentAt = (await store.byId(USER_A, id))!.stageHistory[1]!.at;
      await afterAMoment();
      await store.setStage(USER_A, id, 'onsite');
      expect(await latest()).toMatchObject({
        createdAt: application!.createdAt,
        appliedAt: sentAt,
      });
    });

    it('puts an application already sent ahead of a newer one only saved for later', async () => {
      const sent = await store.create(USER_A, newApplication({ stage: 'applied' }));
      await afterAMoment();
      await store.create(USER_A, newApplication({ stage: 'saved' }));

      expect(await store.duplicateSummary(USER_A, 'https://example.com/jobs/1')).toMatchObject({
        count: 1,
        latest: { id: sent.id, stage: 'applied' },
      });
    });

    it('still finds one that is only saved', async () => {
      const saved = await store.create(USER_A, newApplication({ stage: 'saved' }));
      expect(await store.duplicateSummary(USER_A, 'https://example.com/jobs/1')).toMatchObject({
        count: 1,
        latest: { id: saved.id, stage: 'saved' },
      });
    });

    it('does not treat a different posting on the same host as the same job', async () => {
      await store.create(USER_A, newApplication({ jobUrl: 'https://example.com/jobs/1' }));

      expect(await store.duplicateSummary(USER_A, 'https://example.com/jobs/2')).toEqual({
        count: 0,
        latest: null,
      });
    });
  });

  describe('replaceSnapshot', () => {
    it('replaces the editable snapshot', async () => {
      const { id } = await store.create(USER_A, newApplication({ company: 'Before' }));

      await store.replaceSnapshot(USER_A, id, {
        company: 'After',
        roleTitle: 'Staff Engineer',
        jobUrl: 'https://example.com/jobs/2',
        jobInfo: { ...JOB_INFO, company: 'After' },
        tailoredResume: { skills: ['Go'], workExperience: [] },
        answers: [],
      });

      expect(await store.byId(USER_A, id)).toMatchObject({
        company: 'After',
        roleTitle: 'Staff Engineer',
        jobUrl: 'https://example.com/jobs/2',
      });
    });

    it('leaves stage, notes and source alone — a re-save is not a relabelling', async () => {
      const { id } = await store.create(USER_A, newApplication({ source: 'manual' }));
      await store.setStage(USER_A, id, 'onsite');
      await store.appendNote(USER_A, id, { category: 'technical', text: 'Asked about indexes' });

      await store.replaceSnapshot(USER_A, id, {
        company: 'Acme',
        roleTitle: 'Engineer',
        jobUrl: 'https://example.com/jobs/1',
        jobInfo: JOB_INFO,
        tailoredResume: { skills: [], workExperience: [] },
        answers: [],
      });

      expect(await store.byId(USER_A, id)).toMatchObject({
        source: 'manual',
        stage: 'onsite',
        notes: [expect.objectContaining({ text: 'Asked about indexes' })],
      });
    });

    it('re-derives the job key, so a corrected url is what the guard matches on', async () => {
      const { id } = await store.create(
        USER_A,
        newApplication({ jobUrl: 'https://example.com/jobs/1' }),
      );

      await store.replaceSnapshot(USER_A, id, {
        company: 'Acme',
        roleTitle: 'Engineer',
        jobUrl: 'https://example.com/jobs/42',
        jobInfo: JOB_INFO,
        tailoredResume: { skills: [], workExperience: [] },
        answers: [],
      });

      expect(
        await store.duplicateSummary(USER_A, 'https://example.com/jobs/42?utm_source=x'),
      ).toMatchObject({ count: 1, latest: { id } });
      expect(await store.duplicateSummary(USER_A, 'https://example.com/jobs/1')).toEqual({
        count: 0,
        latest: null,
      });
    });

    it('answers null for an id no row has', async () => {
      const result = await store.replaceSnapshot(USER_A, '00000000-0000-4000-8000-0000000000ff', {
        company: 'Acme',
        roleTitle: 'Engineer',
        jobUrl: 'https://example.com/jobs/1',
        jobInfo: JOB_INFO,
        tailoredResume: { skills: [], workExperience: [] },
        answers: [],
      });

      expect(result).toBeNull();
    });
  });

  describe('setStage', () => {
    it('answers with the authoritative stage and stores it', async () => {
      const { id } = await store.create(USER_A, newApplication());

      // Including the row the write returned: both adapters carry it back so the route can answer a
      // full-row write without a second query, and an adapter that quietly stopped would send that
      // query back only in production.
      expect(await store.setStage(USER_A, id, 'phone_screen')).toEqual({
        id,
        stage: 'phone_screen',
        application: expect.objectContaining({ id, stage: 'phone_screen' }),
      });
      expect(await store.byId(USER_A, id)).toMatchObject({ stage: 'phone_screen' });
    });

    it('answers null for an id no row has', async () => {
      expect(
        await store.setStage(USER_A, '00000000-0000-4000-8000-0000000000ff', 'rejected'),
      ).toBeNull();
    });
  });

  describe('stage history', () => {
    const stagesOf = async (id: string) =>
      (await store.byId(USER_A, id))?.stageHistory.map((change) => change.stage);

    it('starts with the stage an application was created in', async () => {
      const { id, application } = await store.create(USER_A, newApplication({ stage: 'saved' }));

      expect(await stagesOf(id)).toEqual(['saved']);
      expect(application?.stageHistory[0]?.at).toBe(application?.createdAt);
    });

    it('records every move, oldest first, with when it happened', async () => {
      const { id } = await store.create(USER_A, newApplication());
      await afterAMoment();
      await store.setStage(USER_A, id, 'phone_screen');
      await afterAMoment();
      await store.setStage(USER_A, id, 'rejected');

      expect(await stagesOf(id)).toEqual(['applied', 'phone_screen', 'rejected']);
      const times = (await store.byId(USER_A, id))!.stageHistory.map((change) => change.at);
      expect(times).toEqual([...new Set(times)].sort());
    });

    it('records nothing when the stage is set to what it already is', async () => {
      const { id } = await store.create(USER_A, newApplication());
      await store.setStage(USER_A, id, 'applied');
      expect(await stagesOf(id)).toEqual(['applied']);
    });

    it('keeps both of two moves made at once', async () => {
      const { id } = await store.create(USER_A, newApplication());
      await Promise.all([
        store.setStage(USER_A, id, 'phone_screen'),
        store.setStage(USER_A, id, 'onsite'),
      ]);
      expect((await stagesOf(id))?.toSorted()).toEqual(['applied', 'onsite', 'phone_screen']);
    });

    it('moves from saved to applied when the retried create says the candidate applied', async () => {
      const { id } = await store.create(USER_A, newApplication({ stage: 'saved' }), 'run-1');
      const retried = await store.create(USER_A, newApplication({ stage: 'applied' }), 'run-1');

      expect(retried).toMatchObject({ id, application: { stage: 'applied' } });
      expect(await stagesOf(id)).toEqual(['saved', 'applied']);
    });

    it('does not go back to saved on a retried create', async () => {
      const { id } = await store.create(USER_A, newApplication({ stage: 'applied' }), 'run-1');
      await store.create(USER_A, newApplication({ stage: 'saved' }), 'run-1');
      expect(await stagesOf(id)).toEqual(['applied']);
    });

    it('is left alone by a re-save and by a retried create', async () => {
      const { source: _s, stage: _g, notes: _n, ...snapshot } = newApplication();
      const { id } = await store.create(USER_A, newApplication(), 'run-1');
      await store.setStage(USER_A, id, 'onsite');

      await store.replaceSnapshot(USER_A, id, snapshot);
      await store.create(USER_A, newApplication(), 'run-1');
      expect(await stagesOf(id)).toEqual(['applied', 'onsite']);
    });
  });

  describe('setStage from an expected stage', () => {
    it('moves an application still in that stage', async () => {
      const { id } = await store.create(USER_A, newApplication({ stage: 'saved' }));
      await expect(store.setStage(USER_A, id, 'applied', 'saved')).resolves.toMatchObject({
        id,
        stage: 'applied',
      });
    });

    it('leaves one that has moved on, answering with the stage it is in', async () => {
      const { id } = await store.create(USER_A, newApplication({ stage: 'onsite' }));
      await expect(store.setStage(USER_A, id, 'applied', 'saved')).resolves.toMatchObject({
        id,
        stage: 'onsite',
      });
      expect((await store.byId(USER_A, id))?.stageHistory).toHaveLength(1);
    });
  });

  it('keeps the resume header an application was sent with', async () => {
    const resumeProfile = {
      fullName: 'Jane Doe',
      email: 'jane@example.com',
      phone: null,
      location: null,
      links: { linkedin: null, portfolio: null, github: null },
      summary: 'Backend engineer.',
      education: [],
      projects: [],
      certifications: [],
      awards: [],
      resumePageSize: 'A4' as const,
      showRolePrefix: true,
    };
    const { id } = await store.create(USER_A, newApplication({ resumeProfile }));

    expect((await store.byId(USER_A, id))?.resumeProfile).toEqual(resumeProfile);
    expect((await store.list(USER_A))[0]).not.toHaveProperty('resumeProfile');
  });

  describe('appendNote', () => {
    it('assigns the note its own id and createdAt rather than taking them from the caller', async () => {
      const { id } = await store.create(USER_A, newApplication());

      const result = await store.appendNote(USER_A, id, {
        category: 'general',
        text: 'Recruiter call',
      });

      expect(result?.note).toMatchObject({ category: 'general', text: 'Recruiter call' });
      expect(result?.note.id).toEqual(expect.any(String));
      expect(Number.isNaN(Date.parse(result!.note.createdAt))).toBe(false);
    });

    it('appends rather than overwrites, keeping both notes in order', async () => {
      const { id } = await store.create(USER_A, newApplication());

      await store.appendNote(USER_A, id, { category: 'technical', text: 'First' });
      await store.appendNote(USER_A, id, { category: 'behavioral', text: 'Second' });

      const stored = await store.byId(USER_A, id);
      expect(stored?.notes.map((note) => note.text)).toEqual(['First', 'Second']);
    });

    it('answers null for an id no row has', async () => {
      const result = await store.appendNote(USER_A, '00000000-0000-4000-8000-0000000000ff', {
        category: 'general',
        text: 'Nowhere',
      });

      expect(result).toBeNull();
    });
  });

  describe('deleteNote', () => {
    it('removes only the named note, leaving the rest of the log in order', async () => {
      const { id } = await store.create(USER_A, newApplication());
      await store.appendNote(USER_A, id, { category: 'technical', text: 'First' });
      const middle = await store.appendNote(USER_A, id, { category: 'general', text: 'Second' });
      await store.appendNote(USER_A, id, { category: 'behavioral', text: 'Third' });

      const result = await store.deleteNote(USER_A, id, middle!.note.id);

      expect(result).toMatchObject({ id, noteId: middle!.note.id });
      const stored = await store.byId(USER_A, id);
      expect(stored?.notes.map((note) => note.text)).toEqual(['First', 'Third']);
    });

    it('answers null for a note id the row does not have, and changes nothing', async () => {
      // Distinguished from a successful delete, not folded into it: "already gone" and "deleted"
      // look identical in the resulting row, and only the write itself can tell the caller which
      // of the two happened.
      const { id } = await store.create(USER_A, newApplication());
      await store.appendNote(USER_A, id, { category: 'general', text: 'Kept' });

      expect(await store.deleteNote(USER_A, id, 'no-such-note')).toBeNull();
      expect((await store.byId(USER_A, id))?.notes).toHaveLength(1);
    });

    it('answers null for an id no row has', async () => {
      expect(
        await store.deleteNote(USER_A, '00000000-0000-4000-8000-0000000000ff', 'whatever'),
      ).toBeNull();
    });
  });

  describe('deleteApplication', () => {
    it('removes the row entirely and answers with its id', async () => {
      const { id } = await store.create(USER_A, newApplication());

      expect(await store.deleteApplication(USER_A, id)).toEqual({ id });
      expect(await store.byId(USER_A, id)).toBeNull();
      expect((await store.list(USER_A)).map((row) => row.id)).not.toContain(id);
    });

    it('answers null for an id no row has, and touches nothing else', async () => {
      const { id: kept } = await store.create(USER_A, newApplication());

      expect(
        await store.deleteApplication(USER_A, '00000000-0000-4000-8000-0000000000ff'),
      ).toBeNull();
      expect(await store.byId(USER_A, kept)).not.toBeNull();
    });
  });

  /**
   * Nothing is reachable, readable or writable by a `userId` other than the one that created it.
   * The Duplicate Guard matters most: unscoped, it would tell USER_B "you already applied" to a
   * posting only USER_A has seen.
   */
  describe('user scoping', () => {
    it("list only ever returns the calling user's own rows", async () => {
      const mine = await store.create(USER_A, newApplication({ company: 'Mine' }));
      await store.create(USER_B, newApplication({ company: 'Not mine' }));

      expect((await store.list(USER_A)).map((row) => row.id)).toEqual([mine.id]);
    });

    it('byId answers null for a real id that belongs to a different user', async () => {
      const { id } = await store.create(USER_A, newApplication());

      expect(await store.byId(USER_B, id)).toBeNull();
    });

    it('byJobUrl excludes a match on the same URL saved by a different user', async () => {
      await store.create(USER_A, newApplication({ jobUrl: 'https://example.com/jobs/shared' }));

      expect(await store.byJobUrl(USER_B, 'https://example.com/jobs/shared')).toEqual([]);
    });

    it('duplicateSummary never lets one user see another user has already applied', async () => {
      await store.create(USER_A, newApplication({ jobUrl: 'https://example.com/jobs/shared' }));

      expect(await store.duplicateSummary(USER_B, 'https://example.com/jobs/shared')).toEqual({
        count: 0,
        latest: null,
      });
    });

    it('replaceSnapshot answers null and leaves the row untouched for a different user', async () => {
      const { id } = await store.create(USER_A, newApplication({ company: 'Untouched' }));

      const result = await store.replaceSnapshot(USER_B, id, {
        company: 'Hijacked',
        roleTitle: 'Engineer',
        jobUrl: 'https://example.com/jobs/1',
        jobInfo: JOB_INFO,
        tailoredResume: { skills: [], workExperience: [] },
        answers: [],
      });

      expect(result).toBeNull();
      expect(await store.byId(USER_A, id)).toMatchObject({ company: 'Untouched' });
    });

    it('setStage answers null and leaves the row untouched for a different user', async () => {
      const { id } = await store.create(USER_A, newApplication());

      expect(await store.setStage(USER_B, id, 'rejected')).toBeNull();
      expect(await store.byId(USER_A, id)).toMatchObject({ stage: 'applied' });
    });

    it('appendNote answers null and leaves the row untouched for a different user', async () => {
      const { id } = await store.create(USER_A, newApplication());

      expect(
        await store.appendNote(USER_B, id, { category: 'general', text: 'Not yours' }),
      ).toBeNull();
      expect(await store.byId(USER_A, id)).toMatchObject({ notes: [] });
    });

    it('deleteNote answers null and leaves the note in place for a different user', async () => {
      const { id } = await store.create(USER_A, newApplication());
      const note = await store.appendNote(USER_A, id, { category: 'general', text: 'Mine' });

      expect(await store.deleteNote(USER_B, id, note!.note.id)).toBeNull();
      expect((await store.byId(USER_A, id))?.notes).toHaveLength(1);
    });

    it('deleteApplication answers null and leaves the row in place for a different user', async () => {
      const { id } = await store.create(USER_A, newApplication());

      expect(await store.deleteApplication(USER_B, id)).toBeNull();
      expect(await store.byId(USER_A, id)).not.toBeNull();
    });

    it('create assigns the row to the calling user, not whichever user created earlier ones', async () => {
      await store.create(USER_A, newApplication());
      const { id } = await store.create(USER_B, newApplication({ company: 'B-owned' }));

      expect(await store.byId(USER_A, id)).toBeNull();
      expect(await store.byId(USER_B, id)).toMatchObject({ company: 'B-owned' });
    });
  });
});

describe('inMemoryApplicationStore', () => {
  it('starts from the applications it is seeded with', async () => {
    const seeded: Application = {
      id: 'seed-1',
      company: 'Seeded',
      roleTitle: 'Engineer',
      jobUrl: 'https://example.com/jobs/seed',
      jobInfo: JOB_INFO,
      tailoredResume: { skills: [], workExperience: [] },
      answers: [],
      source: 'autofill',
      stage: 'applied',
      notes: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const store = inMemoryApplicationStore([{ userId: USER_A, application: seeded }]);

    expect((await store.list(USER_A)).map((row) => row.id)).toEqual(['seed-1']);
    expect(await store.byId(USER_A, 'seed-1')).toEqual(seeded);
  });
});
