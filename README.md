<div align="center">

<img src="apps/web/public/brand/kpaso-wordmark.svg" alt="KPASÓ" width="196" />

**Real-time community notices map for Santa Fe, Santo Tomé, and nearby towns.**

[![Node.js](https://img.shields.io/badge/Node.js-24.x-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4.3-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=000)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)](https://fastify.dev/)
[![PostGIS](https://img.shields.io/badge/PostGIS-18--3.6-336791?logo=postgresql&logoColor=white)](https://postgis.net/)
[![MapLibre GL](https://img.shields.io/badge/MapLibre_GL-OpenFreeMap-396CB2)](https://maplibre.org/)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

**English** · [Español](README.es.md)

[Showcase](#showcase) · [Quickstart](#quickstart) · [Architecture](#architecture) · [Routes & API](#routes--api) · [Security](#security--lifecycle) · [Scripts](#scripts)

</div>

---

KPASÓ lets neighbors share and explore local notices (power outages, traffic detours, weather, flooding, infrastructure, health, and public services) **without creating an account**. Every submission passes through mandatory pre-publication AI review and severity estimation; public locations are always rounded to **circular zones of at least 250 m**.

> **Disclaimer:** KPASÓ is community-sourced. Notices and severity levels are **not** official confirmations and do **not** replace emergency services.

## Showcase

![KPASÓ Bento Showcase — Interactive Map, Home Stacked Deck, Anonymous Publish Flow, and Moderation Console](.github/assets/showcase-bento.webp)

## Quickstart

<details>
<summary><strong>Prerequisites</strong></summary>

- [Bun](https://bun.sh/) `1.4.3` (`bun.lock`)
- [Node.js](https://nodejs.org/) `>=24.13.0 <25`
- [Docker Desktop](https://www.docker.com/) (Linux containers for PostgreSQL/PostGIS)

</details>

```sh
git clone git@github.com:fr4ncisx/KPASO-APP.git
cd KPASO-APP
bun install --frozen-lockfile
cp .env.example .env
bun run dev:local
```

`dev:local` starts PostgreSQL/PostGIS in Docker (`compose.yaml`, port `54329`), runs migrations, and launches API (Node 24) + web (Vite/Bun) on your host. See `.env.example` (local) and `.env.production.example` (`compose.production.yaml`).

## Architecture

Feature-based **modular monolith** paired with isolated containerized runtime services (`api`, `database`, `gateway`, `backup`), keeping domain logic decoupled from HTTP transport and SQL without premature microservices overhead.

```mermaid
flowchart LR
  User["Public Browser"] --> GW["Caddy Gateway (Host routing)"]
  Mod["Moderation Browser"] --> GW
  GW --> Web["@kpaso/web (React 19 + Vite + MapLibre GL)"]
  GW -->|"REST + SSE + OIDC/OTP"| API["@kpaso/api (Fastify + Node 24)"]
  API --> DB["PostgreSQL + PostGIS 18-3.6"]
  Backup["Backup Service (backup.sh)"] --> DB
  API --> AI["Gemini API (Pre-publication review)"]
  API --> Turnstile["Cloudflare Turnstile (Progressive)"]
  Web --> Tiles["OpenFreeMap Liberty (ODbL)"]
```

### Full Folder Architecture

```text
.
├── apps/
│   ├── api/src/
│   │   ├── database/               # Connection pool, migrations runner, backup/restore & demo seed
│   │   ├── features/
│   │   │   ├── coverage/           # Municipal coverage validation (PostGIS)
│   │   │   ├── coverage-data/      # IGN municipal geometry importer
│   │   │   ├── events/             # Notices CRUD, 72h/144h/14d lifecycle, heatmap zones, SSE stream, cache
│   │   │   ├── moderation/         # Google OIDC + email OTP, JWT/refresh, Gemini gate, queue, audit
│   │   │   ├── neighborhood-data/  # OSM neighborhood polygon importer
│   │   │   ├── operations/         # /api/health, /api/ready, /api/metrics, pool error guards
│   │   │   ├── participation/      # Shared anti-abuse quotas & HttpOnly participant cookie
│   │   │   ├── reports/            # Deduplicated private community reports
│   │   │   └── votes/              # Idempotent «Sigue» / «Ya pasó» reactions
│   │   ├── main.ts                 # Entrypoint, lifecycle purge scheduler & graceful shutdown
│   │   ├── server.ts               # Fastify wiring, security headers & error boundaries
│   │   ├── proxy-config.ts         # Explicit TRUSTED_PROXY_CIDRS validation
│   │   ├── request-budget.ts       # HTTP/SQL timeout budgets
│   │   └── secret-files.ts         # Mounted secret-file loader for production
│   └── web/src/
│       ├── components/             # PublicNavbar, PublicFooter, BrandLogo & accessible ui/ primitives
│       ├── features/
│       │   ├── home/               # Editorial Hero & interactive LatestDeck (Stacked Deck)
│       │   ├── map/                # ReferenceMap (MapLibre), gravity scale, context markers & ZonePopup
│       │   ├── events/             # EventList, EventReport, PublicationForm, SSE & read recovery
│       │   ├── moderation/         # Master-Detail console, KPIs, filters, EmailVerification & SeverityCorrection
│       │   ├── information/        # /help, /privacy, /terms
│       │   └── errors/             # Branded semantic ErrorPage & ErrorBoundary
│       ├── security/               # Content Security Policy (CSP) definitions
│       └── lib/                    # Typed fetch helpers & utilities
├── database/
│   ├── geodata/                    # Versioned IGN municipal & OSM neighborhood datasets
│   ├── init/                       # Initial PostgreSQL roles (20-roles.sql)
│   └── migrations/                 # 001_enable_postgis.sql .. 017_publication_request_retention.sql
├── ops/production/                 # Dockerfile, Caddyfile gateway, database-setup.mjs & backup.sh
├── e2e/                            # Playwright Chromium (+ optional Firefox/WebKit) tests
├── scripts/                        # dev-all.js, seed-map-demo.js, production-smoke & load tests
├── compose.yaml                    # Local development stack (PostGIS + optional full Compose)
└── compose.production.yaml         # Hardened production stack (2 CPU / 512 MB ceilings)
```

## Routes & API

### Web Routes

| Route | Origin | Description |
| :--- | :--- | :--- |
| `/` | Public | Editorial home, interactive **Stacked Deck** (latest 4 notices), and 3 value cards |
| `/map` | Public | Interactive MapLibre gravity map, filters, and side feed aligned to map height |
| `/events` | Public | Paginated community notices list (works independently of map tiles) |
| `/publish` | Public | Title, category, impact scope, and map picker with mandatory AI review |
| `/help` · `/privacy` · `/terms` | Public | Guide, spatial privacy/retention policy, and usage rules |
| `/errors/400\|401\|404\|500\|503` | Public | Semantic error pages with shared navbar and footer |
| `/` | `MODERATION_ORIGIN` | Private Master-Detail review console (public `/moderation` returns `404`) |

### Core API Endpoints

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/v1/localities` | Enabled localities catalog and `viewBounds` |
| `GET` / `POST` | `/api/v1/events` | Paginated list (max 50, 144 h) / create notice (AI gate, idempotency, Turnstile) |
| `GET` | `/api/v1/heatmap` | Aggregated circular zones by viewport (max 100×100 km, 72 h) |
| `PUT` | `/api/v1/events/:id/vote` | Idempotent «Sigue» / «Ya pasó» reaction (`up`/`down`) |
| `POST` | `/api/v1/events/:id/reports` | Deduplicated private community report |
| `GET` | `/api/v1/events/stream` | Live SSE updates (512 global / 450 per IP) |
| `GET` / `POST` | `/api/v1/admin/*` | Moderation-origin-only OIDC+OTP auth, queue, hide/restore, severity correction |
| `GET` | `/api/health` · `/api/ready` · `/api/metrics` | Liveness, DB readiness (1 s), and bearer-protected counters |

## Security & Lifecycle

- **Retention:** `0–72 h` map + list · `>72–144 h` list only · `>144 h–14 d` moderation-only · `>=14 d` permanent cascade purge.
- **Controls:** OWASP-aligned input schemas, parameterized SQL, exact `Origin` checks on mutations, explicit `TRUSTED_PROXY_CIDRS`, HMAC-pseudonymized IP & `HttpOnly` browser quotas, and bounded HTTP/SQL timeouts.
- **Backups:** logical backups exclude `events`, `event_votes`, `event_reports`, `event_moderation_audit`, `event_moderation_analysis`, and transient OTP/login state.

## Scripts

| Command | Purpose |
| :--- | :--- |
| `bun run dev:local` | Host API + web + Docker PostGIS |
| `bun run lint` / `typecheck` / `build` | ESLint (`--max-warnings 0`), TypeScript, workspace builds |
| `bun run test` | Script tests + Vitest `unit` and `web` suites |
| `bun run test:db` / `test:identity` | Real PostGIS integration & loopback OIDC/OTP tests |
| `bun run test:e2e` | Playwright Chromium E2E suite |

<details>
<summary><strong>Additional & opt-in scripts</strong></summary>

| Command | Purpose |
| :--- | :--- |
| `bun run dev:all` | Full Compose stack check |
| `bun run db:migrate:local` / `db:seed:map` | Local migrations and synthetic map demo data |
| `bun run build:production` / `test:production` | Production image build and ephemeral smoke test |
| `bun run test:e2e:browsers` | Optional Firefox / WebKit E2E check |
| `bun run test:severity` / `test:load` | Optional real Gemini evaluation / 200-session load profile |

</details>

## Status & License

`v0.9.0` core app is verified locally; production launch remains gated on external Google OIDC/email provider setup, hosting/TLS/tunnel provisioning, external backups, and manual accessibility checks.

Licensed under the [Apache License, Version 2.0](LICENSE).
