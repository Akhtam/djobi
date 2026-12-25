/**
 * The PDF an Application was sent with, rendered again on request from what the Application keeps:
 * the Tailored Resume and the profile details printed around it. Mount with a `key` per Application.
 */
import { useEffect, useRef, useState } from 'react';
import { isUnauthorized, userMessage } from '@djobi/http-client';

type SentResumeState =
  | { kind: 'idle' | 'loading' | 'none' }
  | { kind: 'ready'; url: string }
  | { kind: 'error'; message: string };

export function SentResume({
  load,
  onUnauthorized,
}: {
  /** Resolves with the PDF, or `null` if no resume was attached through djobi. */
  load: () => Promise<ArrayBuffer | null>;
  onUnauthorized: () => void;
}) {
  const [state, setState] = useState<SentResumeState>({ kind: 'idle' });
  const mounted = useRef(true);
  const url = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (url.current) URL.revokeObjectURL(url.current);
    };
  }, []);

  async function show() {
    setState({ kind: 'loading' });
    try {
      const pdf = await load();
      if (!mounted.current) return;
      if (!pdf) return setState({ kind: 'none' });
      url.current = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
      setState({ kind: 'ready', url: url.current });
    } catch (error) {
      if (!mounted.current) return;
      if (isUnauthorized(error)) onUnauthorized();
      else setState({ kind: 'error', message: userMessage(error) });
    }
  }

  if (state.kind === 'ready') {
    return <iframe className="sent-resume" src={state.url} title="Resume as sent" />;
  }
  if (state.kind === 'none') {
    return (
      <p className="empty-hint">
        This application has no resume on record as sent: its form took none from djobi, or it was
        saved before djobi kept it.
      </p>
    );
  }
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={state.kind === 'loading'}
        onClick={() => void show()}
      >
        {state.kind === 'loading' ? 'Rendering…' : 'Show the PDF you sent'}
      </button>
      {state.kind === 'error' && (
        <p className="empty-hint" role="alert">
          Couldn’t render the PDF. {state.message}
        </p>
      )}
    </>
  );
}
