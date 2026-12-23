import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { request as httpRequest } from 'node:http';

export const loadViewPairs = Array.from({ length: 200 }, (_, index) => ['map', index % 5 === 0 ? 'map' : 'list']);

export function fetchWithHost(url, options = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: options.method ?? 'GET', headers: options.headers, signal: options.signal }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const headers = new Headers();
        for (let index = 0; index < response.rawHeaders.length; index += 2) headers.append(response.rawHeaders[index], response.rawHeaders[index + 1]);
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers }));
      });
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

export function summarizeLoad(groups, failures, total, streams, duration, statuses = {}, routes = {}) {
  const percentiles = (values) => Object.fromEntries(Object.entries(values).map(([name, samples]) => {
    const sorted = samples.toSorted((a, b) => a - b);
    return [name, sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? null];
  }));
  const p95 = percentiles(groups);
  const routeP95 = percentiles(routes);
  const routesWithinBudget = Object.entries(routeP95).every(([route, value]) => value !== null
    && value <= (route.startsWith('GET ') ? 1000 : route === 'POST /api/v1/events' ? 12000 : 2000));
  const errorRate = total ? failures / total : 1;
  return { p95, routeP95, failures, requests: total, errorRate, streams,
    passed: errorRate < 0.01 && routesWithinBudget && !Object.keys(statuses).some((key) => /:4(?!29)\d\d:/.test(key)) && streams === 400 && p95.read !== null && p95.read <= 1000
      && p95.write !== null && p95.write <= 2000 && p95.publish !== null && p95.publish <= 12000,
    profileComplete: duration >= 4800000,
    scope: 'Isolated API/PostGIS load; synthetic AI, CAPTCHA and seeded moderator session. No gateway, live identity, visual-update or Windows uptime certification.' };
}

