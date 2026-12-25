/**
 * Asks whether a submission went out when the site didn't say so in a way djobi could read. Shown
 * whatever page the tab is on by now: a confirmation page has no run of its own.
 */
import { useEffect, useState } from 'react';
import { notify } from '../lib/messages';
import {
  getPendingSubmission,
  subscribePendingSubmission,
  type PendingSubmission,
} from '../lib/tabStore/submission';

export function SubmissionBanner({ tabId }: { tabId: number }) {
  const [submission, setSubmission] = useState<PendingSubmission | null>(null);

  useEffect(() => {
    let current = true;
    const refresh = () =>
      void getPendingSubmission(tabId).then((pending) => {
        if (current) setSubmission(pending);
      });
    refresh();
    const unsubscribe = subscribePendingSubmission(tabId, refresh);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [tabId]);

  // Nothing to ask until it is on record, nor once it is known to have gone out.
  if (!submission?.applicationId || submission.confirmed) return null;

  const resolve = (submitted: boolean) => notify({ type: 'RESOLVE_SUBMISSION', tabId, submitted });

  return (
    <div className="inline-error inline-warning submission-banner" role="status">
      <div className="inline-error-body">
        <p>
          <strong>
            Did your application for {submission.roleTitle} at {submission.company} go through?
          </strong>
        </p>
        <p>
          {submission.failed
            ? "djobi couldn't mark it as applied. Try again."
            : 'It is saved, but not marked as applied until you or the site confirm it.'}
        </p>
      </div>
      <div className="submission-actions">
        <button type="button" className="btn-primary" onClick={() => resolve(true)}>
          I submitted it
        </button>
        <button type="button" className="btn-secondary" onClick={() => resolve(false)}>
          Not yet
        </button>
      </div>
    </div>
  );
}
