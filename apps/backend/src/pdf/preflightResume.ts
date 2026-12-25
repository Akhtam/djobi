import type { RenderResumePdfProfile, TailoredResume } from '@djobi/shared';
import { extractPdfText } from './extractPdfText.js';

const MIN_PDF_BYTES = 1_000;
const MAX_PDF_BYTES = 10 * 1024 * 1024;

function normalized(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Longer than any word in prose: a URL, which the renderer may break across lines. */
const BREAKABLE_LENGTH = 40;

/** Matches `text` as rendered. A break inside a long URL reads back as a space. */
function renderedPattern(text: string): RegExp {
  const words = normalized(text)
    .split(' ')
    .map((word) => {
      const characters = [...word].map((character) =>
        character.replace(/[.*+?^${}()|[\]\\]/, '\\$&'),
      );
      return characters.join(characters.length > BREAKABLE_LENGTH ? ' ?' : '');
    });
  return new RegExp(words.join(' '), 'g');
}

function expectedReadingOrder(
  profile: RenderResumePdfProfile,
  tailoredResume: TailoredResume,
): string[] {
  const contact = [
    profile.fullName,
    profile.email,
    profile.phone,
    profile.location,
    profile.links.linkedin,
    profile.links.portfolio,
    profile.links.github,
  ];
  const experience = tailoredResume.workExperience.flatMap((job) => [
    job.company,
    job.startDate,
    job.endDate ?? 'Present',
    profile.showRolePrefix ? `Role: ${job.title}` : job.title,
    ...job.bullets,
  ]);
  const education = profile.education.flatMap((entry) => [
    entry.degree,
    entry.field,
    entry.school,
    entry.graduationYear,
  ]);

  const projects = profile.projects.flatMap((project) => [
    project.name,
    project.link,
    project.description,
    ...project.bullets,
    ...(project.technologies ?? []),
  ]);
  const certifications = profile.certifications.flatMap(({ name, issuer, date }) => [
    name,
    issuer,
    date,
  ]);
  const awards = profile.awards.flatMap(({ name, issuer, date, description }) => [
    name,
    issuer,
    date,
    description,
  ]);

  return [
    ...contact,
    profile.summary?.trim(),
    'Skills',
    ...tailoredResume.skills,
    'Experience',
    ...experience,
    ...(projects.length > 0 ? ['Projects', ...projects] : []),
    ...(education.length > 0 ? ['Education', ...education] : []),
    ...(certifications.length > 0 ? ['Certifications', ...certifications] : []),
    ...(awards.length > 0 ? ['Awards', ...awards] : []),
  ].filter((value): value is string => Boolean(value));
}

/**
 * Parses a completed PDF and rejects it if expected resume content was lost or reordered. A check
 * only — it never alters candidate content to make a render pass.
 */
export async function preflightResumePdf(
  pdfBytes: Uint8Array,
  profile: RenderResumePdfProfile,
  tailoredResume: TailoredResume,
): Promise<void> {
  if (pdfBytes.length < MIN_PDF_BYTES || pdfBytes.length > MAX_PDF_BYTES) {
    throw new Error(
      `Resume PDF preflight failed: file size ${pdfBytes.length} is outside ${MIN_PDF_BYTES}-${MAX_PDF_BYTES} bytes`,
    );
  }

  try {
    const text = await extractPdfText(pdfBytes);
    const renderedText = normalized(text);
    let cursor = 0;

    for (const expected of expectedReadingOrder(profile, tailoredResume)) {
      const pattern = renderedPattern(expected);
      pattern.lastIndex = cursor;
      if (!pattern.test(renderedText)) {
        throw new Error(`missing or out-of-order text: ${JSON.stringify(expected)}`);
      }
      cursor = pattern.lastIndex;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Resume PDF preflight failed: ${detail}`, { cause: error });
  }
}
