/**
 * Screening answers: facts (work authorization, sponsorship, veteran status, …) stored once on the
 * Profile and filled verbatim — never drafted by a model, since a guessed answer here is a
 * misrepresentation on a legal document.
 *
 * Topics match the question label by regex in the order listed; order matters where topics overlap
 * ("authorized to work … without sponsorship?" is work authorization).
 */
import { z } from 'zod';

/**
 * The known topics: pattern, editor label and one-click `suggestions` (not a constraint). The
 * single source of truth for the topic enum, matcher order and editor rows.
 */
export const SCREENING_TOPICS: readonly [
  {
    readonly topic: 'work_authorization';
    readonly label: 'Are you legally authorized to work in this country?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Yes', 'No'];
  },
  {
    readonly topic: 'sponsorship_required';
    readonly label: 'Will you now or in the future require visa sponsorship?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['No', 'Yes'];
  },
  {
    readonly topic: 'relocation';
    readonly label: 'Are you willing to relocate?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Yes', 'No'];
  },
  {
    readonly topic: 'remote_onsite';
    readonly label: 'Are you willing to work onsite / hybrid?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Yes', 'No'];
  },
  {
    readonly topic: 'notice_period';
    readonly label: 'What is your notice period?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['2 weeks', '1 month', 'None — available immediately'];
  },
  {
    readonly topic: 'start_date';
    readonly label: 'When can you start?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Immediately', '2 weeks from offer'];
  },
  {
    readonly topic: 'salary_expectation';
    readonly label: 'What are your salary expectations?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Negotiable', 'Open to discussion'];
  },
  {
    readonly topic: 'age_over_18';
    readonly label: 'Are you at least 18 years old?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Yes'];
  },
  {
    readonly topic: 'criminal_record';
    readonly label: 'Have you ever been convicted of a crime?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['No', 'Yes'];
  },
  {
    readonly topic: 'non_compete';
    readonly label: 'Are you bound by a non-compete or other restrictive agreement?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['No', 'Yes'];
  },
  {
    readonly topic: 'previously_employed';
    readonly label: 'Have you previously worked for this company?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['No', 'Yes'];
  },
  {
    readonly topic: 'referral_source';
    readonly label: 'How did you hear about this role?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['LinkedIn', 'Company website', 'Referral'];
  },
  {
    readonly topic: 'hispanic_latino';
    readonly label: 'Are you Hispanic or Latino?';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Decline to self-identify', 'No', 'Yes'];
  },
  {
    readonly topic: 'race_ethnicity';
    readonly label: 'Race / ethnicity';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Decline to self-identify'];
  },
  {
    readonly topic: 'gender';
    readonly label: 'Gender';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['Decline to self-identify'];
  },
  {
    readonly topic: 'veteran_status';
    readonly label: 'Veteran status';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['I am not a protected veteran', 'Decline to self-identify'];
  },
  {
    readonly topic: 'disability_status';
    readonly label: 'Disability status';
    readonly pattern: RegExp;
    readonly suggestions: readonly ['No, I do not have a disability', 'Decline to self-identify'];
  },
] = [
  {
    topic: 'work_authorization',
    label: 'Are you legally authorized to work in this country?',
    pattern:
      /legally authoriz|authoriz(ed|ation) to work|work authorization|(eligible|right) to work/i,
    suggestions: ['Yes', 'No'],
  },
  {
    topic: 'sponsorship_required',
    label: 'Will you now or in the future require visa sponsorship?',
    pattern: /sponsor/i,
    suggestions: ['No', 'Yes'],
  },
  {
    topic: 'relocation',
    label: 'Are you willing to relocate?',
    pattern: /relocat/i,
    suggestions: ['Yes', 'No'],
  },
  {
    topic: 'remote_onsite',
    label: 'Are you willing to work onsite / hybrid?',
    pattern: /willing to work (onsite|on-site|in.the.office|hybrid)|commute/i,
    suggestions: ['Yes', 'No'],
  },
  {
    topic: 'notice_period',
    label: 'What is your notice period?',
    pattern: /notice period/i,
    suggestions: ['2 weeks', '1 month', 'None — available immediately'],
  },
  {
    topic: 'start_date',
    label: 'When can you start?',
    pattern:
      /start date|when (can|could) you start|earliest.*(start|availab)|availability to start/i,
    suggestions: ['Immediately', '2 weeks from offer'],
  },
  {
    topic: 'salary_expectation',
    label: 'What are your salary expectations?',
    pattern: /salary|(compensation|pay) expectation|(expected|desired) (salary|compensation|pay)/i,
    suggestions: ['Negotiable', 'Open to discussion'],
  },
  {
    topic: 'age_over_18',
    label: 'Are you at least 18 years old?',
    pattern: /(at least|over|older than) 18|18 years or older/i,
    suggestions: ['Yes'],
  },
  {
    topic: 'criminal_record',
    label: 'Have you ever been convicted of a crime?',
    pattern: /convicted|criminal (record|history|conviction)|felony/i,
    suggestions: ['No', 'Yes'],
  },
  {
    topic: 'non_compete',
    label: 'Are you bound by a non-compete or other restrictive agreement?',
    pattern: /non-?compete|restrictive covenant/i,
    suggestions: ['No', 'Yes'],
  },
  {
    topic: 'previously_employed',
    label: 'Have you previously worked for this company?',
    pattern:
      /previously (worked|been employed)|former employee|ever (worked|been employed) (for|at) (us|this company)/i,
    suggestions: ['No', 'Yes'],
  },
  {
    topic: 'referral_source',
    label: 'How did you hear about this role?',
    pattern: /how did you (hear|find out)|referral source|where did you (hear|find)/i,
    suggestions: ['LinkedIn', 'Company website', 'Referral'],
  },
  // The EEO/demographic block. Declining is a real, always-available answer and the safest default
  // — these are voluntary by law, so leaving them blank is not the same as answering them wrong.
  {
    topic: 'hispanic_latino',
    label: 'Are you Hispanic or Latino?',
    pattern: /hispanic|latino|latinx/i,
    suggestions: ['Decline to self-identify', 'No', 'Yes'],
  },
  {
    topic: 'race_ethnicity',
    label: 'Race / ethnicity',
    pattern: /\brace\b(?! conditions?\b)|ethnic/i,
    suggestions: ['Decline to self-identify'],
  },
  {
    topic: 'gender',
    label: 'Gender',
    pattern: /\bgender\b|\bsex\b/i,
    suggestions: ['Decline to self-identify'],
  },
  {
    topic: 'veteran_status',
    label: 'Veteran status',
    pattern: /veteran/i,
    suggestions: ['I am not a protected veteran', 'Decline to self-identify'],
  },
  {
    topic: 'disability_status',
    label: 'Disability status',
    pattern: /disab/i,
    suggestions: ['No, I do not have a disability', 'Decline to self-identify'],
  },
] as const;

