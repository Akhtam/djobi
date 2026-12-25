/**
 * The detail page for one application: the stage picker, notes, and the job-posting link. Failure
 * and rollback behavior for these same controls lives in `application-mutations` instead — this
 * file is the happy-path UI.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { HttpError } from '@djobi/http-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixtureDashboardClient, type DashboardClient } from '../lib/dashboardClient';
import { fixtureApplications } from '../lib/fixtures';
import { deferred, renderDashboard, tabTo } from './test-utils';

describe('application detail', () => {
  beforeEach(() => {
    window.location.hash = '#/applications/app-brex';
  });

  it('shows the current stage as the dropdown’s value', async () => {
    renderDashboard();
    const picker = await screen.findByRole('combobox', { name: 'Application stage' });

    expect(picker).toHaveValue('onsite');
  });

  it('advances the stage from the dropdown', async () => {
    const { user } = renderDashboard();
    const picker = await screen.findByRole('combobox', { name: 'Application stage' });

    await user.selectOptions(picker, 'rejected');

    await waitFor(() => expect(picker).toHaveValue('rejected'));
  });

  it('reaches and operates the stage control by keyboard alone', async () => {
    const { user } = renderDashboard();
    const picker = await screen.findByRole('combobox', { name: 'Application stage' });

    // A native select is why this is trivially true. The hand-built ARIA radiogroup this replaced
    // used a roving tabindex with no arrow-key handler, which left it focusable and inoperable.
    await tabTo(user, picker);
    await user.selectOptions(picker, 'applied');

    await waitFor(() => expect(picker).toHaveValue('applied'));
  });

  it('carries a stage change back to the list', async () => {
    const { user } = renderDashboard();
    const picker = await screen.findByRole('combobox', { name: 'Application stage' });
    await user.selectOptions(picker, 'rejected');
    await waitFor(() => expect(picker).toHaveValue('rejected'));

    await user.click(screen.getByRole('link', { name: '← Applications' }));

    const select = await screen.findByRole('combobox', {
      name: /Stage for Senior Frontend Engineer/,
    });
    expect(select).toHaveValue('rejected');
  });

  it('deletes an application once the confirmation is given, and returns to the list', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });

    await user.click(screen.getByRole('button', { name: /^Delete application to/ }));
    await user.click(screen.getByRole('button', { name: 'Yes, delete' }));

    await screen.findByRole('heading', { level: 1, name: 'Applications' });
    expect(
      screen.queryByRole('combobox', { name: /Stage for Senior Frontend Engineer/ }),
    ).not.toBeInTheDocument();
  });

  it('asks first, and leaves the application in place when the ask is declined', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });

    await user.click(screen.getByRole('button', { name: /^Delete application to/ }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));

    expect(screen.queryByRole('button', { name: 'Yes, delete' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' }),
    ).toBeInTheDocument();
  });

  it('lists notes newest first', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));

    const notes = screen.getAllByRole('listitem').filter((li) => li.className === 'note');
    expect(notes[0]).toHaveTextContent(/disagreed with a technical decision/);
  });

  it('filters notes by category', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));

    await user.click(screen.getByRole('button', { name: /^Technical/ }));

    expect(screen.getByText(/debug a race in a React effect/)).toBeInTheDocument();
    expect(screen.queryByText(/Recruiter screen booked/)).not.toBeInTheDocument();
  });

  it('appends a note and clears only the text', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));

    await user.click(screen.getByRole('radio', { name: 'Technical' }));
    const textarea = screen.getByRole('textbox', { name: 'Note' });
    await user.type(textarea, 'They asked about suspense boundaries.');
    await user.click(screen.getByRole('button', { name: 'Add note' }));

    expect(await screen.findByText('They asked about suspense boundaries.')).toBeInTheDocument();
    expect(textarea).toHaveValue('');
    expect(screen.getByRole('radio', { name: 'Technical' })).toBeChecked();
  });

  it('will not submit an empty note', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));

    expect(screen.getByRole('button', { name: 'Add note' })).toBeDisabled();
  });

  it('offers no way to edit a note — a correction is a new entry', async () => {
    // Deleting is supported; editing is not, and the distinction is the point. A note you rewrite
    // in place is history you can no longer trust, while a note you remove is one you are saying
    // never belonged in the log.
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));

    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
  });

  it('deletes a note once the confirmation is given', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));
    const [first] = screen.getAllByRole('button', { name: /^Delete note/ });

    await user.click(first!);
    await user.click(screen.getByRole('button', { name: 'Yes, delete' }));

    await waitFor(() =>
      expect(screen.queryByText(/disagreed with a technical decision/)).not.toBeInTheDocument(),
    );
  });

  it('asks first, and leaves the note alone when the ask is declined', async () => {
    // One click from an irreversible delete is the wrong shape for an append-only log that exists
    // to still be there months later — so the button arms, and the second click commits.
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));
    const [first] = screen.getAllByRole('button', { name: /^Delete note/ });

    await user.click(first!);
    await user.click(screen.getByRole('button', { name: 'Keep it' }));

    expect(screen.getByText(/disagreed with a technical decision/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Yes, delete' })).not.toBeInTheDocument();
  });

  it('arms only the note that was clicked', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));

    await user.click(screen.getAllByRole('button', { name: /^Delete note/ })[0]!);

    expect(screen.getAllByRole('button', { name: 'Yes, delete' })).toHaveLength(1);
  });

  it('names the note each delete button belongs to, so the log is operable without sight', async () => {
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Notes' }));

    // Three notes, three buttons, no two of them called the same thing.
    const names = screen
      .getAllByRole('button', { name: /^Delete note/ })
      .map((button) => button.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(names.length);
  });

  it('says so when an application had no freeform questions', async () => {
    const { user } = renderDashboard({ hash: '#/applications/app-sonar' });
    await screen.findByRole('heading', { name: 'Sonar · Geneva, Switzerland' });

    await user.click(screen.getByRole('tab', { name: 'Materials' }));
    expect(screen.getByText('Drafted answers (0)')).toBeInTheDocument();
    expect(screen.getByText('This form had no freeform questions.')).toBeInTheDocument();
  });

  it('links out to the posting without leaking the referrer', async () => {
    renderDashboard();
    const link = await screen.findByRole('link', {
      name: /Open the Brex job posting in a new tab/,
    });

    expect(link).toHaveAttribute('href', 'https://boards.greenhouse.io/brex/jobs/4012');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  /**
   * Job-board URLs run long enough to push the record's own content off the first screen, so the
   * detail page shows the same pill the rows do and keeps the URL on the `title`.
   */
  it('does not print the raw job URL', async () => {
    renderDashboard({ hash: '#/applications/app-brex' });
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });

    expect(
      screen.queryByText('https://boards.greenhouse.io/brex/jobs/4012'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open the Brex job posting/ })).toHaveAttribute(
      'title',
      'https://boards.greenhouse.io/brex/jobs/4012',
    );
  });
});

