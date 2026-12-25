# `apps/dashboard`

A public web app for signing up, editing your Profile, and browsing and tracking past Applications.
Separate from the extension: it needs no `chrome.*` API, so it stays out of the MV3 bundle and gets
plain Vite HMR. Authenticated by Better Auth (email/password) against the same backend the
extension uses.

```sh
pnpm dev:backend     # required — the dashboard has no data of its own
pnpm dev:dashboard
```

Port 5174, because 5173 is the extension dev server's `strictPort` and both usually run at once.
`vite.config.ts` proxies `/api`, `/applications`, `/profile`, `/extract-job` and `/render-resume-pdf` onto this dev server's own origin,
so the browser sees every backend call as same-origin — without it the session cookie is a
third-party cookie Chrome silently drops, which reads as "sign-in succeeded, then every request
401s."

## Dashboard internals

A hash-routed SPA. A URL with no `#/` hash is the public landing page, and `#/…` is the
authenticated app. Every view reads from one shared applications array held by
`useApplicationStore`. There is deliberately no `getApplication(id)`.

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
  main("main.tsx<br/>httpDashboardClient · chunk-reload guard") --> app("App<br/>hash starts with '#/'?")
  app -- "no" --> landing("LandingPage<br/>public, no client")
  app -- "yes" --> shell("DashboardApp<br/>header · nav · AccountMenu<br/>401 → #/login?from")
  shell --> hashRoute("useHashRoute<br/>filters + shown in URL")
  shell --> store("useApplicationStore<br/>applications[] (one copy)<br/>mutate: apply / write / reconcile / rollback")
  store --> client("dashboardClient<br/>createHttpTransport · baseUrl '' · credentials include<br/>createFixtureDashboardClient (tests)")
  client -- "fetch via proxy" --> backend(["backend<br/>/applications · /profile · /extract-job<br/>/render-resume-pdf · /api/auth"])

  subgraph views["Lazy views (route → chunk)"]
    list("ApplicationsList<br/>#/ · search · stage · sort<br/>load more (20)<br/>NewApplication (@djobi/manual-log)")
    detail("ApplicationDetail<br/>#/applications/:id<br/>StageSelect · stage history · NoReplySuggestion<br/>NotesLog · AddNoteForm · SentResume<br/>PostingText · RequirementList · delete")
    analytics("Analytics<br/>#/analytics?range&stage<br/>keyword gaps · RequirementsPanel<br/>useRemoteProfile")
    profile("Profile<br/>#/profile<br/>@djobi/profile-editor · resume upload")
    auth("Login · SignUp<br/>#/login?from · #/signup<br/>/api/auth/sign-*")
  end

  shell -- "renders by route.name" --> views
  store --> list & detail & analytics
  client -- "posting text, when its tab opens<br/>sent PDF, on request" --> detail
  client -- "Profile" --> analytics & profile
  client -- "extract job · duplicate check" --> list
  client -- "sign in · sign up" --> auth

  classDef page fill:#ffedd5,stroke:#f97316,stroke-width:1.5px,color:#7c2d12
  classDef worker fill:#fce7f3,stroke:#ec4899,stroke-width:1.5px,color:#831843
  classDef ui fill:#ede9fe,stroke:#8b5cf6,stroke-width:1.5px,color:#4c1d95
  classDef http fill:#e0f2fe,stroke:#0ea5e9,stroke-width:1.5px,color:#0c4a6e
  classDef data fill:#d1fae5,stroke:#10b981,stroke-width:1.5px,color:#064e3b
  classDef external fill:#fef3c7,stroke:#f59e0b,stroke-width:1.5px,color:#78350f
  classDef entry fill:#e0e7ff,stroke:#6366f1,stroke-width:1.5px,color:#312e81
  classDef danger fill:#ffe4e6,stroke:#f43f5e,stroke-width:1.5px,color:#881337
  class main,app entry
  class landing external
  class shell,hashRoute worker
  class store data
  class client,backend http
  class list,detail,analytics,profile ui
  class auth page

  style views fill:#8b5cf60f,stroke:#8b5cf6,stroke-width:1.5px,color:#8b5cf6

  linkStyle default stroke:#94a3b8,stroke-width:1.5px
```

Stage changes are **slotted** mutations: they queue per `id:stage`, and only the newest reply is
applied. Note add and delete are **unslotted**: each tracks its own note by id. A failed write rolls
back only the fields it changed and shows `writeError`. A 401 from a load or write sets
`unauthorized`, and the shell sends the user to `#/login?from=…`.

## The one seam

`src/lib/dashboardClient.ts` holds the `DashboardClient` interface and both implementations, the
same way `backendClient.ts` does in the extension. Everything above it — views, components, tests —
is written against the interface, never against `fetch`.

