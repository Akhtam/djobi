# 4. A submission counts once something confirms it

Date: 2026-12-25

## Status

Accepted.

## Context

djobi sees the candidate press the site's Submit. That doesn't show that the site accepted the form: one
that fails validation looks the same. But the page may navigate at once, so waiting for proof before
saving can lose the record. Response rates and the wait for a reply also depend on `applied` being true.

## Decision

Pressing Submit records the Application at once in the `saved` Stage, with the answers as the form held
them. It moves to `applied` when either

- the page confirms it within 10 minutes: confirmation wording, or Ashby's success message, appears
  (`content/submissionConfirmation.ts`); or
- the candidate says so in the panel, which asks while the submission is pending.

Clicking **Save application** in the panel is the candidate saying they applied, so it records `applied`.
Retrying a save that Submit started is not: it records `saved` and still asks.
The move is conditional on the row still being `saved`, so it can't undo a Stage set on the dashboard.

## Consequences

- The form disappearing is not a confirmation. The next page of a multi-page form, a review page and a
  link back to the job list look the same.
- A confirmation djobi can't read (another language, unusual wording) leaves a sent application in
  `saved` until the candidate answers.
- The pending submission outlives the run, because the confirmation is often on another page.
- `saved` covers both "kept for later" and "submitted, unconfirmed". Analytics leaves both out of response
  rates.
