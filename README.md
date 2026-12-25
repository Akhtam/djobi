<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/readme/banner-light.svg">
  <img alt="djobi — every application tailored, every outcome tracked" src=".github/readme/banner-light.svg">
</picture>

# djobi

A Chrome extension that autofills job applications on ATS sites (Greenhouse, Ashby, Lever, Workday,
...) with an AI-tailored resume and drafted answers to freeform questions, backed by a local
server, a persisted history of past applications, and a web dashboard for tracking them. See
`CONTEXT.md` for domain terminology.

## Architecture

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
  subgraph browser["Chrome browser"]
    subgraph ats["ATS tab (any http/https page, all frames)<br/>greenhouse · ashby · lever · workday · white-labeled boards"]
      cs("content script<br/>detect · scrape · fill · submit")
      form("employer's form (DOM)<br/>inputs · radios · file upload")
    end
    sw("background service worker<br/>messageListener → router → applicationPipeline<br/>runClaim · keepAlive (20s beat)<br/>apiDetectors (ATS oracles)<br/>recovery sweep on wake")
    store[("chrome.storage.session<br/>tabStore/record per tab:<br/>pipeline run state · detected frames<br/>pending submission · job context · authToken")]
    panel("side panel (React)<br/>Autofill · Log · Ask tabs<br/>useActiveRun ← onChanged<br/>backendClient (bearer)")
    options("options page<br/>Profile editor + login<br/>@djobi/profile-editor<br/>resume PDF upload")
    dash("dashboard SPA · localhost:5174<br/>(Vite, proxy → backend)")
  end

  subgraph server["Local server + cloud"]
    backend("Hono backend · 127.0.0.1:5391<br/>cors allowlist → json-only CSRF guard<br/>GET /healthz (public)<br/>/api/auth/* (Better Auth)<br/>requireAuth → userId<br/>POST /extract-job /tailor-resume<br/>/answer-questions /answer-chat<br/>GET|POST /profile (+extract-resume)<br/>/applications CRUD, stage, notes<br/>POST /render-resume-pdf (@libpdf)<br/>onError → {error, code} JSON")
    llm("OpenRouter (one key)<br/>gemini-3.1-flash-lite → extractJob, extractResume<br/>claude-sonnet-5 → tailorResume, answerQuestions, answerChat<br/>data_collection: deny · 1 semantic retry")
    db[("Postgres<br/>drizzle node-postgres<br/>users · session/account<br/>profiles (jsonb) · applications")]
    atsApi("ATS form schemas (called from service worker)<br/>boards-api.greenhouse.io · jobs.ashbyhq.com<br/>api.smartrecruiters.com · *.workable.com<br/>→ required flags + real choice labels")
  end

  cs --> form
  cs -- "REPORT_JOB_PAGE<br/>REPORT_SUBMISSION<br/>REPORT_CONFIRMATION" --> sw
  sw -. "SCAN_PAGE · FILL_FORM<br/>SHOW_SAVED_TOAST" .-> cs
  sw --> store
  panel -- "START_ANALYSIS/TAILOR/FILL/SAVE<br/>CANCEL_RUN · QUICK_FILL<br/>SAVE_FOR_LATER · RESOLVE_SUBMISSION<br/>UPDATE_RUN · CHECK_RUN" --> sw
  store -. "storage.onChanged" .-> panel
  panel -. "SCRAPE_JOB_DESCRIPTION" .-> cs
  sw -- "fetch + Bearer" --> backend
  panel -- "Bearer" --> backend
  dash -- "cookie (same-origin via proxy)" --> backend
  sw -. "GET schema" .-> atsApi
  backend -- "generateObject(zod)" --> llm
  backend --> db
  options -- "Bearer" --> backend

  classDef page fill:#ffedd5,stroke:#f97316,stroke-width:1.5px,color:#7c2d12
  classDef worker fill:#fce7f3,stroke:#ec4899,stroke-width:1.5px,color:#831843
  classDef ui fill:#ede9fe,stroke:#8b5cf6,stroke-width:1.5px,color:#4c1d95
  classDef http fill:#e0f2fe,stroke:#0ea5e9,stroke-width:1.5px,color:#0c4a6e
  classDef data fill:#d1fae5,stroke:#10b981,stroke-width:1.5px,color:#064e3b
  classDef external fill:#fef3c7,stroke:#f59e0b,stroke-width:1.5px,color:#78350f
  classDef entry fill:#e0e7ff,stroke:#6366f1,stroke-width:1.5px,color:#312e81
  classDef danger fill:#ffe4e6,stroke:#f43f5e,stroke-width:1.5px,color:#881337
  class cs,form page
  class sw worker
  class panel,options,dash ui
  class backend http
  class store,db data
  class llm,atsApi external

  style browser fill:#ec48990f,stroke:#ec4899,stroke-width:1.5px,color:#ec4899
  style ats fill:#f973160f,stroke:#f97316,stroke-width:1.5px,color:#f97316,stroke-dasharray:6 4
  style server fill:#0ea5e90f,stroke:#0ea5e9,stroke-width:1.5px,color:#0ea5e9

  linkStyle default stroke:#94a3b8,stroke-width:1.5px
  linkStyle 0 stroke:#f97316,stroke-width:2px
  linkStyle 1,2,4,6 stroke:#ec4899,stroke-width:2px
  linkStyle 3,5,12 stroke:#10b981,stroke-width:2px
  linkStyle 7,8,9,13 stroke:#0ea5e9,stroke-width:2px
  linkStyle 10,11 stroke:#f59e0b,stroke-width:2px
