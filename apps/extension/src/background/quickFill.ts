/**
 * Quick Fill: writes what the Profile already knows — contact details and stored answers — into the
 * page's form, with no Job Description, no model call, no resume and no Application. It is not a
 * step of the Application Pipeline and leaves no run behind.
 */
import type { Profile } from '@djobi/shared';
import type { QuickFillResult } from '../lib/messages';
import { STEP_STATUS } from '../lib/run';
import { getPipelineRun } from '../lib/tabStore/pipelineRun';
import {
  answersFromProfile,
  currentProfile,
  productionDeps,
  scanForm,
  type PipelineDeps,
} from './applicationPipeline';
import { fillReport, planFill } from './fillPlan';

export async function runQuickFill(
  tabId: number,
  panelProfile: Profile,
  deps: PipelineDeps = productionDeps,
): Promise<QuickFillResult> {
  if ((await getPipelineRun(tabId))?.status === STEP_STATUS.fill.running) return { status: 'busy' };

  const [profile, jobPageData, { frameId, scanned }] = await Promise.all([
    currentProfile(deps, panelProfile),
    // For the API's wording of choices, which the scan lacks.
    deps.detection.snapshotForRun(tabId),
    scanForm(tabId, deps),
  ]);
  const { fields } = planFill({ jobPageData, answers: [] }, scanned, profile);
  const answers = answersFromProfile(profile, fields);
  const plan = planFill({ jobPageData, answers }, scanned, profile);

  const filled =
    plan.fields.length === 0
      ? null
      : await deps.page.fill(tabId, { fields: plan.fields, values: plan.values }, frameId);
  const report = fillReport(plan, filled, false);
  return {
    status: 'done',
    outcome: report.fillOutcome ?? 'unverified',
    filledFieldCount: report.filledFieldCount,
    remaining: report.unresolvedRequiredFields.map((field) => field.label || field.category),
  };
}