/** The posting the run analyzed, and what the resume had to show for its requirements. */
describe('what the analysis read, and what it found', () => {
  beforeEach(() => {
    window.location.hash = '#/applications/app-brex';
  });

  it('shows the posting text the analysis was given, not the live page', async () => {
    // The point of keeping it: a job-board URL 404s within months of the role closing, and this is
    // then the only copy of what was applied to — and the only way to ask why extraction produced
    // what it did.
    const { user } = renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });
    await user.click(screen.getByRole('tab', { name: 'Posting' }));

    expect(
      await screen.findByText(/We are looking for a Senior Frontend Engineer/),
    ).toBeInTheDocument();
  });

  it('says the posting was not kept, for a row saved before it was stored', async () => {
    // Every row written before the column existed has `rawDescription: null`, and nothing
    // backfills one. An empty tab that explains itself is the honest rendering of that.
    const { user } = renderDashboard({ hash: '#/applications/app-sonar' });
    await screen.findByRole('heading', { name: /Sonar/ });
    await user.click(screen.getByRole('tab', { name: 'Posting' }));

    expect(await screen.findByText(/saved before the posting text was kept/i)).toBeInTheDocument();
  });

  /** The Posting tab opened over a client whose posting request the test controls. */
  async function openPosting(getPostingText: DashboardClient['getPostingText']) {
    const client = { ...createFixtureDashboardClient(fixtureApplications), getPostingText };
    const { user } = renderDashboard({ client });
    await user.click(await screen.findByRole('tab', { name: 'Posting' }));
    return user;
  }

  it('fetches the posting only once its tab is opened', async () => {
    const getPostingText = vi.fn(() => Promise.resolve('The posting'));
    const client = { ...createFixtureDashboardClient(fixtureApplications), getPostingText };
    const { user } = renderDashboard({ client });
    const tab = await screen.findByRole('tab', { name: 'Posting' });
    expect(getPostingText).not.toHaveBeenCalled();

    await user.click(tab);

    expect(await screen.findByText('The posting')).toBeInTheDocument();
    expect(getPostingText).toHaveBeenCalledExactlyOnceWith('app-brex');
  });

  it('says the posting is loading rather than that none was kept', async () => {
    const posting = deferred<string | null>();
    await openPosting(() => posting.promise);

    expect(screen.getByRole('status')).toHaveTextContent('Loading the posting…');
    expect(screen.queryByText(/saved before the posting text/i)).not.toBeInTheDocument();

    posting.resolve('The posting');
    expect(await screen.findByText('The posting')).toBeInTheDocument();
  });

  it('offers another try when the posting could not be loaded', async () => {
    const getPostingText = vi
      .fn<DashboardClient['getPostingText']>()
      .mockRejectedValueOnce(new Error('Backend unreachable'))
      .mockResolvedValueOnce('The posting');
    const user = await openPosting(getPostingText);

    expect(await screen.findByRole('alert')).toHaveTextContent('Backend unreachable');
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('The posting')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for a sign-in when the session ended before the posting was opened', async () => {
    await openPosting(() =>
      Promise.reject(new HttpError('http', '/applications/app-brex', 'failed (401)', 401)),
    );

    expect(await screen.findByLabelText(/password/i)).toBeInTheDocument();
  });

  it('ignores an answer for an application that is no longer the one on screen', async () => {
    const brex = deferred<string | null>();
    await openPosting((id) => (id === 'app-brex' ? brex.promise : Promise.resolve(null)));

    window.location.hash = '#/applications/app-sonar';
    expect(await screen.findByText(/saved before the posting text/i)).toBeInTheDocument();
    await act(async () => brex.resolve('The Brex posting'));

    expect(screen.queryByText('The Brex posting')).not.toBeInTheDocument();
  });

  it('badges a requirement the resume could not evidence', async () => {
    renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });

    const requirement = screen
      .getByText('5+ years building production React applications')
      .closest('li')!;
    expect(requirement).toHaveTextContent('Unconfirmed');
  });

  it('leaves an evidenced requirement unbadged — the good case is the common one', async () => {
    renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });

    const requirement = screen.getByText('Experience with design systems at scale').closest('li')!;
    expect(requirement).not.toHaveTextContent('Evidenced');
  });

  it('names the profile bullet that was dropped from the resume, since that one is fixable', async () => {
    // `omitted-profile-evidence` is the verdict worth acting on: the evidence exists in the
    // Profile and this resume left it out, so the requirement reads unsupported to the employer
    // over a bullet the candidate has already written.
    renderDashboard();
    await screen.findByRole('heading', { name: 'Brex · Infrastructure · Remote (US)' });

    const requirement = screen
      .getByText('Experience improving frontend performance at scale')
      .closest('li')!;
    expect(requirement).toHaveTextContent('Dropped from resume');
    expect(requirement).toHaveTextContent(/Reduced p99 checkout latency/);
  });

  it('badges nothing for a row saved before verdicts were computed', async () => {
    renderDashboard({ hash: '#/applications/app-sonar' });
    await screen.findByRole('heading', { name: /Sonar/ });

    expect(screen.getByText('Deep JVM experience').closest('li')).not.toHaveTextContent(
      /Unconfirmed|No evidence|Dropped from resume|Skill only/,
    );
  });
});

