/**
 * The panel shell: Profile bootstrap, the tab switch, and the question-card hand-off to the Ask
 * Tab. Each flow is tested in its own module.
 */
import type { Profile } from '@djobi/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { HttpError } from '../lib/callBackend';
import { App } from './App';
import {
  analyzeAndTailor,
  jobPageData,
  panelClient,
  panelRawClient,
  profile,
  resetPanelTestEnv,
  stubChrome,
} from './panelTestHarness';

describe('panel App', () => {
  beforeEach(resetPanelTestEnv);

  it('prompts to set up a profile when none exists yet', async () => {
    const { openOptionsPage } = await stubChrome({
      tabUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      profile: null,
    });

    render(<App client={panelClient()} />);

    await screen.findByText("Set up your profile and you're ready to go.");
    fireEvent.click(screen.getByRole('button', { name: 'Open profile settings' }));
    expect(openOptionsPage).toHaveBeenCalled();
  });

  it('leaves loading after a profile request fails and retries successfully', async () => {
    const { openOptionsPage } = await stubChrome({
      tabUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      profile,
      profileFailures: ['backend unavailable', null],
    });

    render(<App client={panelClient()} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't load your profile/i);
    expect(screen.getByRole('button', { name: 'Open profile settings' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open profile settings' }));
    expect(openOptionsPage).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading profile' }));

    expect(await screen.findByRole('button', { name: 'Analyze' })).toBeInTheDocument();
    // Two asks, not two requests: the retry is the shell asking the client again, which is the
    // only fact this module owns.
    expect(panelRawClient().getProfile).toHaveBeenCalledTimes(2);
  });

  it('adopts a session found in the dashboard’s shared cookie instead of asking to sign in', async () => {
    // No local bearer token, but the dashboard already has one — `chrome.cookies.get` is this
    // extension's only way to see it (`sharedSessionCookie.ts`). The first `getProfile` 401s the
    // way a genuinely signed-out extension would; the second (after adoption) succeeds.
    const { setCookie } = await stubChrome({
      tabUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      profile,
      profileFailures: [
        new HttpError('http', '/profile', '/profile failed (401): Authentication required', 401),
        null,
      ],
    });
    setCookie('better-auth.session_token', 'dashboard-session-token');

    render(<App client={panelClient()} />);

    expect(await screen.findByRole('button', { name: 'Analyze' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(panelRawClient().getProfile).toHaveBeenCalledTimes(2);
  });

  it('asks to sign in, not to check the backend, when there is no local session and no shared one to adopt', async () => {
    const { openOptionsPage } = await stubChrome({
      tabUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      profile,
      profileFailures: [
        new HttpError('http', '/profile', '/profile failed (401): Authentication required', 401),
      ],
    });

    render(<App client={panelClient()} />);

    // A 401 that survives `withSessionRecovery`'s adopt-and-retry means there is nothing to sign in
    // with, which needs different advice from an unreachable backend.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/not signed in/i);
    expect(alert).not.toHaveTextContent(/backend/i);
    fireEvent.click(screen.getByRole('button', { name: 'Open profile settings' }));
    expect(openOptionsPage).toHaveBeenCalled();
  });

  it('offers no tabs until a profile exists', async () => {
    await stubChrome({ tabUrl: 'https://boards.greenhouse.io/acme/jobs/1', profile: null });

    render(<App client={panelClient()} />);

    await screen.findByText("Set up your profile and you're ready to go.");
    expect(screen.queryByRole('button', { name: 'Log' })).not.toBeInTheDocument();
  });

  it('switches between autofilling and logging an application by hand', async () => {
    await stubChrome({ tabUrl: 'https://boards.greenhouse.io/acme/jobs/1', profile, jobPageData });

    render(<App client={panelClient()} />);
    await screen.findByRole('button', { name: 'Analyze' });

    fireEvent.click(screen.getByRole('button', { name: 'Log' }));

    expect(await screen.findByRole('heading', { name: 'Log an application' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Analyze' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Autofill' }));

    expect(await screen.findByRole('button', { name: 'Analyze' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Log an application' })).not.toBeInTheDocument();
  });

  /**
   * Extracting a posting on the Log tab is a model call, so switching tabs must not throw the
   * result away.
   */

  it('keeps what was typed on the Log tab across a switch to Autofill and back', async () => {
    await stubChrome({ tabUrl: 'https://boards.greenhouse.io/acme/jobs/1', profile, jobPageData });

    render(<App client={panelClient()} />);
    await screen.findByRole('button', { name: 'Analyze' });

    fireEvent.click(screen.getByRole('button', { name: 'Log' }));
    const posting = await screen.findByPlaceholderText(/Paste the posting/);
    fireEvent.change(posting, { target: { value: 'Staff Engineer at Globex.' } });

    fireEvent.click(screen.getByRole('button', { name: 'Autofill' }));
    await screen.findByRole('button', { name: 'Analyze' });
    fireEvent.click(screen.getByRole('button', { name: 'Log' }));

    expect(await screen.findByPlaceholderText(/Paste the posting/)).toHaveValue(
      'Staff Engineer at Globex.',
    );
  });

  /**
   * The footer belongs to the pipeline run, and a run can be mid-review while the candidate is on
   * the Log tab — a "Fill form" button over a form that has nothing to do with the open tab would
   * fill the page behind it.
   */

  it('keeps the run footer off the Log tab', async () => {
    await stubChrome({ tabUrl: 'https://boards.greenhouse.io/acme/jobs/1', profile, jobPageData });

    render(<App client={panelClient()} />);
    await analyzeAndTailor();
    await screen.findByRole('button', { name: 'Fill form' });

    fireEvent.click(screen.getByRole('button', { name: 'Log' }));

    expect(screen.queryByRole('button', { name: 'Fill form' })).not.toBeInTheDocument();
  });

  it('offers the Ask tab with no run at all — a question needs no job page to be worth answering', async () => {
    await stubChrome({ tabUrl: 'https://boards.greenhouse.io/acme/jobs/1', profile });

    render(<App client={panelClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask' }));

    expect(await screen.findByLabelText('Application question')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    // The pill describes the pipeline run, and there is no run on this tab for it to be about.
    expect(screen.queryByRole('status', { name: '' })).toBeNull();
  });

  it('hands a drafted answer to the Ask tab and writes the refinement back to its card', async () => {
    await stubChrome({
      tabUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      profile,
      jobPageData,
      tabId: 1,
      chatReply: { reply: 'Shortened it.', revisedAnswer: 'A tighter answer.' },
    });

    render(<App client={panelClient()} />);
    await analyzeAndTailor();
    await screen.findByRole('button', { name: 'Fill form' });

    fireEvent.click(screen.getByRole('button', { name: 'Refine with AI' }));

    // Seeded with the question and its current draft, on the Ask tab. Both are scoped to the Ask
    // pane: the autofill pane stays mounted, so the same text is also on screen in the card it
    // came from.
    await screen.findByRole('button', { name: 'Send' });
    expect(document.querySelector('.ask-subject')?.textContent).toContain(
      'Why do you want to work here?',
    );
    expect(document.querySelector('.ask-context')?.textContent).toContain('Draft answer.');

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Shorter.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Use this answer' }));

    fireEvent.click(screen.getByRole('button', { name: 'Autofill' }));
    expect(await screen.findByDisplayValue('A tighter answer.')).toBeInTheDocument();
  });
  it("reports the Fill Step's outcome in the header pill, which is the shell's own reading of the run", async () => {
    // The pill is the one thing the shell does with the run. It is suppressed on the other tabs,
    // because there is no run there for it to be about.
    await stubChrome({
      tabUrl: 'https://jobs.lever.co/acme/1/apply',
      profile,
      jobPageData,
      pageKeepsNothing: true,
    });

    render(<App client={panelClient()} />);
    await analyzeAndTailor();
    await screen.findByRole('button', { name: 'Fill form' });
    fireEvent.click(screen.getByRole('button', { name: 'Fill form' }));

    expect(await screen.findByText('Nothing filled')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Log' }));
    expect(screen.queryByText('Nothing filled')).not.toBeInTheDocument();
  });

  it('moves the header pill with the tab it describes, from the click rather than from the store', async () => {
    // The pill, the tab body and the footer must all read the reconciled status. The stored run
    // lags a click until the background writes.
    const { resolveFill } = await stubChrome({
      tabUrl: 'https://jobs.lever.co/acme/1/apply',
      profile,
      jobPageData,
      holdFill: true,
    });

    render(<App client={panelClient()} />);
    await analyzeAndTailor();
    await screen.findByRole('button', { name: 'Fill form' });
    expect(screen.getByText('Ready to fill')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Fill form' }));

    // Immediately, on the optimistic status alone — no storage round-trip has happened yet.
    expect(screen.getByText('Filling…')).toBeInTheDocument();
    expect(screen.queryByText('Ready to fill')).not.toBeInTheDocument();

    act(() => resolveFill());
    expect(await screen.findByText('Done')).toBeInTheDocument();
  });

  describe('when the profile changed on another page', () => {
    const JOB_URL = 'https://boards.greenhouse.io/acme/jobs/1';

    it('clears the no-profile screen once there is one', async () => {
      const options = { tabUrl: JOB_URL, profile: null as Profile | null };
      await stubChrome(options);
      render(<App client={panelClient()} />);
      await screen.findByText(/Set up your profile/);
      options.profile = profile;
      fireEvent.focus(window);
      expect(await screen.findByRole('button', { name: 'Analyze' })).toBeInTheDocument();
    });

    it('clears the signed-out screen after signing in, also on a tab switch', async () => {
      const { activate } = await stubChrome({
        tabUrl: JOB_URL,
        profile,
        profileFailures: [new HttpError('http', '/profile', 'GET /profile failed', 401), null],
      });
      render(<App client={panelRawClient()} />);
      await screen.findByText(/You're not signed in/);
      act(() => activate(1));
      expect(await screen.findByRole('button', { name: 'Analyze' })).toBeInTheDocument();
      expect(screen.queryByText(/You're not signed in/)).not.toBeInTheDocument();
    });

    it('keeps the profile it has when the check fails', async () => {
      await stubChrome({ tabUrl: JOB_URL, profile, profileFailures: [null, 'down'] });
      render(<App client={panelClient()} />);
      await screen.findByRole('button', { name: 'Analyze' });
      await act(async () => void fireEvent.focus(window));
      expect(screen.getByRole('button', { name: 'Analyze' })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('puts the profile away when signing out', async () => {
    await stubChrome({
      tabUrl: null,
      profile,
      profileFailures: [null, new HttpError('http', '/profile', 'GET /profile failed', 401)],
    });
    render(<App client={panelRawClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByText(/You're not signed in/);
    expect(screen.queryByRole('button', { name: 'Analyze' })).not.toBeInTheDocument();
  });
});
