/**
 * Asks before djobi fills a form that another site embeds in this page. It may be the employer's
 * applicant system, or an advertisement asking for the candidate's details.
 */
import { useEffect, useState } from 'react';
import { notify } from '../lib/messages';
import { getBlockedFormOrigin, subscribeDetectedPage } from '../lib/tabStore/detectedPage';

export function FormOriginBanner({ tabId }: { tabId: number }) {
  const [origin, setOrigin] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const refresh = () =>
      void getBlockedFormOrigin(tabId).then((blocked) => {
        if (current) setOrigin(blocked);
      });
    refresh();
    const unsubscribe = subscribeDetectedPage(tabId, refresh);
    return () => {
      current = false;
      unsubscribe();
    };
  }, [tabId]);

  if (!origin) return null;
  const { host } = new URL(origin);

  return (
    <div className="inline-error inline-warning" role="status">
      <div className="inline-error-body">
        <p>
          <strong>The form on this page belongs to another site: {host}</strong>
        </p>
        <p>
          djobi won't put your details in it unless you allow it. Only do that if you recognize the
          site as the employer's or its application system.
        </p>
      </div>
      <button
        type="button"
        className="btn-secondary"
        onClick={() => notify({ type: 'APPROVE_FORM_ORIGIN', tabId, origin })}
      >
        Allow {host}
      </button>
    </div>
  );
}
