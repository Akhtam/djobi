/**
 * Tells whether the site took a submission. Pressing Submit proves nothing — a form that fails
 * validation looks the same — so this waits for the page to say so.
 *
 * Two things count: words that appear after the submission ("Thank you for applying"), or the form
 * being gone for good with no other form in its place. Both can be missed; the panel then asks the
 * candidate.
 */
import { isJobApplicationPage } from './detect';

const CONFIRMATION =
  /thank(s| you)[^.!?]{0,20} for (applying|(submitting )?your application)|application (has been |was |is )?(successfully )?(submitted|received|sent)\b|(we have|we['’]ve) received your application|successfully (applied|submitted your application)/i;

/** How long after the submission the page is watched. */
const WATCH_MS = 60_000;
/** Quiet period after a DOM change before the page is read. */
const SETTLE_MS = 250;
/** How long the form must stay gone; many forms are swapped for a spinner while sending. */
const GONE_MS = 3_000;

const NOT_SHOWN = 'script, style, noscript, template, [hidden], [aria-hidden="true"]';

function saysReceived(doc: Document): boolean {
  if (!CONFIRMATION.test(doc.body?.textContent ?? '')) return false;
  const shown = doc.body.cloneNode(true) as Element;
  for (const part of shown.querySelectorAll(NOT_SHOWN)) part.remove();
  return CONFIRMATION.test((shown.textContent ?? '').replace(/\s+/g, ' '));
}

/**
 * Calls `onConfirmed` once when the page shows the submission was received, and returns a stop
 * function.
 *
 * `formFields` are the submitted form's elements. Empty on a page that opened after the
 * submission: there, only words count, including words it opened with.
 */
export function watchForConfirmation(
  doc: Document,
  formFields: readonly Element[],
  onConfirmed: () => void,
): () => void {
  const saidBefore = formFields.length > 0 && saysReceived(doc);
  let settleId: ReturnType<typeof setTimeout> | undefined;
  let goneId: ReturnType<typeof setTimeout> | undefined;

  const formIsGone = () =>
    formFields.length > 0 &&
    formFields.every((element) => !element.isConnected) &&
    !isJobApplicationPage(doc);

  function stop(): void {
    observer.disconnect();
    clearTimeout(settleId);
    clearTimeout(goneId);
    clearTimeout(expireId);
  }

  function confirm(): void {
    stop();
    onConfirmed();
  }

  function check(): void {
    if (!saidBefore && saysReceived(doc)) return confirm();
    clearTimeout(goneId);
    if (formIsGone()) {
      goneId = setTimeout(() => {
        if (formIsGone()) confirm();
      }, GONE_MS);
    }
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
