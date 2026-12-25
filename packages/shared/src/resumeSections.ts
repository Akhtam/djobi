/**
 * The resume sections tailoring leaves alone. The PDF prints them from the Profile exactly as
 * written, so whatever they show, the resume shows.
 */
import type { Profile } from './schemas.js';

/** Tolerated missing: callers that only know the work history simply show less. */
export type UntailoredSections = Partial<
  Pick<Profile, 'summary' | 'projects' | 'certifications' | 'awards' | 'education'>
>;

/** Every line those sections print, for matching a posting's requirements and keywords against. */
export function untailoredLines(profile: UntailoredSections): string[] {
  const lines = [
    profile.summary,
    ...(profile.projects ?? []).flatMap((project) => [
      ...project.bullets,
      project.description,
      project.technologies?.join(', '),
      project.name,
    ]),
    ...(profile.certifications ?? []).map(({ name, issuer }) => `${name}, ${issuer}`),
    ...(profile.awards ?? []).map(({ name, description }) =>
      description ? `${name}: ${description}` : name,
    ),
    ...(profile.education ?? []).map(({ degree, field, school }) =>
      [degree, field, school].filter(Boolean).join(', '),
    ),
  ];
  return lines.filter((line): line is string => Boolean(line?.trim()));
}
