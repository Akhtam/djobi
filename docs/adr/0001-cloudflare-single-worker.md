# 1. Deploy dashboard and API as a single Cloudflare Worker

Date: 2026-08-20

## Status

Accepted, partially implemented. The dashboard already depends on the single origin: it calls relative
paths, served by Vite's dev proxy locally and by nginx in Docker Compose. The Worker entrypoint and
`wrangler` config don't exist yet; `pnpm --filter backend build` emits a plain Node server.

ADR-0002 replaced the HTTP Postgres driver this decision originally assumed. A Worker can't open the
sockets `pg` needs, so the port has to choose its own driver.

## Context

The dashboard (a Vite SPA) and the backend (Hono) run as two local servers. Deploying them to Cloudflare
means choosing between one origin and two. The backend is close to Worker-ready: apart from the
Node-only `db/migrate.ts`, its source imports no `node:` builtins, and `app.ts` is a plain fetch handler,
separate from the `serve()` call in `index.ts`.

## Decision

Deploy both as one Worker on one origin:

- A static-assets binding serves `apps/dashboard/dist` with
  `not_found_handling: single-page-application`.
- Every backend route goes to the Hono app. Only `/api/auth/*` lives under `/api`, and a packaged extension
  also calls `/tailor-resume`, `/answer-questions`, `/answer-chat` and the rest on this origin, so forwarding
  only the prefixes in `docker/dashboard.nginx.conf` is not enough. `/healthz` must answer too.

`apps/backend/src/index.ts` stays as the Node server for local development and Docker.

## Consequences

With one origin, the dashboard needs no CORS or preflights in production. The allowlist in `app.ts` still
matters locally, where any page can reach `127.0.0.1`. The extension has to be rebuilt against the
deployed origin (`VITE_BACKEND_ORIGIN`).

### Constraints for the port

- **Read nothing from the environment at module scope.** Bindings aren't reliably available on a cold
  start, which is why `db`, `auth` and `openrouter` are lazy. The entrypoint must call
  `configureOpenRouterKey` with its own `env` lookup rather than rely on `nodejs_compat` bridging
  `process.env`.
- **No runtime WebAssembly, `fs` or `createRequire` in the PDF path.** `@react-pdf/renderer` failed under
  workerd on all three. `renderResume.ts` uses `@libpdf/core` with inlined fonts instead, and both it and
  `unpdf` have been run under workerd.
- **Supply what `index.ts` takes from Node.** Read uploads without `worker_threads`
  (`pdf/extractUploadText.ts` bounds their time and memory), and overwrite `X-Forwarded-For` with
  `CF-Connecting-IP`, or callers can choose the address the sign-in rate limit sees.
- **Bundle size:** about 1.9 MB gzipped, against limits of 3 MB (free) and 10 MB (paid).
- **Only `wrangler dev` proves compatibility.** Node offers APIs that workerd rejects. Run it on the
  machine that installed `node_modules`: `workerd` is a per-platform binary.
