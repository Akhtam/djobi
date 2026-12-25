# 3. Analysis and tailoring are separate steps

Date: 2026-12-25

## Status

Accepted.

## Context

Reading a posting is one cheap model call. Tailoring the resume and drafting answers takes the expensive
model, several calls and most of the wait. Whether a job is worth applying to can be judged from the
first alone.

## Decision

The Analysis Step only extracts Job Info. The panel compares its requirements with the Profile, and the
candidate then starts the Tailor Step, saves the job for later, or stops. The backend has one route per
model operation (`/extract-job`, `/tailor-resume`, `/answer-questions`), and the extension's service
worker composes them.

## Consequences

- A job the candidate rejects costs one cheap call.
- Applying takes one more click, and the two waits come one after the other.
- `analyzed` is a resting state of a run. It has Job Info but no resume or answers, so code that needs
  them goes through `asAnalyzedRun`, not `asExtractedRun`.
- The Fit Report is a list of requirements, not a score, for the same reason Keyword Coverage is.
