/** The analyzed Job Description, folded away: for correcting it and analyzing again. */
import { useState } from 'react';
import type { JobDescription } from './useJobDescription';

export function DescriptionEditor({
  jobDescription,
  editable,
  onAnalyze,
}: {
  jobDescription: JobDescription;
  editable: boolean;
  onAnalyze: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="page-text-editor">
      <button type="button" className="btn-link" onClick={() => setOpen((prev) => !prev)}>
        {open ? 'Hide job description editor' : 'Edit job description'}
      </button>
      {open && (
        <>
          <p className="hint">
            Wrong job title or company, or missing something? Edit the posting here and run the
            analysis again.
          </p>
          <label className="field-label" htmlFor="review-job-description">
            Job description
          </label>
          <textarea
            id="review-job-description"
            className="page-text-input"
            value={jobDescription.text}
            disabled={!editable}
            onChange={(e) => jobDescription.edit(e.target.value)}
          />
          <button
            type="button"
            className="btn-secondary"
            onClick={onAnalyze}
            disabled={!jobDescription.text.trim() || !editable}
          >
            Re-analyze
          </button>
        </>
      )}
    </div>
  );
}
