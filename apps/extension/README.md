# `apps/extension`

MV3 · Vite + crxjs + React

## Chrome extension internals

There are four execution contexts, and each owns something specific. Content scripts own the DOM.
The service worker owns every step that costs money or can't be undone. The panel owns the
candidate's optimistic edits. `chrome.storage.session` is where they all meet.

```mermaid
---
config:
  theme: base
  themeVariables:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, Helvetica, Arial, sans-serif"
    fontSize: "14px"
    primaryColor: "#f1f5f9"
    primaryBorderColor: "#94a3b8"
    primaryTextColor: "#0f172a"
    textColor: "#334155"
    lineColor: "#94a3b8"
    edgeLabelBackground: "#f8fafc"
    clusterBkg: "#f8fafc"
    clusterBorder: "#cbd5e1"
    titleColor: "#64748b"
  flowchart:
    curve: basis
    padding: 18
    nodeSpacing: 36
    rankSpacing: 56
---
flowchart LR
  subgraph content["Content script · content/"]
    cIndex("index.ts<br/>message handler + watcher")
    detect("detect.ts<br/>file input / resume|cv|cover letter|linkedin label")
    detectFields("detectFields.ts<br/>→ DetectedField[] (category)")
    signals("pageSignals.ts · detectedFieldDom.ts<br/>realm-safe label ladder · field ↔ live DOM")
    extractJd("extractJobDescription.ts<br/>JSON-LD JobPosting → DOM score")
    fill("fillForm.ts<br/>native setter + InputEvent")
    submit("submitWatch.ts · readAnswers.ts<br/>armed only after a fill; reads the answers sent")
    confirmation("submissionConfirmation.ts<br/>did the page say it was received?")
    toast("savedToast.ts<br/>on-page confirmation")
  end

  subgraph worker["Service worker · background/"]
    sw("service-worker.ts<br/>recoveryReady<br/>tab cleanup · side-panel behavior")
    listener("messageListener.ts<br/>envelope parse · reply rules")
    router("router.ts<br/>handleTypedMessage switch<br/>withWorkerKeptAlive")
    pipeline("applicationPipeline.ts<br/>runAnalysis · runTailor · runFill<br/>runSaveApplication · runSaveForLater")
    quick("quickFill.ts<br/>Profile only, no run")
    submission("submission.ts<br/>saved → applied once confirmed")
    fillPlan("fillPlan.ts<br/>planFill · fillReport (pure)")
    claim("runClaim.ts<br/>lock + abort")
    failure("pipelineFailure.ts<br/>failure → run vocabulary")
    detected("detectedFields.ts + apiDetectors.ts<br/>recordReport · snapshotForRun · frameForFill<br/>enrichWithApiOracle")
    badge("saveBadge.ts<br/>toolbar ✓ or ?")
  end

  subgraph lib["Shared lib · lib/"]
    tabStore[("tabStore/<br/>record.ts (tab lock)<br/>pipelineRun.ts · detectedPage.ts<br/>jobContext.ts · submission.ts<br/>lifecycle.ts (tab close / navigation)")]
    run("run/<br/>status.ts FACTS table · state.ts<br/>review · answers<br/>canTailor/canFill/canSave/…")
    pageClient("pageClient.ts<br/>tabs.sendMessage · notifyPage")
    keepAlive("keepAlive.ts<br/>getPlatformInfo (20s beat)")
    disposition("fieldDisposition.ts<br/>category → fill / answer / attach / skip")
    backendClient("backendClient.ts<br/>schema.parse projections<br/>→ callBackend transport (@djobi/http-client)")
    auth("authClient · authToken<br/>sharedSessionCookie")
    messages("messages.ts<br/>zod envelope djobi/typed-message v2")
  end

  subgraph ui["UI · panel/ options/"]
    panelApp("panel/App<br/>profile bootstrap · tab switch")
    autofill("AutofillTab<br/>DescriptionEditor · FitReport · ResumeReview<br/>QuestionCards · QuickFill · SubmissionBanner")
    logTab("LogApplication")
    ask("AskTab")
    hooks("hooks<br/>useActiveRun (runView.ts) · useActiveTab<br/>useJobDescription · useAskThread · useResumePreview<br/>pipelineCommands")
    options("options/App<br/>Profile editor · Login · resume upload")
  end

  cIndex -- "REPORT_JOB_PAGE · REPORT_SUBMISSION<br/>REPORT_CONFIRMATION" --> sw
  sw --> listener --> router --> pipeline
  router --> quick & submission
  quick & submission --> pipeline
  pipeline --> claim
  pipeline --> fillPlan
  pipeline -- "checkpoint" --> tabStore
  pipeline -. "SCAN_PAGE · FILL_FORM · SHOW_SAVED_TOAST" .-> pageClient
  pageClient -.-> cIndex
  tabStore -. "onChanged" .-> hooks
  hooks -- "notify(START_ANALYSIS · CANCEL_RUN · RESOLVE_SUBMISSION<br/>UPDATE_JOB_CONTEXT · CHECK_RUN)<br/>reply: START_TAILOR · START_FILL · START_SAVE_APPLICATION<br/>UPDATE_RUN · SAVE_FOR_LATER · QUICK_FILL" --> sw
  hooks -. "SCRAPE_JOB_DESCRIPTION" .-> pageClient
  pipeline -- "backend" --> backendClient
  panelApp -- "getProfile" --> backendClient
  logTab -- "extractJob · duplicates · saveApplication" --> backendClient
  ask -- "answerChat" --> backendClient
  hooks -- "renderResumePdf" --> backendClient
  options -- "profile · extractResume · signIn/Out" --> backendClient
  backendClient --> auth

  classDef page fill:#ffedd5,stroke:#f97316,stroke-width:1.5px,color:#7c2d12
  classDef worker fill:#fce7f3,stroke:#ec4899,stroke-width:1.5px,color:#831843
  classDef ui fill:#ede9fe,stroke:#8b5cf6,stroke-width:1.5px,color:#4c1d95
  classDef http fill:#e0f2fe,stroke:#0ea5e9,stroke-width:1.5px,color:#0c4a6e
  classDef data fill:#d1fae5,stroke:#10b981,stroke-width:1.5px,color:#064e3b
  classDef external fill:#fef3c7,stroke:#f59e0b,stroke-width:1.5px,color:#78350f
  classDef entry fill:#e0e7ff,stroke:#6366f1,stroke-width:1.5px,color:#312e81
  classDef danger fill:#ffe4e6,stroke:#f43f5e,stroke-width:1.5px,color:#881337
  class cIndex,detect,detectFields,signals,extractJd,fill,submit,confirmation,toast page
  class sw,listener,router,pipeline,quick,submission,fillPlan,claim,failure,detected,badge worker
  class tabStore,run,pageClient,keepAlive,disposition,messages data
  class backendClient,auth http
  class panelApp,autofill,logTab,ask,hooks,options ui

  style content fill:#f973160f,stroke:#f97316,stroke-width:1.5px,color:#f97316
  style worker fill:#ec48990f,stroke:#ec4899,stroke-width:1.5px,color:#ec4899
  style lib fill:#10b9810f,stroke:#10b981,stroke-width:1.5px,color:#10b981
  style ui fill:#8b5cf60f,stroke:#8b5cf6,stroke-width:1.5px,color:#8b5cf6

  linkStyle default stroke:#94a3b8,stroke-width:1.5px
```

