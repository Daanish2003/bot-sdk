# ai-chat

This project was created with [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack), a modern TypeScript stack that combines React, TanStack Start, Self, ORPC, and more.

## Features

- **TypeScript** - For type safety and improved developer experience
- **TanStack Start** - SSR framework with TanStack Router
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Shared UI package** - shadcn/ui primitives live in `packages/ui`
- **oRPC** - End-to-end type-safe APIs with OpenAPI integration
- **Drizzle** - TypeScript-first ORM
- **PostgreSQL** - Database engine
- **Authentication** - Better-Auth
- **Husky** - Git hooks for code quality
- **Oxlint** - Oxlint + Oxfmt (linting & formatting)
- **Turborepo** - Optimized monorepo build system

## Getting Started

For coding agents, shared guidance lives in [AGENTS.md](AGENTS.md). Claude Code
uses `CLAUDE.md` and `.claude/`; Codex uses `.codex/` and `.agents/skills/`.
See [Codex setup](docs/agents/codex.md) for hooks, MCP servers and workflow commands.

First, install the dependencies:

```bash
pnpm install
```

## Database Setup

This project uses PostgreSQL with Drizzle ORM.

1. Make sure you have a PostgreSQL database set up.
2. Update your `apps/web/.env` file with your PostgreSQL connection details.

3. Apply the schema to your database:

```bash
pnpm run db:push
```

Then, run the development server:

```bash
pnpm run dev
```

