<div align="center">

<img src="apps/web/public/brand/kpaso-wordmark.svg" alt="KPASÓ" width="196" />

**Mapa comunitario de avisos locales en tiempo real para Santa Fe, Santo Tomé y alrededores.**

[![Node.js](https://img.shields.io/badge/Node.js-24.x-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4.3-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=000)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)](https://fastify.dev/)
[![PostGIS](https://img.shields.io/badge/PostGIS-18--3.6-336791?logo=postgresql&logoColor=white)](https://postgis.net/)
[![MapLibre GL](https://img.shields.io/badge/MapLibre_GL-OpenFreeMap-396CB2)](https://maplibre.org/)
[![Licencia: Apache 2.0](https://img.shields.io/badge/Licencia-Apache_2.0-blue.svg)](LICENSE)

[English](README.md) · **Español**

[Vistas](#vistas) · [Inicio rápido](#inicio-rápido) · [Arquitectura](#arquitectura) · [Rutas y API](#rutas-y-api) · [Seguridad](#seguridad-y-ciclo-de-vida) · [Scripts](#scripts)

</div>

---

KPASÓ permite a vecinos compartir y consultar avisos locales recientes (cortes de servicios, tránsito, clima, inundaciones, obras, salud y otros) **sin crear una cuenta**. Cada publicación pasa por revisión automática obligatoria y estimación de gravedad con IA antes de guardarse; la ubicación pública se muestra siempre en **zonas circulares aproximadas de al menos 250 m**.

> **Aviso:** KPASÓ es una plataforma comunitaria. Los avisos y niveles de gravedad **no** son confirmaciones oficiales ni reemplazan a los servicios de emergencia.

## Vistas

![KPASÓ Bento Showcase — Mapa interactivo, Inicio con mazo apilado, Publicación anónima y Consola de moderación](.github/assets/showcase-bento.webp)

## Inicio rápido

<details>
<summary><strong>Requisitos previos</strong></summary>

- [Bun](https://bun.sh/) `1.4.3` (`bun.lock`)
- [Node.js](https://nodejs.org/) `>=24.13.0 <25`
- [Docker Desktop](https://www.docker.com/) (contenedores Linux para PostgreSQL/PostGIS)

</details>

```sh
git clone git@github.com:fr4ncisx/KPASO-APP.git
cd KPASO-APP
bun install --frozen-lockfile
cp .env.example .env
bun run dev:local
```

`dev:local` levanta PostgreSQL/PostGIS en Docker (`compose.yaml`, puerto `54329`), corre migraciones y ejecuta API (Node 24) + web (Vite/Bun) en el host. Ver `.env.example` (local) y `.env.production.example` (`compose.production.yaml`).

## Arquitectura

**Monolito modular** organizado por feature acompañado de servicios contenedorizados aislados (`api`, `database`, `gateway`, `backup`), manteniendo la lógica de dominio separada de HTTP y SQL sin sobrecarga prematura de microservicios.

```mermaid
flowchart LR
  User["Navegador público"] --> GW["Caddy Gateway (Enrutamiento por Host)"]
  Mod["Navegador moderación"] --> GW
  GW --> Web["@kpaso/web (React 19 + Vite + MapLibre GL)"]
  GW -->|"REST + SSE + OIDC/OTP"| API["@kpaso/api (Fastify + Node 24)"]
  API --> DB["PostgreSQL + PostGIS 18-3.6"]
  Backup["Servicio de respaldo (backup.sh)"] --> DB
  API --> AI["Gemini API (Revisión previa)"]
  API --> Turnstile["Cloudflare Turnstile (Progresivo)"]
  Web --> Tiles["OpenFreeMap Liberty (ODbL)"]
```

### Arquitectura completa de carpetas

```text
.
├── apps/
│   ├── api/src/
│   │   ├── database/               # Pool de conexiones, migrador, backup/restore y seed demo
│   │   ├── features/
│   │   │   ├── coverage/           # Validación de cobertura municipal (PostGIS)
│   │   │   ├── coverage-data/      # Importador de geometrías municipales IGN
│   │   │   ├── events/             # CRUD avisos, ciclo 72h/144h/14d, heatmap, SSE y caché
│   │   │   ├── moderation/         # Google OIDC + OTP correo, JWT/refresh, gate Gemini, cola y auditoría
│   │   │   ├── neighborhood-data/  # Importador de polígonos de barrios OSM
│   │   │   ├── operations/         # /api/health, /api/ready, /api/metrics y guardas de pool
│   │   │   ├── participation/      # Cuotas anti-abuso compartidas y cookie HttpOnly
│   │   │   ├── reports/            # Reportes comunitarios privados deduplicados
│   │   │   └── votes/              # Reacciones idempotentes «Sigue» / «Ya pasó»
│   │   ├── main.ts                 # Arranque, purga periódica y apagado controlado
│   │   ├── server.ts               # Configuración Fastify, cabeceras seguras y manejo de errores
│   │   ├── proxy-config.ts         # Validación explícita de TRUSTED_PROXY_CIDRS
│   │   ├── request-budget.ts       # Plazos máximos HTTP/SQL
│   │   └── secret-files.ts         # Lector de archivos de secretos montados en producción
│   └── web/src/
│       ├── components/             # PublicNavbar, PublicFooter, BrandLogo y primitivos ui/ accesibles
│       ├── features/
│       │   ├── home/               # Hero editorial y LatestDeck interactivo (Stacked Deck)
│       │   ├── map/                # ReferenceMap (MapLibre), escala de gravedad, referencias y ZonePopup
│       │   ├── events/             # EventList, EventReport, PublicationForm, SSE y recuperación
│       │   ├── moderation/         # Consola Maestro-Detalle, KPIs, filtros, EmailVerification y SeverityCorrection
│       │   ├── information/        # /help, /privacy, /terms
│       │   └── errors/             # ErrorPage semántico y ErrorBoundary
│       ├── security/               # Política de Seguridad de Contenido (CSP)
│       └── lib/                    # Helpers de fetch tipados y utilidades
├── database/
│   ├── geodata/                    # Datasets versionados IGN (municipios) y OSM (barrios)
│   ├── init/                       # Roles iniciales PostgreSQL (20-roles.sql)
│   └── migrations/                 # 001_enable_postgis.sql .. 017_publication_request_retention.sql
├── ops/production/                 # Dockerfile, Caddyfile gateway, database-setup.mjs y backup.sh
├── e2e/                            # Pruebas Playwright Chromium (+ Firefox/WebKit opcional)
├── scripts/                        # dev-all.js, seed-map-demo.js, smoke productivo y carga
├── compose.yaml                    # Stack de desarrollo local (PostGIS + Compose opcional)
└── compose.production.yaml         # Stack productivo endurecido (techos 2 CPU / 512 MB)
```

## Rutas y API

### Rutas web

| Ruta | Origen | Descripción |
| :--- | :--- | :--- |
| `/` | Público | Inicio editorial, **Stacked Deck** interactivo (últimos 4 avisos) y 3 tarjetas de valor |
| `/map` | Público | Mapa interactivo de gravedad con filtros y columna lateral alineada al mapa |
| `/events` | Público | Listado paginado de avisos (funciona aunque falle la cartografía) |
| `/publish` | Público | Título, categoría, alcance y mapa con revisión IA obligatoria |
| `/help` · `/privacy` · `/terms` | Público | Guía de uso, política de privacidad/retención y normas |
| `/errors/400\|401\|404\|500\|503` | Público | Páginas de error con colores semánticos, navbar y footer compartidos |
| `/` | `MODERATION_ORIGIN` | Consola privada Maestro-Detalle (`/moderation` público responde `404`) |

### Endpoints principales de la API

| Método | Endpoint | Propósito |
| :--- | :--- | :--- |
| `GET` | `/api/v1/localities` | Catálogo de localidades habilitadas y `viewBounds` |
| `GET` / `POST` | `/api/v1/events` | Listado paginado (máx. 50, 144 h) / crear aviso (gate IA, idempotencia, Turnstile) |
| `GET` | `/api/v1/heatmap` | Zonas circulares agregadas por viewport (máx. 100×100 km, 72 h) |
| `PUT` | `/api/v1/events/:id/vote` | Reacción idempotente «Sigue» / «Ya pasó» (`up`/`down`) |
| `POST` | `/api/v1/events/:id/reports` | Reporte comunitario privado deduplicado |
| `GET` | `/api/v1/events/stream` | Actualizaciones en vivo SSE (512 globales / 450 por IP) |
| `GET` / `POST` | `/api/v1/admin/*` | Solo en origen de moderación: auth OIDC+OTP, cola, ocultar/restaurar y gravedad |
| `GET` | `/api/health` · `/api/ready` · `/api/metrics` | Liveness, readiness DB (1 s) y contadores con bearer token |

## Seguridad y ciclo de vida

- **Retención:** `0–72 h` mapa + lista · `>72–144 h` solo lista · `>144 h–14 días` solo moderación · `>=14 días` purga física en cascada.
- **Controles:** validación estricta alineada a OWASP, SQL parametrizado, `Origin` exacto en mutaciones, `TRUSTED_PROXY_CIDRS` explícito, cuotas por cookie `HttpOnly` e IP seudonimizada (HMAC) y timeouts HTTP/SQL acotados.
- **Respaldos:** los backups lógicos excluyen `events`, `event_votes`, `event_reports`, `event_moderation_audit`, `event_moderation_analysis` y estados transitorios de login/OTP.

## Scripts

| Comando | Propósito |
| :--- | :--- |
| `bun run dev:local` | API + web en host + PostGIS en Docker |
| `bun run lint` / `typecheck` / `build` | ESLint (`--max-warnings 0`), TypeScript y build de workspaces |
| `bun run test` | Pruebas de scripts + Vitest `unit` y `web` |
| `bun run test:db` / `test:identity` | Integración real PostGIS y pruebas OIDC/OTP en loopback |
| `bun run test:e2e` | Suite E2E en Chromium con Playwright |

<details>
<summary><strong>Scripts adicionales y opcionales</strong></summary>

| Comando | Propósito |
| :--- | :--- |
| `bun run dev:all` | Chequeo completo en Compose |
| `bun run db:migrate:local` / `db:seed:map` | Migraciones locales y datos sintéticos del mapa |
| `bun run build:production` / `test:production` | Build productivo y smoke test efímero |
| `bun run test:e2e:browsers` | Regresión opcional en Firefox y WebKit |
| `bun run test:severity` / `test:load` | Evaluación real Gemini / perfil de carga de 200 sesiones |

</details>

## Estado y licencia

La base `v0.9.0` está verificada localmente; la apertura a producción depende de configurar Google OIDC/proveedor de correo real, hosting/TLS/túnel, backups externos y accesibilidad manual.

Distribuido bajo la [Licencia Apache, Versión 2.0](LICENSE).
