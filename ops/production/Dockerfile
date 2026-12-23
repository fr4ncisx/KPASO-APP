FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN bun install --frozen-lockfile --ignore-scripts

FROM node:24.13.0-bookworm-slim@sha256:4660b1ca8b28d6d1906fd644abe34b2ed81d15434d26d845ef0aced307cf4b6f AS build
WORKDIR /app
COPY --from=dependencies /app /app
COPY tsconfig.base.json ./
COPY apps/api apps/api
COPY apps/web apps/web
ARG PUBLIC_ORIGIN
ARG MODERATION_ORIGIN
ARG TURNSTILE_SITE_KEY
ENV VITE_PUBLIC_ORIGIN=$PUBLIC_ORIGIN VITE_MODERATION_ORIGIN=$MODERATION_ORIGIN VITE_TURNSTILE_SITE_KEY=$TURNSTILE_SITE_KEY
RUN node node_modules/typescript/bin/tsc -p apps/api/tsconfig.build.json && cd apps/web && node ../../node_modules/vite/bin/vite.js build

FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS runtime-dependencies
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN bun install --production --frozen-lockfile --ignore-scripts

FROM node:24.13.0-bookworm-slim@sha256:4660b1ca8b28d6d1906fd644abe34b2ed81d15434d26d845ef0aced307cf4b6f AS api
WORKDIR /app
ENV NODE_ENV=production
COPY --from=runtime-dependencies /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY database ./database
COPY ops/production/database-setup.mjs ./ops/production/database-setup.mjs
COPY scripts/load-test.mjs ./scripts/load-test.mjs
USER node
CMD ["node", "apps/api/dist/main.js"]

FROM build AS gateway-config
COPY ops/production/Caddyfile ./Caddyfile
RUN node --input-type=module -e "import {readFileSync,writeFileSync} from 'node:fs'; import {contentSecurityPolicy} from './apps/web/src/security/content-security-policy.ts'; writeFileSync('Caddyfile',readFileSync('Caddyfile','utf8').replace('__CSP__',contentSecurityPolicy));"

FROM caddy@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b AS gateway
COPY --from=build /app/apps/web/dist /srv
COPY --from=gateway-config /app/Caddyfile /etc/caddy/Caddyfile
USER 1000:1000
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]

FROM postgis/postgis:18-3.6@sha256:4a43e3c3e5d55b9208240fc71db543b79c638766280c625a425bd0a2390989c4 AS backup
RUN mkdir /backups && chown postgres:postgres /backups
COPY ops/production/backup.sh /opt/kpaso/backup.sh
USER postgres
ENTRYPOINT ["sh", "/opt/kpaso/backup.sh"]
