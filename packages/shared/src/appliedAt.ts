import type { Application } from './schemas.js';

/**
 * When the candidate applied, or `null` for a job only `saved`: when the Application last left
 * `saved`, or was created if it never was in it. Later moves, and undoing them, don't change it.
 * A history that starts late (rows older than the history) has no `saved` entry either.
 */
export function appliedAt({
  stage,
  createdAt,
  stageHistory,
}: Pick<Application, 'stage' | 'createdAt' | 'stageHistory'>): string | null {
  if (stage === 'saved') return null;
  const lastSaved = stageHistory.findLastIndex((change) => change.stage === 'saved');
  return lastSaved === -1 ? createdAt : (stageHistory[lastSaved + 1]?.at ?? createdAt);
}