Messages go one way on each channel. Panel and content script send typed messages _to_ the worker
(`lib/messages.ts`); `background/messageListener.ts` validates the envelope and decides which
messages get a real reply — the same listener the panel tests drive. Request/response commands go _to_ content
scripts through `lib/pageClient.ts`: from the worker (`SCAN_PAGE`, `FILL_FORM`, and the
fire-and-forget `SHOW_SAVED_TOAST`), and from the panel for `SCRAPE_JOB_DESCRIPTION`. `UPDATE_RUN`
and the messages that claim a run (`START_TAILOR`, `START_FILL`, `START_SAVE_APPLICATION`) reply to the
panel, because a refusal writes nothing to storage that the panel could observe. `SAVE_FOR_LATER` and
`QUICK_FILL` reply because they are no pipeline step. Every backend call, whether from the worker, the
panel or the options page, goes through `lib/backendClient.ts` — except sign-in and sign-out, which
`lib/authClient.ts` sends with a raw `fetch` because it needs Better Auth's `set-auth-token`
response header.

### Message protocol (`djobi/typed-message` v2)

| Message                   | From → To        | Reply                            | Effect                                                                                 |
| ------------------------- | ---------------- | -------------------------------- | -------------------------------------------------------------------------------------- |
| `REPORT_JOB_PAGE`         | content → worker | ack                              | `recordReport` per (tab, frame); enrich via ATS oracle using the sending frame's URL   |
| `START_ANALYSIS`          | panel → worker   | ack                              | clear badge; `runAnalysis` (duplicate guard → `/extract-job`; `force` skips the guard) |
| `START_TAILOR`            | panel → worker   | `ClaimResult`                    | `runTailor` with `expectedRunId`                                                       |
| `CANCEL_RUN`              | panel → worker   | ack                              | abort a run that isn't reviewable yet and restore the one it replaced                  |
| `SAVE_FOR_LATER`          | panel → worker   | `{saved}`                        | `runSaveForLater`: record the job in the `saved` Stage                                 |
| `QUICK_FILL`              | panel → worker   | `QuickFillResult`                | `runQuickFill`: fill from the Profile alone                                            |
| `APPROVE_FORM_ORIGIN`     | panel → worker   | ack                              | let this tab's job be filled in a form another site embeds                             |
| `START_FILL`              | panel → worker   | `ClaimResult`                    | `runFill` with `expectedRunId`                                                         |
| `START_SAVE_APPLICATION`  | panel → worker   | `ClaimResult`                    | `runSaveApplication` with `expectedRunId` (cancellation: none)                         |
| `UPDATE_RUN`              | panel → worker   | `{applied}`                      | `applyPanelEdit` under tab lock; saved → filled if changed                             |
| `UPDATE_JOB_CONTEXT`      | panel → worker   | ack                              | keep pasted JD across same-job routes                                                  |
| `REPORT_SUBMISSION`       | content → worker | ack                              | record the run as `saved`, with the answers the form held, and wait for confirmation   |
| `REPORT_CONFIRMATION`     | content → worker | ack                              | the page says it was received: `saved` → `applied`                                     |
| `RESOLVE_SUBMISSION`      | panel → worker   | ack                              | the candidate says whether it went out                                                 |
| `CHECK_RUN`               | panel → worker   | ack                              | no-op; wakes worker so recovery sweep runs (every 15s)                                 |
| `SCAN_PAGE` / `FILL_FORM` | worker → content | `JobPageData` / `FillFormResult` | fresh scan; write values, attach resume bytes                                          |
| `SCRAPE_JOB_DESCRIPTION`  | panel → content  | `{candidate}` per frame          | best-scoring frame fills the editable JD field (fails closed)                          |
| `SHOW_SAVED_TOAST`        | worker → content | —                                | best-effort on-page toast                                                              |