Open [http://127.0.0.1:3011](http://127.0.0.1:3011) in your browser to see the fullstack application.

### Running alongside bCatalyst and E2B

Use `127.0.0.1` for Bot SDK and `localhost` for bCatalyst. Browser cookies are shared across
ports on the same hostname, so separate port numbers alone do not separate their sign-ins.

| Service              | Bot SDK host port |
| -------------------- | ----------------- |
| Web app              | 3011              |
| Postgres             | 5433              |
| Redis                | 6380              |
| RustFS               | 9002              |
| Mailpit SMTP / inbox | 1026 / 8026       |
| E2E app / fake model | 3111 / 11535      |

In `apps/web/.env`, update these values (keep your existing database credentials):

```dotenv
BETTER_AUTH_URL=http://127.0.0.1:3011
DATABASE_URL=postgresql://postgres:password@localhost:5433/ai-chat
REDIS_URL=redis://localhost:6380
S3_ENDPOINT=http://localhost:9002
MAILPIT_API_URL=http://localhost:8026
```

Only set the Redis, S3 and Mailpit URLs if you use those optional services. Root `.env`
port overrides must match this table; remove any old Mailpit overrides or change them to
`MAILPIT_SMTP_PORT=1026` and `MAILPIT_PORT=8026`. Update any `MAILPIT_WEBHOOK_URL` override
to target port 3011. Register your enabled OAuth clients' callback URLs with the new web
origin, including the ChatGPT redirect `http://127.0.0.1:3011/auth/callback`.

From this repo, apply the service settings with `docker compose up -d postgres redis rustfs mailpit`
and start the app with `pnpm dev`. The `ai-chat` Compose project and its existing volume names
stay unchanged, preserving local data and keeping it separate from bCatalyst's `bcatalyst` project.
Run Compose commands from the appropriate repo; avoid global Docker cleanup commands.

Vitest and Playwright each default to two workers. Containers have CPU and memory ceilings:
Postgres and RustFS each 2 CPUs / 1 GiB, Redis 1 CPU / 512 MiB, Mailpit 1 CPU / 256 MiB,
and the optional containerized web app 2 CPUs / 2 GiB. These limits cover running containers,
not host processes or Docker image builds. For heavier tests, use `--maxWorkers=1` with
`pnpm test:vitest` or `--workers=1` with `pnpm test:e2e`. E2B remains a separately managed service.

To connect a ChatGPT plan (optional), set `CHATGPT_CLIENT_ID` and `CHATGPT_HOST_ID` in `apps/web/.env` and keep `BETTER_AUTH_URL=http://127.0.0.1:3011`. ChatGPT's redirect lands on `http://127.0.0.1:3011/auth/callback` and returns to the same address, where the session cookie lives.

To offer the GitHub Connection (a Bot using GitHub's tools through GitHub's remote MCP server, ADR 0037), set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (the same OAuth App as "Continue with GitHub") and set that OAuth App's callback URL to the app's `/api/auth/` base, for example `http://127.0.0.1:3011/api/auth/`. GitHub accepts any path under the callback URL, so one App serves both the sign-in (`/api/auth/callback/github`) and the Connection (`/api/auth/callback/github-connection`). Connect GitHub on Settings, Keys; it asks for the `repo`, `notifications` and `read:org` scopes, which a later GitHub sign-in keeps too.

To offer the Google Calendar Connection (a Bot listing calendars and events, creating and updating events and answering invites, through tools apps/web wrote over the Calendar API), set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (the same OAuth client as "Continue with Google"). Then, once, in that client's Google Cloud project:

1. **Enable the Google Calendar API** (APIs & Services, Library).
2. **Add the link's redirect URI** to the OAuth client's authorized redirect URIs: `<BETTER_AUTH_URL>/api/auth/callback/google-calendar`, for example `http://127.0.0.1:3011/api/auth/callback/google-calendar`.
3. **Add the scopes to the consent screen** (Data access): `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.calendarlist.readonly`.
4. **Publish the app** (Audience): set the publishing status to _In production_, and leave it unverified under the personal-use exemption, accepting the "Google hasn't verified this app" warning when you connect. In _Testing_, Google expires the refresh token after 7 days. If the console refuses to publish, stay in Testing (with your account as a test user) and reconnect every 7 days.

Connect Google Calendar on Settings, Keys, with any Google account, which may differ from the one you sign in with. The link asks Google for a refresh token (`access_type=offline`, `prompt=consent`), so it keeps working past the hour its access token lasts.

To offer the Gmail Connection (a Bot searching and reading threads, creating and sending drafts and archiving threads, through tools apps/web wrote over the Gmail API), set the same `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and in the same Google Cloud project, once:

1. **Enable the Gmail API** (APIs & Services, Library).
2. **Add the link's redirect URI** to the OAuth client's authorized redirect URIs: `<BETTER_AUTH_URL>/api/auth/callback/gmail`, for example `http://127.0.0.1:3011/api/auth/callback/gmail`.
3. **Add the scope to the consent screen** (Data access): `https://www.googleapis.com/auth/gmail.modify`. It is a restricted scope: as with Calendar, leave the app unverified under the personal-use exemption, and publish the app as step 4 of the Calendar setup says.

Connect Gmail on Settings, Keys, separately from Google Calendar: each has its own account row, so either can be disconnected alone. It asks Google for a refresh token like the Calendar link does.

To offer the Notion Connection (a Bot searching and reading pages, querying databases, creating pages, adding text and comments, through tools apps/web wrote over Notion's REST API), set `NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET`. Unlike GitHub, Google Calendar and Gmail, it has its own client, once:

1. **Create a public integration** at <https://www.notion.so/profile/integrations> (type: Public; Notion asks for a company name, a website and privacy and terms links).
2. **Add the redirect URI** `<BETTER_AUTH_URL>/api/auth/callback/notion`, for example `http://127.0.0.1:3011/api/auth/callback/notion`.
3. **Set its capabilities**: read content, update content and insert comments. Notion has no scopes: these capabilities are what the integration may do, and the user chooses which pages to share when they connect.
4. Copy the integration's OAuth client ID and secret into `NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET`.

Connect Notion on Settings, Keys. Notion gives the integration only the pages the user picked in its consent screen; to share more, Connect again.

## Testing

Vitest runs every package's tests from the root config (`vitest.config.ts`):

```bash
pnpm db:start          # the compose Postgres
pnpm test              # whole suite, through Turbo
pnpm test:vitest packages/botsdk/memory   # one package, file or folder, without Turbo
pnpm test:watch        # watch mode
```

The compose Postgres image is `pgvector/pgvector:0.8.7-pg18-trixie` (Postgres 18 with pgvector). The SDK no longer needs pgvector (spec #737), so a plain `postgres:18` works too.

- `*.test.ts` files are unit tests. `*.integration.test.ts` files run one at a time against a real Postgres database: it is created if missing, migrated once per run, and every table is truncated before each test.
- The test database defaults to `postgresql://postgres:password@localhost:5433/ai-chat_test`. Point `TEST_DATABASE_URL` at another one, for example to give parallel runs their own database: `TEST_DATABASE_URL=postgresql://postgres:password@localhost:5433/ai-chat_test_2 pnpm test`.
- Tests never call a Provider, Tavily or the network. Each package keeps its tests in its own `test/` folder. Build a real instance with `createTestSdk`, over the fakes in `@botsdk/testing` (scripted model adapter, fake Computer, fake channel, search client); `@ai-chat/test-support` wraps it with the test database and holds the repo's other test helpers. Live-model evals live in the private `packages/evals` and never run in CI.

CI (`.github/workflows/ci.yml`) runs lint, typecheck and tests on every pull request.

## UI Customization

React web apps in this stack share shadcn/ui primitives through `packages/ui`.

- Change design tokens and global styles in `packages/ui/src/styles/globals.css`
- Update shared primitives in `packages/ui/src/components/*`
- Adjust shadcn aliases or style config in `packages/ui/components.json` and `apps/web/components.json`

### Add more shared components

Run this from the project root to add more primitives to the shared UI package:

```bash
npx shadcn@latest add accordion dialog popover sheet table -c packages/ui
```

Import shared components like this:

```tsx
import { Button } from "@ai-chat/ui/components/button";
```

### Add app-specific blocks

If you want to add app-specific blocks instead of shared primitives, run the shadcn CLI from `apps/web`.

## Environment Configuration

Each app owns its environment schema in `.env.schema`. Varlock generates `src/env.ts` during installation; run `pnpm run env:generate` after changing a schema. Commit schemas, and keep secrets in ignored env files or your deployment platform.

Import the generated `ENV` accessor in application code. Shared database and auth packages receive configuration or initialized clients from the application. See [Varlock's monorepo guide](https://varlock.dev/guides/monorepos/).

Bun's automatic env loading is disabled in `bunfig.toml`; the framework integration or server bootstrap loads Varlock. Node deployments must include Varlock and its dependencies alongside the app schema.

Run standalone Node/Bun tools that use Varlock from the owning app directory so they load that app's schema and env files. `env:generate` only generates TypeScript files; it does not initialize environment values in a subsequent command.

## Deployment

Rate limits count each client by its IP, read from `x-forwarded-for` unless `TRUSTED_IP_HEADERS` names other headers (e.g. `cf-connecting-ip` on Cloudflare). Production must run behind a proxy that sets that header. Otherwise no client IP is found, and every client shares one rate-limit bucket keyed `no-trusted-ip|<path>`.

### Docker Compose

- Target: web + server
- Config: `docker-compose.yml` (app Dockerfiles live in `apps/*/Dockerfile`)
- Build images: pnpm run docker:build
- Start: pnpm run docker:up
- Logs: pnpm run docker:logs
- Stop: pnpm run docker:down

Environment variables are read from each app's `.env` file (baked into web builds for public variables) and overridden in `docker-compose.yml` for container networking.

For more details, see the guide on [Deploying with Docker Compose](https://www.better-t-stack.dev/docs/guides/docker).

## Git Hooks and Formatting

- Initialize hooks: `pnpm run prepare`
- Run checks: `pnpm run check`

## Project Structure

```
ai-chat/
├── apps/
│   └── web/         # Fullstack application (React + TanStack Start)
├── packages/
│   ├── ui/          # Shared shadcn/ui components and styles
│   ├── api/         # API layer / business logic
│   ├── auth/        # Authentication configuration & logic
│   └── db/          # Database schema & queries
```

## Available Scripts

- `pnpm run dev`: Start all applications in development mode
- `pnpm run build`: Build all applications
- `pnpm run dev:web`: Start only the web application
- `pnpm run check-types`: Check TypeScript types across all apps
- `pnpm run db:push`: Push schema changes to database
- `pnpm run db:generate`: Generate database client/types
- `pnpm run db:migrate`: Run database migrations
- `pnpm run db:studio`: Open database studio UI
- `pnpm run check`: Run Oxlint and Oxfmt
- `pnpm run docker:build`: Build the Docker Compose images
- `pnpm run docker:up`: Build and start the Docker Compose stack
- `pnpm run docker:logs`: Tail logs from the Docker Compose stack
- `pnpm run docker:down`: Stop the Docker Compose stack

## Better Auth Schema Generation

After changing auth plugins or schema options, run `pnpm run auth:generate` from the project root. The script runs the Better Auth CLI through `varlock run` from the owning app directory, loading the auth instance from `src/services.ts`. Review the schema changes, then use your ORM's migration workflow to apply them.
