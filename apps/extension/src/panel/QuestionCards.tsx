/**
 * The form's questions with their answers: editable, whether djobi drafted them or not. A question
 * with choices is answered by picking one, since nothing else can be written into the form.
 */
import { preparedAnswerFor, type Profile } from '@djobi/shared';
import { useState } from 'react';
import type { QuestionCard } from './questionPresentation';

export interface QuestionActions {
  onChange: (card: QuestionCard, answer: string) => void;
  onDraft: (cards: QuestionCard[]) => void;
  onRefine: (card: QuestionCard) => void;
  /** Stores the answer on the Profile. Resolves with whether it was. */
  onRemember: (card: QuestionCard) => Promise<boolean>;
}

export function QuestionCards({
  cards,
  profile,
  editable,
  drafting,
  actions,
}: {
  cards: QuestionCard[];
  profile: Profile;
  editable: boolean;
  /** Keys of the cards whose draft is on its way. */
  drafting: ReadonlySet<string>;
  actions: QuestionActions;
}) {
  if (cards.length === 0) return null;
  return (
    <div className="questions">
      {cards.map((card) => (
        <Card
          key={card.key}
          card={card}
          profile={profile}
          editable={editable && !drafting.has(card.key)}
          drafting={drafting.has(card.key)}
          actions={actions}
        />
      ))}
    </div>
  );
}

function Card({
  card,
  profile,
  editable,
  drafting,
  actions,
}: {
  card: QuestionCard;
  profile: Profile;
  editable: boolean;
  drafting: boolean;
  actions: QuestionActions;
}) {
  // Only an answer the candidate wrote here is offered to the Profile, never a draft.
  const [edited, setEdited] = useState(false);
  const [remembering, setRemembering] = useState<'idle' | 'saving' | 'failed'>('idle');
  const blank = !card.answer.trim();
  const canRemember = edited && !blank && preparedAnswerFor(profile, card.question) !== card.answer;

  function change(answer: string) {
    setEdited(true);
    setRemembering('idle');
    actions.onChange(card, answer);
  }

  function remember() {
    setRemembering('saving');
    void actions.onRemember(card).then((saved) => setRemembering(saved ? 'idle' : 'failed'));
  }

  return (
    <div className="question-card-group">
      <label className="question-card">
        <span>
          {card.question}
          {card.required && blank && <em className="question-required"> · required</em>}
        </span>
        {card.choices ? (
          <select value={card.answer} disabled={!editable} onChange={(e) => change(e.target.value)}>
            <option value="">Leave blank</option>
            {!blank && !card.choices.includes(card.answer) && (
              <option value={card.answer}>{card.answer} (not one of the choices)</option>
            )}
            {card.choices.map((choice) => (
              <option key={choice}>{choice}</option>
            ))}
          </select>
        ) : (
          <textarea
            value={card.answer}
            placeholder="No answer yet. Fill leaves this blank."
            disabled={!editable}
            onChange={(e) => change(e.target.value)}
          />
        )}
      </label>
      <div className="question-actions">
        {!blank && card.refinable && (
          <button
            type="button"
            className="btn-link"
            disabled={!editable}
            onClick={() => actions.onRefine(card)}
          >
            Refine with AI
          </button>
        )}
        {blank && !card.screening && (
          <button
            type="button"
            className="btn-link"
            disabled={!editable}
            onClick={() => actions.onDraft([card])}
          >
            {drafting ? 'Drafting…' : 'Draft this one'}
          </button>
        )}
        {blank && card.screening && (
          <p className="hint">Only you can answer this, so djobi never drafts it.</p>
        )}
        {canRemember && (
          <button
            type="button"
            className="btn-link"
            disabled={remembering === 'saving'}
            onClick={remember}
          >
            {remembering === 'saving' ? 'Saving…' : 'Use this answer next time'}
          </button>
        )}
        {remembering === 'failed' && (
          <p className="hint" role="alert">
            Couldn't save that to your profile. Try again.
          </p>
        )}
      </div>
    </div>
  );
}
