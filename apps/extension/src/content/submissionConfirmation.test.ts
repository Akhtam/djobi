import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchForConfirmation } from './submissionConfirmation';

const FORM = '<form><input id="email" /><input type="file" name="resume" /></form>';
let stop: () => void = () => {};

function watch(formFields: Element[] = [document.querySelector('#email')!]) {
  const onConfirmed = vi.fn();
  stop = watchForConfirmation(document, formFields, onConfirmed);
  return onConfirmed;
}

/** Changes the page and lets the observer and every wait elapse. */
async function show(html: string, ms = 5_000) {
  document.body.innerHTML = html;
  await vi.advanceTimersByTimeAsync(ms);
}

describe('watchForConfirmation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = FORM;
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it.each([
    'Thank you for applying!',
    'Thanks for applying to Acme',
    'Your application has been submitted.',
    'Application submitted',
    'We have received your application',
    'We’ve received your application',
    'You have successfully applied',
    'Thank you for your application',
  ])('takes “%s” as the site confirming', async (text) => {
    const onConfirmed = watch();
    await show(`<h1>${text}</h1>`, 500);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('takes it from a message shown beside the form', async () => {
    const onConfirmed = watch();
    await show(`${FORM}<p>Thank you for applying</p>`, 500);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('does not take words that were on the form all along', async () => {
    document.body.innerHTML = `${FORM}<p>Once your application has been submitted, we review it.</p>`;
    const onConfirmed = watch();
    await show(`${document.body.innerHTML}<p role="alert">Email is required</p>`);
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('does not take words the page carries but does not show', async () => {
    const onConfirmed = watch();
    await show(`${FORM}<script type="application/json">{"done":"Thank you for applying"}</script>`);
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('takes the form being gone for good, with no form in its place', async () => {
    const onConfirmed = watch();
    await show('<p>See you soon.</p>');
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('does not take a form that is replaced by a spinner and comes back', async () => {
    const onConfirmed = watch();
    await show('<p>Sending…</p>', 1_000);
    await show(FORM);
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('does not take the next page of the form', async () => {
    const onConfirmed = watch();
    await show('<form><label>LinkedIn <input name="linkedin" /></label></form>');
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('confirms on a page that opened after the submission only by its words', async () => {
    document.body.innerHTML = '<p>Home</p>';
    const quiet = watch([]);
    await show('<p>Our jobs</p>');
    expect(quiet).not.toHaveBeenCalled();
    stop();

    document.body.innerHTML = '<h1>Thank you for applying</h1>';
    const onConfirmed = watch([]);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('gives up after a minute', async () => {
    const onConfirmed = watch();
    await vi.advanceTimersByTimeAsync(61_000);
    await show('<h1>Thank you for applying</h1>');
    expect(onConfirmed).not.toHaveBeenCalled();
  });
});
