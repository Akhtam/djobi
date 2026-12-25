/**
 * How the candidate's own experience meets the posting's requirements, before anything is tailored
 * for it. Says what is and isn't there in words; never a score, which would invite chasing it.
 */
import {
  baseResumeOf,
  requirementEvidence,
  type JobInfo,
  type Profile,
  type RequirementEvidence,
  type RequirementEvidenceVerdict,
} from '@djobi/shared';

const GROUPS: { title: string; verdicts: RequirementEvidenceVerdict[] }[] = [
  { title: 'Not in your profile', verdicts: ['unsupported'] },
  { title: 'Worth checking yourself', verdicts: ['needs-confirmation'] },
  { title: 'Only listed as a skill', verdicts: ['skill-only'] },
  { title: 'Your experience shows it', verdicts: ['direct-evidence', 'omitted-profile-evidence'] },
];

export function FitReport({ jobInfo, profile }: { jobInfo: JobInfo; profile: Profile }) {
  const evidence = requirementEvidence(baseResumeOf(profile), jobInfo, profile);
  if (evidence.length === 0) {
    return <p className="hint">The posting names no requirements djobi could compare.</p>;
  }

  return (
    <section className="fit-report" aria-label="How your profile fits">
      {GROUPS.map(({ title, verdicts }) => (
        <FitGroup
          key={title}
          title={title}
          entries={evidence.filter(({ verdict }) => verdicts.includes(verdict))}
        />
      ))}
    </section>
  );
}

function FitGroup({ title, entries }: { title: string; entries: RequirementEvidence[] }) {
  if (entries.length === 0) return null;
  return (
    <div className="fit-group">
      <h3>{title}</h3>
      <ul className="coverage-list">
        {entries.map(({ requirement, evidence }) => (
          <li key={requirement.text}>
            <span className="coverage-keyword">
              {requirement.text}
              {requirement.kind === 'preferred' && <em> · nice to have</em>}
            </span>
            {evidence !== null && <span className="coverage-evidence">{evidence}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