describe('stage history and waiting', () => {
  const day = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
  const waiting = {
    ...structuredClone(fixtureApplications[0]!),
    id: 'app-waiting',
    stage: 'applied' as const,
    createdAt: ago(50),
    stageHistory: [
      { stage: 'saved' as const, at: ago(50) },
      { stage: 'applied' as const, at: ago(45) },
    ],
  };

  it('shows how the application got to its stage, a change just made included', async () => {
    const client = createFixtureDashboardClient([waiting]);
    const { user } = renderDashboard({ client, hash: '#/applications/app-waiting' });
    const history = await screen.findByRole('list', { name: 'Stage history' });
    expect(
      within(history)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([expect.stringMatching(/^Saved/), expect.stringMatching(/^Applied/)]);

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Application stage' }),
      'phone_screen',
    );
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(3));
    expect(within(history).getAllByRole('listitem')[2]).toHaveTextContent(/^Phone screen/);
  });

  it('offers to close a wait that has gone on for over a month, here and in the list', async () => {
    const client = createFixtureDashboardClient([waiting]);
    const { user } = renderDashboard({ client });
    expect(await screen.findByText('45 days without a reply')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: waiting.roleTitle }));

    await user.click(await screen.findByRole('button', { name: 'Mark as no reply' }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Application stage' })).toHaveValue('no_reply'),
    );
    expect(screen.queryByText('45 days without a reply')).not.toBeInTheDocument();
  });
});

describe('the PDF that was sent', () => {
  beforeEach(() => {
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:sent'), revokeObjectURL: vi.fn() });
  });

  const open = async (sent: () => Promise<ArrayBuffer | null>) => {
    const getSentResume = vi.fn(sent);
    const client = { ...createFixtureDashboardClient(fixtureApplications), getSentResume };
    const { user } = renderDashboard({ client, hash: '#/applications/app-brex' });
    await user.click(await screen.findByRole('tab', { name: 'Materials' }));
    await user.click(screen.getByRole('button', { name: 'Show the PDF you sent' }));
    expect(getSentResume).toHaveBeenCalledWith('app-brex');
  };

  it('is rendered again on request', async () => {
    await open(() => Promise.resolve(new Uint8Array([37, 80, 68, 70]).buffer));
    expect(await screen.findByTitle('Resume as sent')).toHaveAttribute('src', 'blob:sent');
  });

  it('says so when no resume was attached through djobi', async () => {
    await open(() => Promise.resolve(null));
    expect(await screen.findByText(/has no resume on record as sent/)).toBeInTheDocument();
  });

  it('says so when it could not be rendered', async () => {
    await open(() => Promise.reject(new Error('down')));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn’t render/);
  });

  it('asks to sign in again on a 401', async () => {
    await open(() => Promise.reject(new HttpError('http', '/applications', 'failed (401)', 401)));
    expect(await screen.findByLabelText(/password/i)).toBeInTheDocument();
  });
});
