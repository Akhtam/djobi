/**
 * Quick Fill: puts the Profile's own details and stored answers into the form, with nothing
 * analyzed, tailored or recorded. It leaves no run, so its result is shown here and nowhere else.
 */
import type { Profile } from '@djobi/shared';
import { useState } from 'react';
import { quickFill, type QuickFillResult } from '../lib/messages';

export function QuickFill({ tabId, profile }: { tabId: number; profile: Profile }) {
  const [result, setResult] = useState<QuickFillResult | 'running' | null>(null);

  function start() {
    setResult('running');
    void quickFill({ type: 'QUICK_FILL', tabId, profile }).then(setResult);
  }

  return (
    <div className="quick-fill">
      <button
        type="button"
        className="btn-secondary"
        onClick={start}
        disabled={result === 'running'}
      >
        {result === 'running' ? 'Filling…' : 'Quick fill from profile'}
      </button>
      {result !== null && result !== 'running' ? (
        <div className="hint" role="status">
          <p>{describe(result)}</p>
          {result.status === 'done' && result.remaining.length > 0 && (
            <ul className="unresolved-fields">
              {result.remaining.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="hint">
          Fills your contact details and saved answers only. No tailored resume, and nothing is
          saved to your applications.
        </p>
      )}
    </div>
  );
}

function describe(result: QuickFillResult): string {
  if (result.status === 'busy') return 'djobi is already filling this form.';
  if (result.status === 'failed') {
    return "Quick fill didn't finish. Check the form, then reload the page and try again.";
  }
  const { filledFieldCount: count } = result;
  switch (result.outcome) {
    case 'no-fields-detected':
      return 'djobi found no form on this page.';
    case 'nothing-filled':
      return 'The form kept nothing djobi wrote. Fill it in yourself.';
    case 'unverified':
      return "The page didn't answer, so check what was filled.";
    case 'complete':
    case 'incomplete':
      return `Filled ${count} field${count === 1 ? '' : 's'}.${
        result.outcome === 'incomplete' ? ' Still needed from you:' : ''
      }`;
  }
}
