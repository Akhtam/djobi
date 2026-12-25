# Open work

What is unbuilt, unverified or undecided. Delete an entry when it's done.

## Before this is safe as a public product

- **Nothing limits model spend.** One `OPENROUTER_API_KEY` pays for every account, sign-up is open, and
  only the auth routes are rate limited. Undecided: billing, per-user quotas, users bringing their own
  key, or a mix. Whatever is chosen has to be enforced server-side before the model call. Own keys would
  also need a per-request client in `llm/client.ts` and encryption at rest.
- **No account deletion.** The foreign keys cascade from `users`, but there is no route or UI.
- **No privacy policy.** The Chrome Web Store requires one for the data a Profile holds.
- **No email verification or password reset.** There is no email provider.
- **Migrations are manual** (`pnpm db:migrate`) outside Docker Compose.
- **Social sign-in is not usable.** Google is wired up but has no registered client; GitHub isn't
  configured. The extension would also need `chrome.identity.launchWebAuthFlow` with PKCE, the `identity`
  permission, and its `chromiumapp.org` redirect registered with the provider.
- **Cookie settings are decided in two places.** The backend sets `Secure` from `NODE_ENV`; the extension
  decides from the backend URL's scheme (`lib/sharedSessionCookie.ts`). They disagree if an https backend
  runs without `NODE_ENV=production`.
- **No Worker entrypoint or `wrangler` config** for the deploy in ADR-0001.

## Not yet checked against the real thing

- **Resume upload** on varied real layouts (columns, tables) with a live model.
- **`pnpm --filter backend eval:extraction`** has never been run and read against a live model.
- **`bulletTruthfulness.ts`** on real rewrites: how often it reverts a legitimate one.
- **Prompt behaviour** for `postingSpelling` and `<requirement_evidence>`, which only fakes exercise.
- **Prompt caching and the output token limit** for `tailorResume`, on a Profile with about 15 bullets
  per role.
- **SmartRecruiters and Workable schema lookups**, which come from documentation only.
- **A real Ashby submission.** Detection, the schema lookup and filling are checked in a live browser with
  writes blocked; nothing has been uploaded or sent.
- **Submission confirmation** (`content/submissionConfirmation.ts`) on real ATS pages: its wording is
  English only, and only fixtures exercise it.
- **The two-step flow in Chrome:** Analyze, Tailor, Quick fill, a form with several pages, and a real
  submission.
- **Gem (`jobs.gem.com`):** nothing shows that a posting fills. Its inputs have no `id`, `name`,
  `placeholder` or label, and may revert written values.

## Gaps and ideas

- **A question's help text isn't read.** Ashby shows a description under some questions ("Please list your
  city and country"), which neither the candidate's panel nor the model sees.
- **Stored provenance is mostly unread.** `bulletProvenance` has no reader, and nothing re-runs extraction
  over rows with an older `extractionVersion`.
- **Reading a posting the extension isn't looking at**, from a pasted URL or an open LinkedIn Easy Apply
  dialog. It would need new host permissions. Filling LinkedIn's dialog automatically conflicts with
  LinkedIn's terms and risks the candidate's account.
- **Application list paging.** `GET /applications` returns every row.
