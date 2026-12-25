# djobi — notes for agents

Chrome extension that autofills job applications, plus a backend and a tracking dashboard. This file
holds only what the code can't tell you; the READMEs describe how each part works.

| Need                                     | Read                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| Domain terms, and names to use           | `CONTEXT.md`                                                            |
| Architecture, setup                      | `README.md`, then the `README.md` of the app or package you're changing |
| Decisions and their reasons              | `docs/adr/`                                                             |
| Unfinished work, known gaps              | `docs/open-work.md`                                                     |
| ATS markup and API evidence              | `docs/ats-platform-detection.md`                                        |
| Where resume typography values come from | `docs/resume-design-conventions.md`                                     |
| Issue tracker, domain docs               | `docs/agents/issue-tracker.md`, `docs/agents/domain.md`                 |

If a document and the code disagree, the code is right: fix the document in the same change.

## Commands

CI runs `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check` and `pnpm build`, checks that
`schema.ts` matches the migrations, and starts the Docker Compose stack. One package:
`pnpm --filter backend test`. Run Prettier from the repo root; from inside a package it misses
`.prettierignore` and rewrites captured fixtures.

The root `typescript` is 6.x for ESLint only. Packages compile with their own 7.x, so typecheck through
`pnpm typecheck`, not a root `tsc`.

Workspace packages resolve to `dist/` in Node, `tsc` and production builds, and to source in Vite dev
and Vitest. After editing `packages/*/src`, run `pnpm build:packages`; `tsx watch` does not rebuild
them, so a running backend keeps serving the old schema.

## Things that look like mistakes and aren't

- **Cover-letter fields are detected but never filled.** A scope decision.
- **`attachResumeFile` keeps a branch that shadows `.files`.** jsdom has no `DataTransfer`; Chrome never
  takes that branch.
- **A fill counts only if the page still holds the value after a delay.** A controlled field can revert
  on its next render, so reading it back at once reports failures as successes.
- **Scan and Fill never go to a whole tab, and an embedded form from an unknown site isn't used until the
  candidate allows it** (`lib/formFrames.ts`). Every frame runs the content script, so an ad could
  otherwise pose as the form and collect the candidate's details.
- **`review`, `fill-error`, `filled`, `save-error` and `saved` can all start a Fill** (`lib/run/status.ts`).
  Narrowing that to `review` breaks retries and re-fills.
- **Notes are appended and deleted in one SQL statement.** Read-modify-write loses concurrent notes.
- **Stage and Notes have their own routes, and a re-save can't change them or the source.** Otherwise
  re-saving a run would overwrite tracking history.
- **Pressing the site's Submit saves an Application as `saved`, not `applied`** (ADR-0004). The site may
  have rejected the form.
- **The dashboard's routes are listed twice**, in `apps/dashboard/vite.config.ts` and
  `docker/dashboard.nginx.conf`. A new one goes in both.
- **Another user's row is a 404, never a 403**, which would confirm that the id exists.
- **Every write needs `application/json`, or the `x-djobi-upload` header for uploads.** That is the CSRF
  guard for the dashboard's session cookie; don't relax it.
- **A malformed request body is a 400 and isn't logged.** Logged errors mean the backend is at fault.
- **Keyword Coverage is a list of gaps, not a score, and never goes back to the model.** A score invites
  keyword stuffing.
- **`pdf/notoSansFonts.ts` is generated** (`pnpm --filter backend fonts:generate`). Don't open or edit it.
- **Files in `apps/backend/src/db/migrations/` are never edited** once written; generate a new one.

## Comments and documents

- Comment why, or a constraint the code can't show: an external system's behaviour, an ordering rule, a
  deliberate omission. Don't restate the code or the type.
- Describe the code as it is now. What it used to do, what a fix changed, dates, phase numbers and test
  counts belong in git.
- In a test, state the behaviour being protected, not the story of the bug.
- Point at a symbol or file, not a line number.
- Don't add progress logs or plan documents. Put unfinished work in `docs/open-work.md` and delete the
  entry when it ships; record a decision that is costly to reverse as an ADR.
