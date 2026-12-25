import type { JobInfo } from '@djobi/shared';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { jobInfo, profile } from '../lib/testFixtures';
import { FitReport } from './FitReport';

const requirement = (text: string, kind: 'required' | 'preferred' = 'required') => ({
  text,
  kind,
  yearsOfExperience: null,
  importance: null,
  importanceTier: null,
  postingSignal: null,
});
const candidate = {
  ...profile,
  skills: ['Kubernetes'],
  workExperience: [
    {
      company: 'Beta',
      title: 'Engineer',
      startDate: '2020',
      endDate: null,
      bullets: ['Built payment services in Rust'],
      maxBullets: null,
      starredIndices: [],
      suppressIfEmpty: false,
    },
  ],
};
const show = (requirements: JobInfo['requirements']) =>
  render(<FitReport jobInfo={{ ...jobInfo, requirements }} profile={candidate} />);

describe('FitReport', () => {
  it('sorts requirements by what the profile shows for them, in words', () => {
    show([
      requirement('Rust payment services'),
      requirement('Kubernetes'),
      requirement('Haskell', 'preferred'),
    ]);
    const group = (name: string) =>
      within(screen.getByRole('heading', { name }).parentElement!).getByRole('listitem');
    expect(group('Your experience shows it')).toHaveTextContent('Rust payment services');
    expect(group('Your experience shows it')).toHaveTextContent('Built payment services in Rust');
    expect(group('Only listed as a skill')).toHaveTextContent('Kubernetes');
    expect(group('Not in your profile')).toHaveTextContent('Haskell · nice to have');
    expect(screen.queryByRole('heading', { name: 'Worth checking yourself' })).toBeNull();
    // Never a score.
    expect(screen.getByRole('region')).not.toHaveTextContent(/\d|%/);
  });

  it('says so when the posting names no requirements', () => {
    show([]);
    expect(screen.getByText(/names no requirements/)).toBeInTheDocument();
  });
});
