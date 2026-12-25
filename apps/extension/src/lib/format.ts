import type { ApplicationStage, DuplicateApplication } from '@djobi/shared';

/** Display formatting for the panel; mirrors `apps/dashboard/src/lib/format.ts`. */

/**
 * When the candidate applied, or saved the job if they haven't, in the reader's locale (Duplicate
 * Guard notice, Log tab).
 */
export function formatAppliedDate({
  appliedAt,
  createdAt,
}: Pick<DuplicateApplication, 'appliedAt' | 'createdAt'>): string {
  return new Date(appliedAt ?? createdAt).toLocaleDateString(undefined, { dateStyle: 'long' });
}

/**
 * Human-readable stage names (the snake_case enum must not reach the screen). Mirrors the
 * dashboard's `STAGE_LABELS`; a test asserts every stage is covered.
 */
const STAGE_LABELS: Record<ApplicationStage, string> = {
  saved: 'Saved',
  applied: 'Applied',
  no_reply: 'No reply',
  rejected_ats: 'Rejected (ATS)',
  phone_screen: 'Phone screen',
  onsite: 'Onsite',
  offer: 'Offer',
  rejected: 'Rejected',
};

/** The stage of a past application, for the Duplicate Guard notice. */
export function formatStage(stage: ApplicationStage): string {
  return STAGE_LABELS[stage];
}