### Which frame is filled

The content script runs in every frame, so an advertisement can report something that looks like an
application form. `lib/formFrames.ts` decides who may receive the candidate's details: the page itself,
its own host and subdomains, and known applicant systems over https. Any other embedded form waits for
the candidate to allow its site in the panel (`FormOriginBanner`), which lasts until the tab moves to
another job. `pageClient.fill` checks the frame's live URL again and sends to that exact document, never
to the whole tab. Within a frame, contact fields the candidate can't see are not reported
(`content/visibility.ts`).

## Application Pipeline — run state machine

Each tab has at most one **run**, stored in `chrome.storage.session`. The run goes through four
steps: **Analysis → Tailor → Fill → Save**. Every step follows the same shape: a _running_ status, then a
_succeeded_ or _failed_ one (`STEP_STATUS` in `lib/run/status.ts`).

```mermaid
---
config:
  theme: base
  themeVariables:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, Helvetica, Arial, sans-serif"
    fontSize: "14px"
    primaryColor: "#f1f5f9"
    primaryBorderColor: "#94a3b8"
    primaryTextColor: "#0f172a"
    textColor: "#334155"
    lineColor: "#94a3b8"
    edgeLabelBackground: "#f8fafc"
    clusterBkg: "#f8fafc"
    clusterBorder: "#cbd5e1"
    titleColor: "#64748b"
  flowchart:
    curve: basis
    padding: 18
    nodeSpacing: 36
    rankSpacing: 56
---
flowchart LR
  start((no run))

  analyzing([analyzing])
  analyzed(analyzed)
  tailoring([tailoring])
  review(review)
  filling([filling])
  filled(filled)
  saving([saving])
  saved(saved)

  duplicate(duplicate)
  analyzeError(analyze-error)
  tailorError(tailor-error)
  fillError(fill-error)
  saveError(save-error)

  %% Happy path
  start -- Analyze --> analyzing
  analyzing == ok ==> analyzed
  analyzed == Tailor ==> tailoring
  tailoring == ok ==> review
  review == Fill ==> filling
  filling == ok ==> filled
  filled == Save ==> saving
  saving == ok ==> saved

  %% Side exits
  analyzing -- already applied --> duplicate
  analyzing -- failed --> analyzeError
  tailoring -- failed --> tailorError
  filling -- failed --> fillError
  saving -- failed --> saveError

  %% Ways back
  duplicate -. Apply anyway .-> analyzing
  tailorError -. retry .-> tailoring
  fillError -. retry .-> filling
  saveError -. retry .-> saving
  saved -. answer edited .-> filled

  classDef idle fill:#f1f5f9,stroke:#64748b,stroke-width:1.5px,color:#0f172a
  classDef busy fill:#e0f2fe,stroke:#0ea5e9,stroke-width:2px,color:#0c4a6e
  classDef done fill:#d1fae5,stroke:#10b981,stroke-width:2px,color:#064e3b
  classDef warn fill:#fef3c7,stroke:#f59e0b,stroke-width:1.5px,color:#78350f
  classDef error fill:#ffe4e6,stroke:#f43f5e,stroke-width:1.5px,color:#881337
  classDef origin fill:#fce7f3,stroke:#ec4899,stroke-width:2px,color:#831843

  class start origin
  class analyzed,review,filled idle
  class analyzing,tailoring,filling,saving busy
  class saved done
  class duplicate warn
  class analyzeError,tailorError,fillError,saveError error

  linkStyle 0 stroke:#ec4899,stroke-width:2px
  linkStyle 1,2,3,4,5,6,7 stroke:#10b981,stroke-width:3px
  linkStyle 8 stroke:#f59e0b,stroke-width:1.5px
  linkStyle 9,10,11,12 stroke:#f43f5e,stroke-width:1.5px
  linkStyle 13,14,15,16,17 stroke:#94a3b8,stroke-width:1.5px
```

