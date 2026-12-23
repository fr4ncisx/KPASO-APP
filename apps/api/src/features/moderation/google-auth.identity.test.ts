import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect as browserExpect, type Browser } from '@playwright/test';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { buildServer } from '../../server.ts';
import { createGoogleFixture } from '../../../test-support/google-oidc.ts';
import { readModeratorAuthConfig } from './auth-config.ts';
import { importCoverageDataset, loadCoverageDataset } from '../coverage-data/import.ts';
import { createAccessToken } from './access-token.ts';

let admin: Pool;
let pool: Pool;
let schema: string;
let provider: Awaited<ReturnType<typeof createGoogleFixture>>;
let server: ReturnType<typeof buildServer>;
let config: NonNullable<ReturnType<typeof readModeratorAuthConfig>>;
let delivered: { to: string; code: string }[];
let browser: Browser | undefined;
let frontend: ViteDevServer | undefined;
const origin = 'http://moderation.localhost:5174';

beforeEach(async () => {
  schema = `kpaso_google_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
  provider = await createGoogleFixture();
  config = readModeratorAuthConfig({ OIDC_ISSUER: provider.issuer, OIDC_CLIENT_ID: 'synthetic-client',
    OIDC_CLIENT_SECRET: 'synthetic-client-secret', AUTH_SIGNING_KEY: 'synthetic-signing-key-with-at-least-32-bytes',
    MODERATION_ORIGIN: origin, OIDC_REDIRECT_URI: `${origin}/api/v1/admin/auth/callback`, OIDC_POST_LOGOUT_REDIRECT_URI: `${origin}/` })!;
  delivered = [];
  server = buildServer({ logger: false }, { moderatorAuth: { config, pool, sendEmailCode: async (message) => { delivered.push(message); } } });
  await server.ready();
  await pool.query("INSERT INTO moderator_allowlist(issuer,subject,role,active,approved_at) VALUES($1,'synthetic-subject','moderator',true,now())", [provider.issuer]);
});

afterEach(async () => {
  await browser?.close();
  browser = undefined;
  await frontend?.close();
  frontend = undefined;
  await server?.close();
  await provider?.close();
  await pool?.end();
  if (admin) { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end(); }
});

it('completes browser email verification and updates the public notice through audited moderation and SSE', async () => {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') return probe.close(() => reject(new Error('Missing browser test port')));
      probe.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
  const publicOrigin = `http://127.0.0.1:${port}`, moderationOrigin = `http://moderation.localhost:${port}`;
  config = { ...config, moderationOrigin, redirectUri: `${moderationOrigin}/api/v1/admin/auth/callback`, postLogoutRedirectUri: `${moderationOrigin}/` };
  await server.close();
  await importCoverageDataset(pool, await loadCoverageDataset());
  const id = randomUUID(), title = 'SIMULACIÓN: aviso para revisión autenticada';
  await pool.query(`INSERT INTO events(id,title,category,location,locality_source_code,locality_name,severity,severity_source)
    SELECT $1,$2,'flooding',ST_PointOnSurface(geom),'820140','Laguna Paiva','critical','ai' FROM coverage_candidates WHERE source_code='820140'`, [id, title]);
  server = buildServer({ logger: false }, {
    moderatorAuth: { config, pool, sendEmailCode: async (message) => { delivered.push(message); } },
    publication: { pool, publicOrigin },
  });
  const api = await server.listen({ host: '127.0.0.1', port: 0 });
  frontend = await createViteServer({
    root: fileURLToPath(new URL('../../../../web', import.meta.url)), configFile: fileURLToPath(new URL('../../../../web/vite.config.ts', import.meta.url)),
    envDir: fileURLToPath(new URL('../../../../../e2e/fixtures', import.meta.url)),
    define: { 'import.meta.env.VITE_PUBLIC_ORIGIN': JSON.stringify(publicOrigin), 'import.meta.env.VITE_MODERATION_ORIGIN': JSON.stringify(moderationOrigin) },
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false, proxy: { '/api': { target: api, changeOrigin: false } } },
  });
  await frontend.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  await page.goto(moderationOrigin);
  await page.getByRole('link', { name: 'Iniciar sesión con Google' }).click();
  const code = page.getByRole('textbox', { name: 'Código de verificación' });
  await browserExpect(code).toBeVisible();
  expect(delivered).toHaveLength(1);
  const captures = fileURLToPath(new URL('../../../../../e2e/test-results/google-auth/', import.meta.url));
  await mkdir(captures, { recursive: true });
  for (const width of [320, 683, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await browserExpect(code).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await code.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await page.screenshot({ path: `${captures}/email-code-${width}.png`, fullPage: true });
  }
  const wrong = String((Number(delivered[0]!.code) + 1) % 1_000_000).padStart(6, '0');
  await code.fill(wrong);
  await page.getByRole('button', { name: 'Verificar código' }).click();
  await browserExpect(page.getByRole('alert')).toContainText('no es válido o venció');
  await browserExpect(code).toBeFocused();
  await page.setViewportSize({ width: 320, height: 900 });
  await page.screenshot({ path: `${captures}/email-code-error-320.png`, fullPage: true });
  await code.fill(delivered[0]!.code);
  await page.getByRole('button', { name: 'Verificar código' }).click();
  await browserExpect(page.getByRole('heading', { name: 'Revisión de avisos' })).toBeVisible();
  const previousRefresh = (await page.context().cookies()).find((cookie) => cookie.name === config.refreshCookieName)!;
  const sessionHash = (await pool.query<{ token_hash: Buffer }>('SELECT token_hash FROM admin_sessions')).rows[0]!.token_hash;
  await page.context().addCookies([{ name: config.sessionCookieName, value: await createAccessToken(sessionHash, config.signingKey, moderationOrigin, -1), url: moderationOrigin, httpOnly: true, sameSite: 'Lax' }]);
  await page.reload();
  await browserExpect(page.getByRole('heading', { name: 'Revisión de avisos' })).toBeVisible();
  const rotatedRefresh = (await page.context().cookies()).find((cookie) => cookie.name === config.refreshCookieName)!;
  expect(rotatedRefresh.value).not.toBe(previousRefresh.value);
  expect(rotatedRefresh.httpOnly).toBe(true);
  const publicPage = await browser.newPage();
  await publicPage.goto(`${publicOrigin}/events`);
  await browserExpect(publicPage.getByText('Peligro crítico estimado', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Corregir gravedad' }).click();
  const dialog = page.getByRole('dialog', { name: 'Corregir gravedad' });
  await dialog.getByLabel('Gravedad estimada').selectOption('high');
  await dialog.getByLabel('Motivo de la corrección').selectOption('new_context');
  await dialog.getByRole('button', { name: 'Confirmar corrección' }).click();
  await browserExpect(dialog).toHaveCount(0);
  await browserExpect(publicPage.getByText('Peligro alto estimado', { exact: true })).toBeVisible();
  expect((await pool.query('SELECT from_severity,to_severity FROM event_severity_audit')).rows).toEqual([{ from_severity: 'critical', to_severity: 'high' }]);
  await pool.query('UPDATE moderator_allowlist SET active=false');
  await page.getByRole('button', { name: 'Corregir gravedad' }).click();
  await dialog.getByLabel('Gravedad estimada').selectOption('critical');
  await dialog.getByLabel('Motivo de la corrección').selectOption('new_context');
  await dialog.getByRole('button', { name: 'Confirmar corrección' }).click();
  await browserExpect(page.getByRole('heading', { name: 'Acceso restringido' })).toBeVisible();
  expect((await pool.query('SELECT count(*)::int AS total FROM event_severity_audit')).rows[0].total).toBe(1);
  await page.goto(`${moderationOrigin}/?auth_error=EMAIL_DELIVERY_UNAVAILABLE`);
  await browserExpect(page.getByText('El envío de códigos todavía no está habilitado. Volvé más tarde.')).toBeVisible();
  for (const width of [320, 683, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `${captures}/email-delivery-error-${width}.png`, fullPage: true });
  }
  expect(errors).toEqual([]);
}, 60_000);

function headers(cookie = '') { return { host: new URL(origin).host, origin, cookie }; }
function cookies(response: { headers: { 'set-cookie'?: string | string[] | undefined } }) {
  const values = response.headers['set-cookie'];
  return (Array.isArray(values) ? values : values ? [values] : []).map((value) => value.split(';')[0]!).join('; ');
}

async function authenticate(alter?: (callback: URL) => void) {
  const login = await server.inject({ url: '/api/v1/admin/auth/login', headers: headers() });
  expect(login.statusCode).toBe(302);
  const authorization = await fetch(login.headers.location!, { redirect: 'manual' });
  const callback = new URL(authorization.headers.get('location')!);
  alter?.(callback);
  return server.inject({ url: callback.pathname + callback.search, headers: headers(cookies(login)) });
}

it('requires the emailed code after signed OIDC, rotates JWT/refresh and revokes replay', async () => {
  const callback = await authenticate();
  expect(callback.statusCode).toBe(303);
  expect(delivered).toHaveLength(1);
  expect(delivered[0]!.to).toBe('synthetic@example.invalid');
  const challenge = cookies(callback);
  expect(challenge).not.toContain(config.sessionCookieName + '=');
  expect((await server.inject({ url: '/api/v1/admin/queue', headers: headers(challenge) })).statusCode).toBe(401);
  const status = await server.inject({ url: '/api/v1/admin/auth/session', headers: headers(challenge) });
  expect(status.json().error.code).toBe('EMAIL_VERIFICATION_REQUIRED');
  const verify = await server.inject({ method: 'POST', url: '/api/v1/admin/auth/verify', headers: headers(challenge), payload: { code: delivered[0]!.code } });
  expect(verify.statusCode).toBe(200);
  const session = cookies(verify);
  expect((await server.inject({ url: '/api/v1/admin/auth/session', headers: headers(session) })).json()).toEqual({ role: 'moderator' });
  const refresh = await server.inject({ method: 'POST', url: '/api/v1/admin/auth/refresh', headers: headers(session) });
  expect(refresh.statusCode).toBe(200);
  expect(cookies(refresh)).not.toBe(session);
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/refresh', headers: headers(session) })).statusCode).toBe(401);
  expect((await server.inject({ url: '/api/v1/admin/auth/session', headers: headers(cookies(refresh)) })).statusCode).toBe(401);
});

it('rejects another browser, bad origin, unknown fields and revoked access before a session exists', async () => {
  const callback = await authenticate();
  const challenge = cookies(callback);
  const payload = { code: delivered[0]!.code };
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/verify', headers: headers(), payload })).statusCode).toBe(400);
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/verify', headers: { ...headers(challenge), origin: 'https://other.invalid' }, payload })).statusCode).toBe(403);
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/verify', headers: headers(challenge), payload: { ...payload, bypass: true } })).statusCode).toBe(400);
  await pool.query('UPDATE moderator_allowlist SET active=false');
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/verify', headers: headers(challenge), payload })).statusCode).toBe(400);
  expect((await pool.query('SELECT count(*)::int AS total FROM admin_sessions')).rows[0].total).toBe(0);
});

it.each([
  { nonce: 'unexpected-nonce' }, { aud: 'another-client' }, { email_verified: false },
  { iss: 'https://other.invalid' }, { exp: 1 }, { sub: '' },
])('rejects a signed but untrusted OIDC response: %j', async (claims) => {
  Object.assign(provider.claims, claims);
  expect((await authenticate()).statusCode).toBe(400);
  expect(delivered).toEqual([]);
  expect((await pool.query('SELECT count(*)::int AS total FROM admin_sessions')).rows[0].total).toBe(0);
});

it.each(['state', 'duplicate'])('rejects a manipulated callback before emailing a code: %s', async (kind) => {
  const response = await authenticate((url) => {
    if (kind === 'state') url.searchParams.set('state', 'altered');
    else url.searchParams.append('state', url.searchParams.get('state')!);
  });
  expect(response.statusCode).toBe(400);
  expect(delivered).toEqual([]);
  expect((await pool.query('SELECT count(*)::int AS total FROM admin_login_transactions')).rows[0].total).toBe(0);
});

it('ignores bounded Google callback metadata while still requiring email verification', async () => {
  const response = await authenticate((url) => {
    for (const [name, value] of Object.entries({ scope: 'openid email', authuser: '0', hd: 'example.invalid', prompt: 'consent', future_extension: 'ignored' })) url.searchParams.set(name, value);
  });
  expect(response.statusCode).toBe(303);
  expect(delivered).toHaveLength(1);
  expect((await pool.query('SELECT count(*)::int AS total FROM admin_sessions')).rows[0].total).toBe(0);
});

it('rejects an invalid ID token signature and denies an identity outside the active allowlist', async () => {
  provider.controls.invalidSignature = true;
  expect((await authenticate()).statusCode).toBe(400);
  provider.controls.invalidSignature = false;
  await pool.query('UPDATE moderator_allowlist SET active=false');
  expect((await authenticate()).statusCode).toBe(403);
  expect(delivered).toEqual([]);
});

it('fails closed without email delivery and never creates a session after delivery failure', async () => {
  await server.close();
  server = buildServer({ logger: false }, { moderatorAuth: { config, pool } });
  expect((await server.inject({ url: '/api/v1/admin/auth/login', headers: headers() })).statusCode).toBe(503);
  const navigation = await server.inject({ url: '/api/v1/admin/auth/login', headers: { ...headers(), accept: 'text/html' } });
  expect(navigation.statusCode).toBe(303);
  expect(navigation.headers.location).toBe('/?auth_error=EMAIL_DELIVERY_UNAVAILABLE');
  await server.close();
  server = buildServer({ logger: false }, { moderatorAuth: { config, pool, sendEmailCode: async () => { throw new Error('Synthetic delivery failure'); } } });
  const response = await authenticate();
  expect(response.statusCode).toBe(503);
  expect(cookies(response)).not.toContain(config.sessionCookieName + '=');
  expect((await pool.query('SELECT count(*)::int AS total FROM admin_sessions')).rows[0].total).toBe(0);
});

it('revokes logout using the refresh cookie even after the access token expires', async () => {
  const callback = await authenticate();
  const verified = await server.inject({ method: 'POST', url: '/api/v1/admin/auth/verify', headers: headers(cookies(callback)), payload: { code: delivered[0]!.code } });
  const refreshCookie = cookies(verified).split('; ').find((item) => item.startsWith(config.refreshCookieName + '='))!;
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/logout', headers: { ...headers(refreshCookie), origin: 'https://other.invalid' } })).statusCode).toBe(403);
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/logout', headers: headers(refreshCookie) })).statusCode).toBe(303);
  expect((await server.inject({ method: 'POST', url: '/api/v1/admin/auth/refresh', headers: headers(refreshCookie) })).statusCode).toBe(401);
});
