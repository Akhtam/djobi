/**
 * The posting text an Application was analyzed from, fetched when it's opened: it is by far the
 * largest field on a record and the list doesn't carry it. Mount with a `key` per Application.
 */
import { useEffect, useState } from 'react';
import { isUnauthorized, userMessage } from '@djobi/http-client';

type PostingTextState =
  | { kind: 'loading' }
  | { kind: 'loaded'; text: string | null }
  | { kind: 'error'; message: string };

export function PostingText({
  load,
  loggedManually,
  onUnauthorized,
}: {
  /** Resolves with the text, or `null` if none was kept. Must be stable between renders. */
  load: () => Promise<string | null>;
  loggedManually: boolean;
  onUnauthorized: () => void;
}) {
  const [state, setState] = useState<PostingTextState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setState({ kind: 'loading' });
    load().then(
      (text) => {
        if (current) setState({ kind: 'loaded', text });
      },
      (error: unknown) => {
        if (!current) return;
        if (isUnauthorized(error)) onUnauthorized();
        else setState({ kind: 'error', message: userMessage(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [load, onUnauthorized, attempt]);

  if (state.kind === 'loading') {
    return (
      <p className="empty-hint" role="status">
        Loading the posting…
      </p>
    );
  }

  if (state.kind === 'error') {
    return (
      <p className="empty-hint" role="alert">
        Couldn’t load the posting. {state.message}{' '}
        <button type="button" className="button" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      </p>
    );
  }

  if (!state.text) {
    return (
      <p className="empty-hint">
        This one was saved before the posting text was kept, so there is no copy of it here. The
        posting link above is all there is — and it may not outlive the role.
      </p>
    );
  }

  return (
    <>
      <p className="empty-hint">
        The text the Analysis Step was given{' '}
        {loggedManually ? 'when you logged this' : 'for this run'} — not the live page, which may
        have changed or been taken down since.
      </p>
      <pre className="posting-text">{state.text}</pre>
    </>
  );
}
