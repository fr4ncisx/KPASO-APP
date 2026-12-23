import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assertPortAvailable, launch, prepareNodeModuleMountpoints, runLocalStartupSequence, runStartupSequence, waitForReady } from './dev-all.js';

function createOperations({ failAt } = {}) {
  const calls = [];
  const operations = {
    calls,
    async runCommand(name) {
      calls.push(`run:${name}`);
      if (failAt === `run:${name}`) throw new Error(`failed:${name}`);
    },
    async assertPortAvailable(port, label) {
      calls.push(`port:${port}:${label}`);
      if (failAt === `port:${label}`) throw new Error(`occupied:${label}`);
    },
    async prepareNodeModuleMountpoints() {
      calls.push('mountpoints');
    },
  };

  return operations;
}

test('starts the Compose stack only after ports and dependency state are prepared', async () => {
  const operations = createOperations();

  await runStartupSequence(operations);

  assert.deepEqual(operations.calls, [
    'port:3001:API',
    'port:5174:web',
    'mountpoints',
    'run:dependencies',
    'run:services',
  ]);
});

test('does not start the Compose stack when dependency preparation fails', async () => {
  const operations = createOperations({ failAt: 'run:dependencies' });

  await assert.rejects(runStartupSequence(operations), /failed:dependencies/);

  assert.deepEqual(operations.calls, ['port:3001:API', 'port:5174:web', 'mountpoints', 'run:dependencies']);
});

test('does not start services when a required port is occupied', async () => {
  const operations = createOperations({ failAt: 'port:web' });

  await assert.rejects(runStartupSequence(operations), /occupied:web/);

  assert.deepEqual(operations.calls, ['port:3001:API', 'port:5174:web']);
});

test('launches Bun commands through the Windows command shim', async () => {
  const processHandle = launch('bun', ['--version'], process.cwd(), false);
  const result = await processHandle.done;

  assert.equal(result.code, 0, result.error?.message);
});

test('reports a Compose readiness failure without advancing to another stage', async () => {
  const operations = createOperations({ failAt: 'run:services' });

  await assert.rejects(runStartupSequence(operations), /failed:services/);

  assert.deepEqual(operations.calls.slice(-2), ['run:dependencies', 'run:services']);
});

test('rejects a port already in use', async (context) => {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  context.after(() => new Promise((resolve, reject) => {
    listener.close((error) => error ? reject(error) : resolve());
  }));

  await assert.rejects(assertPortAvailable(listener.address().port, 'web'), /no puede reservar 127\.0\.0\.1:/);
});

test('creates dependency volume mountpoints for a clean checkout', async (context) => {
  const rootDirectory = await mkdtemp(join(tmpdir(), 'kpaso-compose-'));
  context.after(() => rm(rootDirectory, { recursive: true, force: true }));

  await prepareNodeModuleMountpoints(rootDirectory);

  for (const path of ['node_modules', 'apps/api/node_modules', 'apps/web/node_modules']) {
    assert.equal((await stat(join(rootDirectory, path))).isDirectory(), true);
  }
});

test('starts local API and web only after infrastructure and migrations are ready', async () => {
  const calls = [];
  const operations = {
    async assertPortAvailable(port, label) {
      calls.push(`port:${port}:${label}`);
    },
    async runCommand(name) {
      calls.push(`run:${name}`);
    },
    async startLocalService(name) {
      calls.push(`start:${name}`);
      return { name };
    },
    async waitForReady(name) {
      calls.push(`ready:${name}`);
    },
  };

  await runLocalStartupSequence(operations);

  assert.deepEqual(calls, [
    'port:3001:API',
    'port:5174:web',
    'run:localDependencies',
    'run:localInfrastructure',
    'run:localMigrations',
    'run:localCoverageImport',
    'run:localNeighborhoodImport',
    'start:api',
    'ready:api',
    'start:web',
    'ready:web',
  ]);
});

test('does not start the local web app when the API is not ready', async () => {
  const calls = [];
  const operations = {
    async assertPortAvailable() {},
    async runCommand() {},
    async startLocalService(name) {
      calls.push(`start:${name}`);
      return { name };
    },
    async waitForReady(name) {
      calls.push(`ready:${name}`);
      if (name === 'api') throw new Error('API is unavailable');
    },
  };

  await assert.rejects(runLocalStartupSequence(operations), /API is unavailable/);

  assert.deepEqual(calls, ['start:api', 'ready:api']);
});

test('does not install or start local services when an app port is occupied', async () => {
  const calls = [];
  const operations = {
    async assertPortAvailable(port, label) {
      calls.push(`port:${port}:${label}`);
      if (label === 'API') throw new Error('occupied:API');
    },
    async runCommand(name) {
      calls.push(`run:${name}`);
    },
    async startLocalService(name) {
      calls.push(`start:${name}`);
      return { name };
    },
    async waitForReady(name) {
      calls.push(`ready:${name}`);
    },
  };

  await assert.rejects(runLocalStartupSequence(operations), /occupied:API/);

  assert.deepEqual(calls, ['port:3001:API']);
});

test('waits until a local service responds successfully', async () => {
  let attempts = 0;

  await waitForReady({ result: null }, 'http://127.0.0.1/', 'web', new AbortController().signal, 1_000, async () => ({
    status: ++attempts === 1 ? 503 : 200,
  }));

  assert.equal(attempts, 2);
});