async function runLoad() {
  const duration = Number(process.env.LOAD_DURATION_SECONDS ?? 4800) * 1000;
  if (!Number.isFinite(duration) || duration < 10000 || duration > 4800000) throw new Error('Invalid load duration');
  if (process.env.LOAD_IP_MODE && !['shared', 'distributed'].includes(process.env.LOAD_IP_MODE)) throw new Error('Invalid load IP mode');
  const shared = process.env.LOAD_IP_MODE !== 'distributed';
  const [{ buildServer }, { createApplicationPool }, { applyMigrations }, coverage, neighborhoods, auth, jwt, tokens, secrets, reviewer] = await Promise.all([
    import('../apps/api/dist/server.js'), import('../apps/api/dist/database/application-pool.js'), import('../apps/api/dist/database/migrate.js'),
    import('../apps/api/dist/features/coverage-data/import.js'), import('../apps/api/dist/features/neighborhood-data/import.js'),
    import('../apps/api/dist/features/moderation/auth-config.js'), import('../apps/api/dist/features/moderation/access-token.js'),
    import('../apps/api/dist/features/moderation/session-token.js'), import('../apps/api/dist/secret-files.js'),
    import('../apps/api/dist/features/moderation/analysis-service.js'),
  ]);
  Object.assign(process.env, secrets.loadSecretFiles(process.env));
  const schema = `kpaso_load_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ max: 1, connectionTimeoutMillis: 5000 });
  let pool;
  let server;
  const stop = new AbortController();
  const workers = [];
  const timers = [];
  const nativeFetch = globalThis.fetch;
  let corpus;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const migrationPool = new Pool({ max: 1, options: `-c search_path=${schema},public` });
    try {
      await applyMigrations(migrationPool);
      await coverage.importCoverageDataset(migrationPool, await coverage.loadCoverageDataset());
      await neighborhoods.importNeighborhoodDataset(migrationPool, await neighborhoods.loadNeighborhoodDataset());
      await migrationPool.query(`INSERT INTO events(id,title,category,location,locality_source_code,locality_name,created_at,severity,severity_source)
        SELECT gen_random_uuid(),'SIMULACIÓN: carga '||n,'flooding',
          ST_Translate(ST_PointOnSurface(geom),(n%200)*0.0001,(n/200%200)*0.0001),'820140','Laguna Paiva',
          statement_timestamp() - (n*12)*interval '1 second','high','ai'
        FROM coverage_candidates CROSS JOIN generate_series(1,100800) n WHERE source_code='820140'`);
      await migrationPool.query('CREATE TEMP TABLE load_ids AS SELECT row_number() OVER(ORDER BY created_at DESC,id) AS n,id FROM events');
      await migrationPool.query('CREATE INDEX ON load_ids(n)');
      await migrationPool.query(`INSERT INTO event_votes(event_id,browser_hash,value)
        SELECT id,decode(md5('v'||g)||md5('v2'||g),'hex'),'up'
        FROM generate_series(1,403200) g JOIN load_ids ON n=(g-1)%43200+1`);
      await migrationPool.query(`INSERT INTO event_reports(event_id,browser_hash,reason)
        SELECT id,decode(md5('r'||g)||md5('r2'||g),'hex'),'misleading'
        FROM generate_series(1,100800) g JOIN load_ids ON n=(g-1)%43200+1`);
      await migrationPool.query(`INSERT INTO event_moderation_analysis(event_id,status,analyzed_at,ai_severity,severity_model,severity_policy_version)
        SELECT id,'completed',created_at,'high','synthetic-load','synthetic-load' FROM events`);
      await migrationPool.query(`INSERT INTO publication_requests(key,request_hash,response,event_id)
        SELECT gen_random_uuid(),repeat('a',64),jsonb_build_object('event',jsonb_build_object('id',id,'createdAt',created_at,
          'category',category,'impactScope',impact_scope,'severity',severity,'severitySource','ai',
          'locality',jsonb_build_object('name',locality_name,'accuracy','approximate'),'neighborhood',null)),id FROM events`);
      await migrationPool.query('ANALYZE');
      corpus = (await migrationPool.query(`SELECT (SELECT count(*)::int FROM events) AS events,
        (SELECT count(*)::int FROM event_votes) AS votes,(SELECT count(*)::int FROM event_reports) AS reports`)).rows[0];
      if (corpus.events !== 100800 || corpus.votes !== 403200 || corpus.reports !== 100800) throw new Error('Incomplete load corpus');
      console.log(`Load corpus: ${JSON.stringify(corpus)}`);
    } finally { await migrationPool.end(); }
    pool = createApplicationPool({ options: `-c search_path=${schema},public` });
    const sqlTimings = new Map();
    const explainCases = new Map();
    if (process.env.LOAD_DIAGNOSTICS === '1') pool.on('connect', (client) => {
      const query = client.query.bind(client);
      let jitDisabled = false;
      client.query = (text, ...args) => {
        const started = performance.now();
        const sample = String(typeof text === 'string' ? text : text.text).trim().replace(/\s+/g, ' ').slice(0, 110);
        if (/^BEGIN/.test(sample)) jitDisabled = false;
        if (/^SET LOCAL jit = off/.test(sample)) jitDisabled = true;
        if (typeof text === 'string' && /^(WITH (zone_coverage|eligible_events|candidate_ids)|SELECT ST_XMax|SELECT EXISTS)/.test(sample) && !explainCases.has(sample)) {
          explainCases.set(sample, { text, values: Array.isArray(args[0]) ? args[0] : [], jitDisabled });
        }
        const record = () => {
          const values = sqlTimings.get(sample) ?? [];
          values.push(performance.now() - started);
          sqlTimings.set(sample, values);
        };
        const callback = args.at(-1);
        if (typeof callback === 'function') {
          args[args.length - 1] = (...result) => { record(); callback(...result); };
          return query(text, ...args);
        }
        return query(text, ...args).finally(record);
      };
    });
    const location = (await pool.query("SELECT ST_X(p) AS longitude,ST_Y(p) AS latitude FROM (SELECT ST_PointOnSurface(geom) AS p FROM coverage_candidates WHERE source_code='820140') t")).rows[0];
    const ids = (await pool.query("SELECT id FROM events WHERE created_at > statement_timestamp()-interval '140 hours' ORDER BY created_at DESC,id LIMIT 1001")).rows.map((row) => row.id);
    const moderationTarget = ids.pop();
    const probe = createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const moderationOrigin = `http://moderation.localhost:${port}`;
    const signingKey = randomBytes(32).toString('base64url');
    const config = auth.readModeratorAuthConfig({ OIDC_ISSUER: 'https://accounts.google.com', OIDC_CLIENT_ID: 'synthetic-load',
      OIDC_CLIENT_SECRET: 'synthetic-provider', AUTH_SIGNING_KEY: signingKey, MODERATION_ORIGIN: moderationOrigin,
      OIDC_REDIRECT_URI: `${moderationOrigin}/api/v1/admin/auth/callback`, OIDC_POST_LOGOUT_REDIRECT_URI: moderationOrigin });
    const session = randomBytes(32);
    await pool.query("INSERT INTO moderator_allowlist(issuer,subject,role,active,approved_at) VALUES('https://accounts.google.com','synthetic-load','moderator',true,now())");
    await pool.query("INSERT INTO admin_sessions(token_hash,issuer,subject,absolute_expires_at) VALUES($1,'https://accounts.google.com','synthetic-load',now()+interval '8 hours')", [tokens.hashSessionToken(session)]);
    globalThis.fetch = (url, options) => String(url) === 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
      ? Promise.resolve(Response.json({ success: true, hostname: '127.0.0.1', action: 'publish_event' })) : nativeFetch(url, options);
    server = buildServer({ logger: false, trustProxy: ['127.0.0.1/32'] }, { publication: {
      pool, publicOrigin: origin, turnstileSecret: 'synthetic-load',
      reviewPublication: reviewer.createPublicationReviewer(pool, 'synthetic-load', async () => ({ kind: 'success', decision: 'approve', severity: 'high', signals: [] })),
    }, moderatorAuth: { pool, config } });
    await server.listen({ host: '127.0.0.1', port });
    const groups = { read: [], write: [], publish: [] };
    const routes = {};
    const statuses = {};
    let failures = 0;
    let total = 0;
    let opened = 0;
    let ready = 0;
    const clients = Array.from({ length: 200 }, (_, index) => ({ index, cookies: new Map(), active: false }));
    const started = performance.now();
    const end = started + duration;
    const request = async (client, path, body, method = 'GET') => {
      const group = path === '/api/v1/events' && method === 'POST' ? 'publish' : method === 'GET' ? 'read' : 'write';
      const before = performance.now();
      const route = `${method} ${path.split('?')[0].replace(/[0-9a-f-]{36}/g, ':id')}`;
      total += 1;
      try {
        const moderator = path.startsWith('/api/v1/admin/');
        const cookie = moderator ? `${config.sessionCookieName}=${await jwt.createAccessToken(tokens.hashSessionToken(session), signingKey, moderationOrigin)}`
          : [...client.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
        const response = await fetchWithHost(`${origin}${path}`, { method, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(group === 'publish' ? 15000 : 8000)]),
          headers: { cookie, origin: moderator ? moderationOrigin : origin, host: moderator ? new URL(moderationOrigin).host : new URL(origin).host,
            'x-forwarded-for': shared ? '198.51.100.1' : `198.51.100.${client.index + 1}`,
            ...(body ? { 'content-type': 'application/json' } : {}), ...(group === 'publish' ? { 'idempotency-key': randomUUID() } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}) });
        for (const entry of response.headers.getSetCookie()) {
          const [pair] = entry.split(';');
          const position = pair.indexOf('=');
          client.cookies.set(pair.slice(0, position), pair.slice(position + 1));
        }
        const result = await response.json();
        const outcome = `${group}:${response.status}:${typeof result?.error?.code === 'string' ? result.error.code : 'response'}`;
        statuses[outcome] = (statuses[outcome] ?? 0) + 1;
        if (!response.ok) failures += 1;
        return response.ok;
      } catch { if (!stop.signal.aborted) failures += 1; return false; }
      finally {
        const elapsed = performance.now() - before;
        groups[group].push(elapsed);
        (routes[route] ??= []).push(elapsed);
      }
    };
    if (!await request(clients[0], '/api/v1/admin/auth/session')) throw new Error('Synthetic moderator session is invalid');
    await Promise.all(clients.map((client) => request(client, '/api/v1/localities')));
    const tabs = clients.flatMap((client) => loadViewPairs[client.index].map((view) => ({ client, map: view === 'map', connected: false, dirty: false, lastRead: started })));
    for (const tab of tabs) {
      const read = () => {
        tab.lastRead = performance.now();
        const delta = tab.client.index * 0.00001;
        const bbox = [location.longitude - 0.02 + delta, location.latitude - 0.02, location.longitude + 0.02 + delta, location.latitude + 0.02].join(',');
        return request(tab.client, tab.map ? `/api/v1/heatmap?bbox=${bbox}&zoom=12&hours=24` : `/api/v1/events?bbox=${bbox}&hours=24&limit=20`);
      };
      workers.push((async () => {
        const ramp = duration === 4800000 ? 600000 : Math.min(10000, duration / 4);
        await delay(tab.client.index * ramp / 200);
        if (!tab.client.active) { tab.client.active = true; ready += 1; }
        await read();
        const refresh = setInterval(() => {
          if (tab.dirty) {
            tab.dirty = false;
            workers.push(read());
            if (duration === 4800000 && performance.now() - started >= 4200000) workers.push(read());
          }
        }, 2000);
        timers.push(refresh);
        timers.push(setInterval(() => { if (!tab.connected) workers.push(read()); }, 30000));
        try {
          const response = await nativeFetch(`${origin}/api/v1/stream`, { signal: stop.signal,
            headers: { 'x-forwarded-for': shared ? '198.51.100.1' : `198.51.100.${tab.client.index + 1}` } });
          if (!response.ok) { failures += 1; return; }
          tab.connected = true;
          opened += 1;
          const decoder = new TextDecoder();
          let pending = '';
          for await (const chunk of response.body) {
            pending += decoder.decode(chunk, { stream: true });
            const frames = pending.split('\n\n');
            pending = frames.pop() ?? '';
            for (const frame of frames) {
              if (frame.includes('event: ') && (!tab.map || !frame.includes('event.vote_summary_changed'))) tab.dirty = true;
            }
          }
        } catch { if (!stop.signal.aborted) failures += 1; }
        finally { tab.connected = false; }
      })());
    }
    let actor = 0;
    let hidden = false;
    const operation = (period, run) => {
      const timer = setInterval(() => {
        if (ready) workers.push(run(clients[actor++ % ready]));
      }, period);
      timers.push(timer);
    };
    operation(12000, (client) => request(client, '/api/v1/events', { title: `SIMULACIÓN: publicación ${actor}`, category: 'flooding', location, challengeToken: 'synthetic-load' }, 'POST'));
    operation(3000, (client) => request(client, `/api/v1/events/${ids[actor % ids.length]}/vote`, { value: 'up' }, 'PUT'));
    operation(12000, (client) => request(client, `/api/v1/events/${ids[(actor + 50) % ids.length]}/reports`, { reason: 'duplicate' }, 'POST'));
    operation(30000, async (client) => {
      if (!await request(client, '/api/v1/admin/queue?limit=20')) return;
      hidden = !hidden;
      await request(client, `/api/v1/admin/events/${moderationTarget}/moderation`, { action: hidden ? 'hide' : 'restore', reasonCode: hidden ? 'inappropriate' : 'new_evidence' }, 'POST');
    });
    while (performance.now() < end) {
      await delay(Math.min(30000, Math.max(1, end - performance.now())));
      console.log(`Load progress: ${Math.round((performance.now() - started) / 1000)}s, ${opened} streams, ${total} requests, ${failures} failures`);
    }
    for (const timer of timers) clearInterval(timer);
    stop.abort();
    await Promise.allSettled(workers);
    const sql = [...sqlTimings].map(([sample, times]) => ({ sample, count: times.length,
      total: times.reduce((sum, value) => sum + value, 0), max: times.reduce((max, value) => Math.max(max, value), 0) })).sort((a, b) => b.total - a.total).slice(0, 12);
    const plans = [];
    if (explainCases.size) {
      await admin.query(`SET search_path="${schema}",public`);
      await admin.query("SET statement_timeout='7500ms'");
      const outline = (node) => ({ type: node['Node Type'], relation: node['Relation Name'], rows: node['Actual Rows'],
        loops: node['Actual Loops'], milliseconds: node['Actual Total Time'], cost: node['Total Cost'], children: node.Plans?.map(outline) });
      for (const [sample, entry] of explainCases) {
        for (const disabled of entry.jitDisabled ? [true] : [false, true]) {
          try {
            await admin.query(`SET jit=${disabled ? 'off' : 'on'}`);
            const plan = (await admin.query(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${entry.text}`, entry.values)).rows[0]['QUERY PLAN'][0];
            plans.push({ sample, jitDisabled: disabled, executionMs: plan['Execution Time'], planningMs: plan['Planning Time'], jit: plan.JIT, tree: outline(plan.Plan) });
          } catch (error) { plans.push({ sample, failed: typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code) ? error.code : 'UNKNOWN' }); }
        }
      }
    }
    const result = { ...summarizeLoad(groups, failures, total, opened, duration, statuses, routes), corpus, statuses, sql, plans, ipMode: shared ? 'shared' : 'distributed' };
    console.log(JSON.stringify(result));
    if (process.env.LOAD_REPORT_PATH) await writeFile(process.env.LOAD_REPORT_PATH, JSON.stringify(result, null, 2), { flag: 'wx' });
    if (!result.passed) process.exitCode = 1;
  } finally {
    for (const timer of timers) clearInterval(timer);
    stop.abort();
    await Promise.allSettled(workers);
    globalThis.fetch = nativeFetch;
    await server?.close();
    await pool?.end();
    try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await admin.end(); }
  }
}

if (import.meta.main) await runLoad().catch((error) => {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code) ? error.code : 'UNKNOWN';
  console.error(`Load evaluation failed (${code}); inspect isolated QA configuration.`);
  process.exitCode = 1;
});