```

The browser holds everything that touches the page or the candidate's session. The backend holds
every secret (OpenRouter key, database URL, auth secret). Paid work always runs on the backend. The
four application steps (Analyze, Tailor, Fill, Save) are started from the **service worker**, so a run
keeps going if the panel closes. The panel's other calls (Ask tab chat, Log tab job extraction,
resume PDF preview) and the options page's resume import call the backend directly, and stop if
their page closes.

### A job application, end to end

1. Content script decides a page is an application form (`detect.ts`) and reports its fields to the
   worker.
2. Worker stores them per frame and, if the URL is Greenhouse, Ashby, SmartRecruiters or Workable, fills in
   details from that ATS's API.
3. Candidate pastes or scrapes the Job Description in the panel and clicks **Analyze**.
4. Worker checks for a duplicate first, then extracts Job Info (`POST /extract-job`). The panel shows
   how the posting's requirements compare with the Profile.
5. Candidate skips the job, saves it for later, or clicks **Tailor**: the worker tailors the resume
   (`POST /tailor-resume`) and drafts answers (`POST /answer-questions`) in parallel.
6. Candidate reviews and edits, then clicks **Fill**: the worker rescans the page, renders the PDF
   and sends `FILL_FORM`. The page reports back what it actually kept.
7. Clicking **Save** records the Application as `applied`. Pressing the site's own Submit records it
   as `saved`, and it becomes `applied` once the page, or the candidate, confirms that the site took
   it. Either way one `POST /applications` creates it, with the run's save key as idempotency key.
8. The dashboard then lists the application and tracks its Stage and Notes.

### Design rules that recur everywhere

- **Ports + fakes**: `BackendClient`, `DashboardClient`, `ApplicationStore`, `ProfileStore`,
  `PipelineDeps`. Each has a real adapter and a fake. Tests never hit the network.
- **Zod on both ends**: every wire shape lives in `@djobi/shared`. Clients _parse_ request bodies,
  which strips Profile fields the model shouldn't see.
- **Lazy Proxies** for `db`, `auth` and `openrouter`: nothing reads env at import time, so the code
  stays ready to run on Cloudflare Workers (ADR-0001).
- **Abort signals** go from the browser through Hono into `generateObject`, so an abandoned analysis
  stops being billed.
- **Fails open**: the Duplicate Guard and ATS oracles fall back to the plain result instead of
  blocking.

## Prerequisites

- Node.js 26 (`.nvmrc`; the root `engines` field requires >= 22) and `pnpm` 11 (see `devEngines` in
  `package.json`)
- Google Chrome
- An [OpenRouter](https://openrouter.ai) API key
- A Postgres database — local or in the cloud (see [Choosing a database](#choosing-a-database))

## 1. Get the server side running

Pick one option. Both end with the backend and dashboard running and the database migrated.
Everything from step 2 onward is the same either way.

### Option A: Manual setup

```bash
pnpm install
```

#### Choosing a database

The backend connects over the standard Postgres wire protocol (`pg`), not a cloud-specific driver
(see `docs/adr/0002-postgres-driver-for-local-dev.md`), so any of these work. Pick one:

- **A serverless cloud database** (e.g. [Neon](https://neon.tech), [Supabase](https://supabase.com),
  or another Postgres-compatible host): create a project there and copy its connection string
- **A Postgres you already have installed locally:** `createdb djobi`
- **Docker, for just the database:** `pnpm db:up` (a container, persisted in a named volume;
  `pnpm db:down` stops it, keeping the volume, and `pnpm db:logs` follows its output)

> [!TIP]
> **Want your job applications stored somewhere more durable? Use a cloud database.** A local
> Postgres or Docker volume lives only on this machine, so a wiped disk, a `docker compose down -v`
> or a new laptop takes your application history with it. A hosted Postgres like Neon or Supabase
> (both have free tiers) keeps your data safe off this machine, backed up by the provider, and
> reachable from any machine you run djobi on. Nothing else in the setup changes: just point
> `DATABASE_URL` at it.

```bash
cp apps/backend/.env.example apps/backend/.env
```

Edit `apps/backend/.env`. `.env.example` documents all three `DATABASE_URL` shapes above. The local
Docker one is filled in by default, so replace it if you picked a cloud or local install:

```
DATABASE_URL=postgres://djobi:djobi@127.0.0.1:5432/djobi
OPENROUTER_API_KEY=sk-or-v1-...
PORT=5391
BETTER_AUTH_SECRET=
```

`DATABASE_URL`, `OPENROUTER_API_KEY` and `BETTER_AUTH_SECRET` are required — the backend throws on
its first auth request if `BETTER_AUTH_SECRET` is unset (generate one with `openssl rand -base64 32`). `PORT`
defaults to 5391. The rest of `apps/backend/.env.example` (`BETTER_AUTH_URL`, `PUBLIC_ORIGINS`,
`NODE_ENV`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`) is optional and only needed for a real
deploy or Google sign-in. Email/password sign-in works with none
of them set.