**How to read it:** thick arrows are the happy path. Blue pills mean a step is running, green is
done, amber means the run stopped on purpose, red means it failed. Dotted arrows go back.

Three things aren't drawn, to keep the diagram readable: **Analyze** can restart from _any_ status,
**Fill** can also re-run from `filled`, `save-error` or `saved`, and **Cancel** takes a run that isn't
reviewable yet back to the run it replaced, or to no run. The table has the full rules.

| Step         | Starts from                                                 | Running     | Succeeded                   | Failed          |
| ------------ | ----------------------------------------------------------- | ----------- | --------------------------- | --------------- |
| **Analysis** | any status, or no run                                       | `analyzing` | `analyzed` (or `duplicate`) | `analyze-error` |
| **Tailor**   | `analyzed` · `tailor-error`                                 | `tailoring` | `review`                    | `tailor-error`  |
| **Fill**     | `review` · `fill-error` · `filled` · `save-error` · `saved` | `filling`   | `filled`                    | `fill-error`    |
| **Save**     | `filled` · `save-error`                                     | `saving`    | `saved`                     | `save-error`    |

### Rules

- **One table decides.** The "Starts from" column is derived from `FACTS` in `lib/run/status.ts`.
  Tailor needs an extracted job, once per analysis. Fill needs a reviewable run that isn't busy. Save needs a fill that isn't busy and hasn't been
  recorded yet. The panel's buttons and the worker's claims both read `canStart`, so they can't
  disagree.
- **Analysis replaces; Tailor, Fill and Save transition.** Analysis mints a new `runId` and supersedes
  whatever the tab held, taking over its Application when both are about the same job. The rest go through `withRunClaim` with `expectedRunId`. If the run
  was replaced or is busy, they refuse with `{ claimed: false, reason: 'stale-run' | 'busy' }`.
- **`duplicate` is not an error.** The run stops before any LLM call because this job URL already
  has an Application. One still in `saved` is not a duplicate: the run continues on that record.
- **Edits** (`UPDATE_RUN`) are accepted in every status except `saving`. An edit that changes a
  `saved` run moves it back to `filled`, because the saved record no longer matches.
