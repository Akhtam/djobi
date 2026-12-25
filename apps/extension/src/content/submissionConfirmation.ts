/**
 * Tells whether the site took a submission. Pressing Submit proves nothing — a form that fails
 * validation looks the same — so this waits for the page to say so.
 *
 * Only words that appear after the submission count ("Thank you for applying"), or Ashby's own
 * success message. The form being gone
 * does not: a multi-page form's next page and a way back to the job list look the same. Words can be
 * missed; the panel then asks the candidate.
 */
import { collapseWhitespace } from './pageSignals';

const CONFIRMATION =
  /thank(s| you)[^.!?]{0,20} for (applying|(submitting )?your application)|application (has been |was |is )?(successfully )?(submitted|received|sent)\b|(we have|we['’]ve) received your application|successfully (applied|submitted your application)/i;

/** How long after the submission the page is watched. */
const WATCH_MS = 60_000;
/** Quiet period after a DOM change before the page is read. */
const SETTLE_MS = 250;
const NOT_SHOWN = 'script, style, noscript, template, [hidden], [aria-hidden="true"]';

/**
 * Where Ashby puts its success message, whose words each company may write itself. A published class,
 * for companies to style.
 */
const SUCCESS_CONTAINER = '.ashby-application-form-success-container';

function saysReceived(doc: Document): boolean {
  if (doc.querySelector(SUCCESS_CONTAINER)) return true;
  if (!CONFIRMATION.test(collapseWhitespace(doc.body?.textContent ?? ''))) return false;
  const shown = doc.body.cloneNode(true) as Element;
  for (const part of shown.querySelectorAll(NOT_SHOWN)) part.remove();
  return CONFIRMATION.test(collapseWhitespace(shown.textContent ?? ''));
}

/**
 * Calls `onConfirmed` once when the page shows the submission was received, and returns a stop
 * function.
 *
 * `onForm`: the page still shows the form that was submitted, so words it already carries are part of
 * the form. On a page that opened after the submission they are its answer.
 */
export function watchForConfirmation(
  doc: Document,
  onForm: boolean,
  onConfirmed: () => void,
): () => void {
  const saidBefore = onForm && saysReceived(doc);
  let settleId: ReturnType<typeof setTimeout> | undefined;

  function stop(): void {
    observer.disconnect();
    clearTimeout(settleId);
    clearTimeout(expireId);
  }

  function check(): void {
    if (saidBefore || !saysReceived(doc)) return;
    stop();
    onConfirmed();
  }

  const observer = new MutationObserver(() => {
    clearTimeout(settleId);
    settleId = setTimeout(check, SETTLE_MS);
  });
  const expireId = setTimeout(stop, WATCH_MS);
  observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
  check();
  return stop;
}
