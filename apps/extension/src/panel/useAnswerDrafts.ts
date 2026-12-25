/**
 * Drafts answers to single questions of a run on request. Unlike the pipeline's steps this runs in
 * the panel: it is quick, it changes nothing but the answers, and closing the panel may drop it.
 */
import { splitPreparedQuestions, type Profile } from '@djobi/shared';
import { useState } from 'react';
import type { BackendClient } from '../lib/backendClient';
import { userMessage } from '../lib/callBackend';
import type { QuestionCard } from './questionPresentation';
import type { ActiveRun } from './useActiveRun';

export interface AnswerDrafts {
  /** Keys of the cards being drafted. */
  drafting: ReadonlySet<string>;
  /** Why the last request failed, until the next one. */
  error: string | null;
  draft: (cards: readonly QuestionCard[]) => void;
}

export function useAnswerDrafts(
  client: BackendClient,
  profile: Profile,
  { run, updateAnswer }: Pick<ActiveRun, 'run' | 'updateAnswer'>,
): AnswerDrafts {
  const [drafting, setDrafting] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  async function draft(cards: readonly QuestionCard[]) {
    if (!run?.jobInfo) return;
    const { runId, jobInfo } = run;
    const keys = cards.map((card) => card.key);
    setDrafting((current) => new Set([...current, ...keys]));
    setError(null);

    try {
      // The Profile may answer it by now, and a screening question goes to no model.
      const { resolved, forModel } = splitPreparedQuestions(
        profile,
        cards.map(({ fieldId, question, choices }) => ({
          fieldId,
          question,
          ...(choices ? { options: choices } : {}),
        })),
      );
      for (const { fieldId, question, answer } of resolved)
        updateAnswer(runId, { fieldId, question, answer });
      if (forModel.length === 0) return;
      for (const answer of await client.answerQuestions(profile, jobInfo, forModel))
        updateAnswer(runId, answer);
    } catch (failure) {
      setError(userMessage(failure));
    } finally {
      setDrafting((current) => new Set([...current].filter((key) => !keys.includes(key))));
    }
  }

  return { drafting, error, draft: (cards) => void draft(cards) };
}