- **Recovery.** When a new worker starts, it moves any run left in `analyzing`,
  `tailoring`, `filling` or `saving` to that step's `*-error` status (failure kind `temporary`). It does this before routing
  any message.
- **Failure kinds.** `pipelineFailure.ts` maps every error to one of
  `cancelled · invalid-page · invalid-model-output · unauthorized · backend-unreachable · temporary · unknown`.
- **Fill outcome.** Based on what the page reports it kept, a finished fill sets `fillOutcome` to
  `complete · incomplete · nothing-filled · unverified · no-fields-detected`.

### Analysis Step (`runAnalysis`)

- Seeds a fresh run (`mode: replace`, `cancellation: supersede`).
- `findDuplicate` (`GET /applications?jobUrl&response=compact`, skipped when `force`). Already applied
  → stop. No LLM call is made.
- One URL may list several jobs. A record taken over from an earlier run, or saved for later, is kept
  only if the posting text is unchanged or the role is the same; otherwise the guard runs after all.
- `backend.extractJob(jd, signal)`. The panel's `FitReport` then compares the requirements with the
  Profile, so the candidate can stop, save the job for later, or tailor.

### Tailor Step (`runTailor`)

- `snapshotForRun` waits for the oracle to finish enriching; the stored Profile is read fresh, with
  the panel's copy as fallback.
- Splits questions: `splitPreparedQuestions` answers what the Profile already covers. Only
  _required_ or known-answer questions go to the model.
- `backend.tailorResume` and `backend.answerQuestions` run in parallel.
- Merges answers back into page order, then computes `keywordCoverage` locally.

### Fill Step (`fillStep`)

- Starts rendering the PDF _early_ if the analyzed form had a resume field.
- `frameForFill` → `SCAN_PAGE` on that frame; falls back to a broadcast scan (the fill itself is
  never retried).
- `mergeRescan`: takes elements from the fresh scan and wording from the analyzed run.
- Answers questions the Tailor Step never saw (a later page of the form) from the Profile where it can.
- Picks each value via `autofillSource(category)` (`lib/fieldDisposition.ts`): question / profile /
  resume / unsupported.
- Checks `claim.stillOurs()` immediately before the irreversible `FILL_FORM`.
- `fillPlan.ts` holds the pure decisions: `planFill` (what to write) and `fillReport`
  (`unresolvedRequiredFields`, `filledFieldCount` and `fillOutcome` from the page's response).

### Save Step (`runSaveApplication`)

- Can't be cancelled on purpose: aborting mid-request can't tell you whether the row was written.
- Fetches the Profile fresh (best-effort) → `autofillApplicationPayload`.
- No `applicationId` yet → `POST /applications` with `idempotency-key: saveKey`. Otherwise →
  `PATCH /applications/:id`, and the Stage moves only from `saved` to `applied`. A 404 there means the
  candidate deleted the Application, so a new one is created.
- Announces the save: toolbar badge plus on-page toast.

### Submission (`background/submission.ts`)

Not a step: what follows the candidate pressing the site's own Submit. Why it works this way is in
`docs/adr/0004-submission-confirmation.md`.

```mermaid
stateDiagram-v2
  [*] --> Recorded: REPORT_SUBMISSION<br/>Save Step, Stage saved
  Recorded --> Applied: REPORT_CONFIRMATION within 10 min
  Recorded --> Applied: candidate says it went out
  Recorded --> StaysSaved: candidate says it didn't
  Applied --> [*]
  StaysSaved --> [*]
```

The pending submission lives in the tab's record and survives a navigation that drops the run, because
the confirmation is often another page. Confirmation and save may finish in either order; `settle`
marks the Application `applied` once both have.

### MV3 survival kit

- `keepAlive`: calls `getPlatformInfo` every 20s while a step is pending. A pending fetch alone
  doesn't count as activity.
- Every step checkpoints to session storage, so a closed panel loses nothing.
- `recoverInterruptedPipelineRuns` must finish before the worker routes any message.
- `lifecycle.ts`: closing the tab clears its record. A URL change keeps the detected frames, run and
  Job Context if it is still the same posting, and drops all three otherwise. A
  pending submission is kept either way. Replacing a document
  (`webNavigation.onCommitted`) drops the frames that were in it.
