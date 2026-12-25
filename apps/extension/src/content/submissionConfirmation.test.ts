import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchForConfirmation } from './submissionConfirmation';

const FORM = '<form><input id="email" /><input type="file" name="resume" /></form>';
let stop: () => void = () => {};

function watch(onForm = true) {
  const onConfirmed = vi.fn();
  stop = watchForConfirmation(document, onForm, onConfirmed);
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

  it("takes Ashby's success message in whatever words the company wrote", async () => {
    const onConfirmed = watch();
    await show(
      '<div class="_a1 ashby-application-form-success-container"><h2>Success</h2><p>Talk soon!</p></div>',
      500,
    );
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it("does not take Ashby's failure message", async () => {
    const onConfirmed = watch();
    await show(
      '<div class="ashby-application-form-failure-container"><h2>We couldn\'t submit your application</h2></div>',
    );
    expect(onConfirmed).not.toHaveBeenCalled();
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

  it.each([
    ['a page of questions', '<label><input type="radio" name="q" />Yes</label>'],
    ['a review page', '<h1>Review</h1><button type="submit">Submit application</button>'],
    ['the list of jobs', '<a href="#backend">Backend Engineer</a>'],
  ])('does not take the form giving way to %s', async (_name, html) => {
    const onConfirmed = watch();
    await show(html);
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('reads a message whose HTML is wrapped across lines', async () => {
    const onConfirmed = watch();
    await show('<p>Thank you for\n      applying to Acme</p>', 500);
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
    const quiet = watch(false);
    await show('<p>Our jobs</p>');
    expect(quiet).not.toHaveBeenCalled();
    stop();

    document.body.innerHTML = '<h1>Thank you for applying</h1>';
    const onConfirmed = watch(false);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('gives up after a minute', async () => {
    const onConfirmed = watch();
    await vi.advanceTimersByTimeAsync(61_000);
    await show('<h1>Thank you for applying</h1>');
    expect(onConfirmed).not.toHaveBeenCalled();
  });
});