Most of the local wiring is otherwise deliberately hardcoded rather than configurable:

- The bind address defaults to `127.0.0.1`, never `0.0.0.0`, on a bare `pnpm dev:backend` run
  (`apps/backend/src/index.ts`) — an override (`HOST` env var) exists only for the Docker Compose
  backend service in Option B, where "every interface" means every other container on that one
  Docker network rather than the LAN.
- The CORS allowlist always includes `http://localhost:5174, http://127.0.0.1:5174`
  (`apps/backend/src/app.ts`), plus whatever real origins `PUBLIC_ORIGINS` lists. Never a wildcard:
  this server holds an API key and any page in your browser can reach `127.0.0.1`.
- Locally, the dashboard never calls `http://127.0.0.1:5391` directly — every request is a relative
  path that `apps/dashboard/vite.config.ts`'s dev-server proxy forwards to it, so the browser sees
  the dashboard and backend as the same origin (needed for the session cookie). The extension has
  no origin of its own to proxy through, so it calls `http://127.0.0.1:5391` directly
  (`apps/extension/src/extensionConfig.ts`, which also feeds the manifest's host permissions).

Both apps read a `VITE_BACKEND_ORIGIN` env var (see `apps/extension/.env.example` and
`apps/dashboard/.env.example`) — set it to the real deployed backend's origin when building for a
real deploy. Leave it unset locally.

Run migrations against your database:

```bash
pnpm db:generate   # only needed after changing apps/backend/src/db/schema.ts
pnpm db:migrate
```

Then run the backend:

```bash
pnpm dev:backend
```

Starts the Hono server on `http://127.0.0.1:5391` (via `tsx watch`, restarts on file changes).
Leave this running — the extension talks to it directly. In another terminal, run the dashboard:

```bash
pnpm dev:dashboard
```

Starts the dashboard dev server on `http://localhost:5174`, with Vite HMR.

### Option B: Docker (preview)

```bash
cp apps/backend/.env.example apps/backend/.env
```

Edit `apps/backend/.env` and fill in `OPENROUTER_API_KEY` and `BETTER_AUTH_SECRET` (generate the
secret with `openssl rand -base64 32`). Leave `DATABASE_URL` as-is — it already points at the
Postgres container this brings up.

This option always uses that bundled Postgres container (`docker-compose.yml` overrides
`DATABASE_URL`), so your applications live in a Docker volume on this machine. If you want them in a
cloud database instead, use Option A.

```bash
docker compose up -d
```

Migrations run automatically — a one-shot `migrate` service applies them before `backend` starts.

`docker compose up -d` builds and starts `db` + `backend` + the built `dashboard` together, one
origin — nginx (the `dashboard` container) reverse-proxying the backend exactly the way
`apps/dashboard/vite.config.ts`'s dev proxy does (`docker/dashboard.nginx.conf`), the same topology
`docs/adr/0001-cloudflare-single-worker.md` already commits this project to for a real deploy.
Dashboard: `http://localhost:5174`. Backend: `http://127.0.0.1:5391` (the extension always calls
this directly, container or not).

This is a **preview** path, not a development one — neither container has hot reload (the backend
restarts only if the whole container restarts; the dashboard is a static `vite build`, not
`vite dev`). Use Option A instead if you're changing backend or dashboard code.

`pnpm db:generate` regenerates migrations after changing `apps/backend/src/db/schema.ts`, the same
as Option A above. `docker compose down` stops everything, keeping the Postgres volume; add `-v` to
also drop it.

## 2. Build and load the extension

The extension needs a real `dist/` build to load into Chrome (a plain `vite dev` server isn't
enough for an MV3 unpacked extension):

```bash
pnpm build:extension
```

Then in Chrome:

1. Go to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select `apps/extension/dist`
4. Re-run `pnpm build:extension` after making changes, or use
   `pnpm --filter extension dev` for `@crxjs/vite-plugin`'s watch/HMR mode, then click the reload
   icon on the extension card in `chrome://extensions`

## 3. Create an account

The dashboard is already running from step 1, either way you set it up. Open
`http://localhost:5174`, go to **Create an account**, and sign up with an email and password
(8+ characters). This is the only sign-up surface — the extension has none; it's a companion to an
account created here. The backend also supports Google sign-in once `GOOGLE_CLIENT_ID`/
`GOOGLE_CLIENT_SECRET` are set, but neither UI offers it yet, so email/password is the path.

## 4. Sign in to the extension

Right-click the djobi icon → **Options**, and sign in with the same email/password. The extension
and dashboard share one Better Auth session — signing in on either surface, or opening the other
while already signed in on one, authenticates both (`apps/extension/src/lib/sharedSessionCookie.ts`).

## 5. Set up your profile

Still on the options page:

1. Fill in your contact info, links, work experience, education, skills, and stories
2. Also fill in the **prepared answers** — work authorization, sponsorship and the rest. These are
   answered from your profile verbatim and never sent to a model to guess at
3. Save — this is stored server-side and used to seed every tailored resume/answer

Already have a resume? The options page's **Upload resume** action parses an uploaded PDF and
pre-fills the form for you to review and edit before saving — it never auto-saves or overwrites a
field you've already filled in with nothing.

## 6. Use it

Navigate to the application form for a job you want to apply to, and click the djobi icon to open
the side panel:

1. **Paste the job description or click Scrape job description.** Scraping reads every addressable
   frame, prefers `JobPosting` JSON-LD, and falls back to focused, scored DOM sections while excluding
   forms and navigation. It fills the same editable field and never starts analysis automatically
2. **Review the description.** It is retained in session storage across same-job routes, including
   Ashby's Overview → Application transition. The original posting URL remains the URL used for
   duplicate checks and saving
3. **Analyze** reads the posting into structured job info and shows which requirements your profile
   evidences. If you've already applied to this posting, the panel says so and spends no LLM calls
   until you choose **Analyze and apply anyway**
4. **Decide.** **Save for later** keeps the job in your history without applying. Going on tailors a
   resume and drafts answers to the form's required questions; either step can be cancelled
5. **Review and edit** every drafted answer. Nothing is filled until you say so. On a form with
   several pages, questions that appear later are answered from your profile where it can, and shown
   for you to answer otherwise
6. **Fill form** writes the reviewed values into the page and attaches the generated resume PDF. It
   reports verified counts and unresolved required fields when the content script responds. If no
   frame responds, attempted counts are retained but the result is marked **Fill unverified**
7. **Save application** records the current job info, tailored resume and answers as applied to.
   Re-saving after another edit or fill updates the same record rather than creating a second one

**Quick fill** needs no job description: it writes your contact details and prepared answers into the
form, without a model call, a resume or a saved application.

djobi never submits the employer's form; the candidate does that on the ATS. But if you fill a form
with djobi and then press the ATS's own submit button, djobi records the application, with the
answers as the form held them. Pressing Submit doesn't prove the site accepted it, so the record is
`saved` until the page says it was received or you confirm it in the panel; then it is `applied`. A
toast and a toolbar badge (`?`, then ✓) tell which. See `docs/adr/0004-submission-confirmation.md`.
Analysis, tailoring, filling and saving all run in the background service worker, so closing the panel mid-run doesn't
lose them. Chrome may still stop that worker mid-step; the next one to start turns any operation its
predecessor abandoned into a visible error you can retry from, rather than a step that appears to run
forever.

Use the **Log** tab for an application made without djobi. Its URL field follows the active tab until
you edit it; it extracts Job Info from a pasted posting and saves a manual Application, as applied to
or for later, without detecting or writing the page.

Use the **Ask** tab to draft or revise a single application answer — a question the detector missed,
one from a form djobi can't see, or a drafted answer you want reworked. It never writes to the page:
opened from a question card it offers **Use this answer**, which writes back to the run's answer;
opened cold it offers a copy button.

The panel and options page share a light/dark theme, toggled from the icon in either header and
persisted in `chrome.storage.local`.

## 7. Browse past applications

Back at `http://localhost:5174` (started in step 1), signed in, the dashboard is more than a
read-only list:

- **Applications** (`#/`) lists every saved application (filter by stage, search by title or
  company) and opens each one (`#/applications/:id`) to edit its stage, add notes, and review the
  saved job info, tailored resume, drafted answers and stage history. It can show the PDF you sent
  again, and suggests **No reply** for an application that has waited 30 days. Notes can't be edited, but a single note can
  be deleted (behind a confirmation), and so can the whole application.
- **Profile** (`#/profile`) is the same profile editor as the extension's options page, built from
  the same `@djobi/profile-editor` package, so you can set up or edit your profile from either
  surface.
- **Analytics** (`#/analytics`) is a retrospective on the postings you've already saved as
  applications: which keywords they ask for, and which of them your profile doesn't evidence. It's
  a gap analysis over your own saved postings, not a survey of the job market.
- **New application** is the dashboard's counterpart to the extension's Log tab, for recording an
  application made without djobi.

The backend's CORS allowlist covers the dashboard's local origins plus whatever `PUBLIC_ORIGINS`
lists — see `apps/backend/README.md`.

## Tests

```bash
pnpm test                                # every package
pnpm --filter backend test               # backend only
pnpm --filter extension test             # extension only
pnpm --filter dashboard test             # dashboard only
pnpm --filter @djobi/shared test         # shared schemas only
pnpm --filter @djobi/http-client test    # shared HTTP transport only
pnpm --filter @djobi/profile-editor test # shared profile editor only
pnpm --filter @djobi/manual-log test     # shared manual-log flow only
```

## Other scripts

```bash
pnpm typecheck      # tsc across every package
pnpm build          # the four workspace packages, then every app's own build
pnpm format         # prettier --write .
pnpm format:check   # prettier --check .
pnpm lint           # eslint .
```

CI (`.github/workflows/ci.yml`) runs `format:check`, `lint`, `typecheck`, `build` and `test` on every pull
request and every push to `main`. It also checks that `schema.ts` has no change without a migration,
applies the migrations to a real Postgres, and starts the Docker Compose stack to check the routes
nginx proxies.

Unfinished work and known gaps are in `docs/open-work.md`.