`httpDashboardClient` is what the app runs on, against these backend routes:

| Call                        | Route                                                     |
| --------------------------- | --------------------------------------------------------- |
| `listApplications`          | `GET /applications`                                       |
| `getPostingText`            | `GET /applications/:id`                                   |
| `getSentResume`             | `GET /applications/:id`, then `POST /render-resume-pdf`   |
| `extractJob`                | `POST /extract-job`                                       |
| `createApplication`         | `POST /applications`                                      |
| `findApplicationDuplicates` | `GET /applications?jobUrl=...&response=compact`           |
| `updateStage`               | `PATCH /applications/:id/stage?response=compact`          |
| `addNote`                   | `POST /applications/:id/notes?response=compact`           |
| `deleteNote`                | `DELETE /applications/:id/notes/:noteId?response=compact` |
| `deleteApplication`         | `DELETE /applications/:id`                                |
| `getProfile`/`saveProfile`  | `GET`/`POST /profile`                                     |
| `extractResume`             | `POST /profile/extract-resume`                            |
| `signIn`/`signUp`/`signOut` | Better Auth's `/api/auth/*`                               |

The write calls explicitly request compact acknowledgements because the store already has the full
Application and reconciles only the changed Stage or appended Note. Omitting the query parameter is
reserved for older clients that expect the full updated Application. `credentials: 'include'` is a
transport-level default on `httpDashboardClient`'s shared transport, so every call — not just the
auth ones — carries the session cookie.

`createFixtureDashboardClient` serves `src/lib/fixtures.ts` from memory and applies writes to its
own copy. It is **test-only** — `main.tsx` does not import it, and there is no runtime flag to
select it. A flag that swaps the backend for fake data is a flag that can be left on, and an app
that looks like it is saving while writing to memory is worse than one that visibly can't reach its
backend.

## Structure

| Path                                                   | What                                                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lib/dashboardClient.ts`                               | The interface, the HTTP adapter, the fixture adapter                                                                                             |
| `lib/useApplicationStore.ts`                           | One shared array of applications + optimistic writes                                                                                             |
| `lib/useHashRoute.ts`                                  | `list` (`#/`), `detail` (`#/applications/:id`), `analytics` (`#/analytics`), `login` (`#/login`), `signup` (`#/signup`), `profile` (`#/profile`) |
| `lib/stages.ts`                                        | Stage/category labels and order, taken from the schemas' `.options`                                                                              |
| `lib/analytics.ts`                                     | The Analytics view's aggregation over the loaded applications                                                                                    |
| `lib/dashboardSession.ts`                              | `useRemoteProfile`: the shared fetch-the-Profile-on-mount protocol, 401s routed to sign-in                                                       |
| `lib/format.ts`                                        | Display formatting for stored values (dates and the like)                                                                                        |
| `lib/requirementGroups.ts`                             | Groups posting requirements by importance band for `RequirementList` and `RequirementsPanel`                                                     |
| `lib/useRevealOnScroll.ts`                             | Batched, scroll-triggered reveal inside the Analytics requirements panel                                                                         |
| `lib/theme.tsx`                                        | Light/dark theme (default dark), guarded `localStorage` reads                                                                                    |
| `views/LandingPage.tsx`                                | The signed-out marketing page                                                                                                                    |
| `views/Login.tsx` / `SignUp.tsx`                       | Email/password sign-in and account creation                                                                                                      |
| `views/ApplicationsList.tsx` / `ApplicationDetail.tsx` | Browse and edit one saved Application                                                                                                            |
| `views/NewApplication.tsx`                             | Dashboard counterpart to the extension's Log tab — extract a pasted posting and save a manual Application                                        |
| `views/Analytics.tsx`                                  | Stage/keyword-coverage/requirements reporting over saved Applications                                                                            |
| `views/Profile.tsx`                                    | The Profile editor, built from `@djobi/profile-editor` like the extension's options page, plus resume upload                                     |
| `components/`                                          | Stage controls, filter pills, notes log/composer, account menu, auth layout, requirement list/panel, posting link, `FakeSelect`                  |

Every view reads from one array held above the router. A single-record fetch would give the list and
the detail page separate copies that can disagree after a write — see the comment in
`useApplicationStore.ts`.

## Tests

`pnpm --filter dashboard test`. `src/tests/*.test.tsx` (`navigation`, `applications-list`,
`application-detail`, `application-mutations`, `manual-application`, `analytics`, `auth`, `profile`)
drive the whole app through the fixture client with nothing mocked, split by page/functionality
rather than one monolithic `App.test.tsx`; `test-utils.tsx` is the shared render helper. The client
seam is the only substitution.
