---
Status: accepted
---

# Three roles from one image, with Postgres as the only bus

Charted in Wayfinder [#1459](https://github.com/Daanish2003/bot-sdk/issues/1459) and decided in [#1467](https://github.com/Daanish2003/bot-sdk/issues/1467), after studying how a production reference app runs. This repo is becoming a product that matches it in experience, features and architecture, not an SDK others install. ADR 0029's publishable-package shape is revisited in [#1466](https://github.com/Daanish2003/bot-sdk/issues/1466); this ADR fixes how the product runs.

The product is **one image run as three roles**, plus a supervisor for local computers:

- **web**: the TanStack Start server. It serves pages and is the only public origin. It proxies to the API, and to a Bot's Computer screen, so browser, mobile and desktop clients share one trust domain.
- **api**: a standalone server on Hono, private behind web. It serves the oRPC router (one contract package for every client, bearer-token sign-in for native clients) and executes Runs.
- **worker**: no port. It re-claims Runs whose lease expired and runs the scheduler (Routines, retries, expiry, outbound messaging, cleanup).
- **supervisor**: a small token-protected service that holds the container socket, so the app never does. It exists only for local Docker Computers.

**Postgres is the only link between processes.** Redis stops being required and is removed, and Inngest is dropped as a future executor. This amends ADR 0006 (pub/sub and run log) and ADR 0011 (durable runner):

1. A Run is a durable row with a lease owner, an increasing fence, an expiry and a checkpoint. The row is the truth, and every executor write is fenced on owner and fence.
2. A Run starts in the process that received the Message. The worker's recovery scan re-claims Runs whose lease expired. The wake-up nudge is best-effort.
3. A per-Conversation append-only event log with a cursor is the streaming source of truth, resumed by clients over server-sent events. `pg_notify` is a latency hint only, with a catch-up poll.
4. A Run saves a checkpoint before any wait on a human or a tool, and side effects are ledgered so replay is idempotent.
5. Shutdown drains: finish the Turn, save the checkpoint, hand the Run back.
6. Time-driven work uses a Postgres job table with `SKIP LOCKED`, separate from the interactive start path.
7. Migrations run as their own step. The runtime database role is decided in the schema ticket.

A plain concurrency limit stands in for admission control at first.

**Computers** sit behind a provider seam. The portable workspace and browser profile are checkpointed to our own storage, so a provider's disk is only a cache and a Computer can sleep, wake or be restored. The first providers are Docker through the supervisor, E2B, and none. Team and Private Computers both follow from this and are specified later.

**Stack and tooling stay:** TanStack Start for web, oRPC, Drizzle, Better-Auth, TanStack AI, pnpm, Turborepo, oxlint, Vitest and Playwright. Mobile and desktop stacks are decided in #1468 and #1469.

**Deployment** at launch is a single-machine compose stack and a one-container shape that runs the three roles together. Fully split, Kubernetes and replica-scaled shapes come later; the code paths stay separable so splitting is configuration.

## Considered Options

- **Two roles, with the API inside the TanStack Start server:** no new HTTP server, but a web deploy or restart would interrupt Runs, and the API could not scale or drain on its own.
- **Keep Redis and Inngest:** both are already partly in the repo, but they add two moving parts the Run row, event log and job table make unnecessary.
- **Move web to a static SPA:** matches the reference more literally, but gives up SSR and means a rewrite for no behavioural gain.

## Consequences

- Adds a dependency (Hono) and a new app and server; the oRPC router and Run executor live in their own packages so web and API both mount them.
- Removes `@botsdk/pubsub-redis` and the `REDIS_URL` paths once the Postgres event log lands.
- The supervisor arrives in the first version, not only with desktop.
- Schema, auth and billing are still open and stay with their own gated tickets.