export type ScreeningTopic = (typeof SCREENING_TOPICS)[number]['topic'];

const TOPIC_NAMES = SCREENING_TOPICS.map((entry) => entry.topic) as [
  ScreeningTopic,
  ...ScreeningTopic[],
];

export const ScreeningTopicSchema: z.ZodEnum<{
  age_over_18: 'age_over_18';
  criminal_record: 'criminal_record';
  disability_status: 'disability_status';
  gender: 'gender';
  hispanic_latino: 'hispanic_latino';
  non_compete: 'non_compete';
  notice_period: 'notice_period';
  previously_employed: 'previously_employed';
  race_ethnicity: 'race_ethnicity';
  referral_source: 'referral_source';
  relocation: 'relocation';
  remote_onsite: 'remote_onsite';
  salary_expectation: 'salary_expectation';
  sponsorship_required: 'sponsorship_required';
  start_date: 'start_date';
  veteran_status: 'veteran_status';
  work_authorization: 'work_authorization';
}> = z.enum(TOPIC_NAMES);

/** Stored answers, keyed by topic. A topic with no entry hasn't been answered. */
// `partialRecord`: zod 4's `z.record` over an enum requires every key.
export const ScreeningAnswersSchema: z.ZodRecord<
  typeof ScreeningTopicSchema & z.core.$partial,
  z.ZodString
> = z.partialRecord(ScreeningTopicSchema, z.string());
export type ScreeningAnswers = z.infer<typeof ScreeningAnswersSchema>;

/** One prepared answer to a question the fixed topics don't cover. */
export const CustomAnswerSchema: z.ZodObject<
  { question: z.ZodString; answer: z.ZodString },
  z.core.$strip
> = z.object({
  question: z.string().describe('The question as it tends to appear on forms'),
  answer: z.string(),
});
export type CustomAnswer = z.infer<typeof CustomAnswerSchema>;

/** Asks for prose about something the candidate did or knows. */
const ESSAY =
  /\b(?:describe|tell (?:us|me)|walk (?:us|me) through|give (?:us |me )?an example|share an? (?:example|time)|a time (?:when|you)|(?:your|any|have|what) experience|how (?:would|have|do|did) you)\b/i;

/** Asks what the candidate is or needs, however it is phrased. */
const ABOUT_THE_CANDIDATE =
  /\b(?:identify|yourself|you (?:now |will |may |would )?(?:require|need))\b|\byour (?:(?!experience)\w+ ){0,2}(?:disab|race\b|ethnic|gender|sex\b|veteran|sponsor|visa|relocat|salary|commute|notice|start)|\bhow did you (?:hear|find)|\bwhen (?:can|could) you/i;

/**
 * `question` without its essay sentences, which may contain a declaration's words without asking
 * for one: "products for users with disabilities", "won over a sponsor".
 */
function declarationPart(question: string): string {
  return question
    .split(/(?<=[.?!;])\s+|\n+/)
    .filter((sentence) => !ESSAY.test(sentence) || ABOUT_THE_CANDIDATE.test(sentence))
    .join(' ');
}

/** The topic `question` is asking about, or `undefined` if it isn't one of the known ones. */
export function matchScreeningTopic(question: string): ScreeningTopic | undefined {
  const declaration = declarationPart(question);
  return SCREENING_TOPICS.find((entry) => entry.pattern.test(declaration))?.topic;
}

/** Personal facts forms ask for that no {@link SCREENING_TOPICS} entry stores. */
const PERSONAL =
  /sexual orientation|transgender|\blgbt|\bqueer\b|non-?binary|\bpronouns?\b|\bbirth ?(?:date|day)|date of birth|\bdob\b|how old are you|\byour age\b|^age\b|marital|\breligio|pregnan|national origin|nationality|citizenship|social security|\bssn\b/i;

/**
 * Whether only the candidate can answer `question`: a declaration or a personal fact. Never drafted
 * by a model, and not recorded when the candidate answers it on the page by hand.
 */
export function isCandidateOnly(question: string): boolean {
  return matchScreeningTopic(question) !== undefined || PERSONAL.test(declarationPart(question));
}
