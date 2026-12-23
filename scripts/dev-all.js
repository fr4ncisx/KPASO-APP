import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const rootDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dependencyMountpoints = ['node_modules', 'apps/api/node_modules', 'apps/web/node_modules'];
const composeArgs = ['compose', '--env-file', '.env.example'];
const localApiEnvironment = { API_HOST: '127.0.0.1', PGHOST: '127.0.0.1', PGPORT: '54329' };
const localEnvArgs = [
  `--env-file=${resolve(rootDirectory, '.env.example')}`,
  ...(existsSync(resolve(rootDirectory, '.env')) ? [`--env-file=${resolve(rootDirectory, '.env')}`] : []),
];
const processes = new Set();
const commandSpecs = {
  dependencies: {
    command: 'docker',
    args: [...composeArgs, 'rm', '--force', '--stop', 'dependencies'],
    cwd: rootDirectory,
  },
  services: {
    command: 'docker',
    args: [...composeArgs, 'up', '--detach', '--wait', '--wait-timeout', '180', 'database', 'api', 'web'],
    cwd: rootDirectory,
  },
  localDependencies: {
    command: 'bun',
    args: ['install', '--frozen-lockfile'],
    cwd: rootDirectory,
  },
  localInfrastructure: {
    command: 'docker',
    args: [...composeArgs, 'up', '--detach', '--wait', '--wait-timeout', '180', 'database'],
    cwd: rootDirectory,
  },
  localMigrations: {
    command: 'node',
    args: [...localEnvArgs, 'apps/api/src/database/migrate.ts'],
    cwd: rootDirectory,
    environment: localApiEnvironment,
  },
  localCoverageImport: {
    command: 'node',
    args: [...localEnvArgs, 'apps/api/src/features/coverage-data/import.ts'],
    cwd: rootDirectory,
    environment: localApiEnvironment,
  },
  localNeighborhoodImport: {
    command: 'node',
    args: [...localEnvArgs, 'apps/api/src/features/neighborhood-data/import.ts'],
    cwd: rootDirectory,
    environment: localApiEnvironment,
  },
  localApi: {
    command: 'node',
    args: [...localEnvArgs, '--watch', 'apps/api/src/main.ts'],
    cwd: rootDirectory,
    environment: localApiEnvironment,
  },
  localWeb: {
    command: 'bun',
    args: ['run', '--filter', '@kpaso/web', 'dev'],
    cwd: rootDirectory,
    environment: { API_PROXY_TARGET: 'http://127.0.0.1:3001' },
  },
  logs: {
    command: 'docker',
    args: [...composeArgs, 'logs', '--follow', 'api', 'web'],
    cwd: rootDirectory,
  },
  stop: {
    command: 'docker',
    args: [...composeArgs, 'stop', 'api', 'web'],
    cwd: rootDirectory,
  },
};

export async function runStartupSequence(operations) {
  await operations.assertPortAvailable(3001, 'API');
  await operations.assertPortAvailable(5174, 'web');
  await operations.prepareNodeModuleMountpoints();
  await operations.runCommand('dependencies');
  await operations.runCommand('services');
}

export async function runLocalStartupSequence(operations) {
  await operations.assertPortAvailable(3001, 'API');
  await operations.assertPortAvailable(5174, 'web');
  await operations.runCommand('localDependencies');
  await operations.runCommand('localInfrastructure');
  await operations.runCommand('localMigrations');
  await operations.runCommand('localCoverageImport');
  await operations.runCommand('localNeighborhoodImport');
  const api = await operations.startLocalService('api');
  await operations.waitForReady('api', api);
  const web = await operations.startLocalService('web');
  await operations.waitForReady('web', web);
}

export async function waitForReady(processHandle, url, label, signal, timeoutMs = 90_000, fetcher = fetch) {
  const deadline = Date.now() + timeoutMs;
  let lastFailure;

  while (!signal.aborted && Date.now() < deadline) {
    if (processHandle.result) throw new Error(describeExit(label, processHandle.result));

    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return;
      lastFailure = `HTTP ${response.status}`;
    } catch (error) {
      lastFailure = error instanceof Error ? error.name : 'network error';
    }

    await delay(250);
  }

  if (signal.aborted) throw new Error('Arranque interrumpido.');
  throw new Error(`${label} no respondió 200 en ${url}${lastFailure ? ` (${lastFailure})` : ''}.`);
}

export async function prepareNodeModuleMountpoints(root = rootDirectory) {
  await Promise.all(dependencyMountpoints.map((path) => mkdir(join(root, path), { recursive: true })));
}

export async function assertPortAvailable(port, label) {
  const listener = createServer();
  try {
    await new Promise((resolveListen, rejectListen) => {
      listener.once('error', rejectListen);
      listener.listen(port, '127.0.0.1', resolveListen);
    });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : 'error';
    throw new Error(`${label} no puede reservar 127.0.0.1:${port} (${code}). Liberá el puerto y volvé a intentarlo.`, { cause: error });
  }

  await new Promise((resolveClose, rejectClose) => {
    listener.close((error) => error ? rejectClose(error) : resolveClose());
  });
}

export function launch(command, args, cwd, detached = process.platform !== 'win32', environment = process.env) {
  const usesWindowsBunShim = process.platform === 'win32' && command === 'bun';
  const child = spawn(
    usesWindowsBunShim ? process.env.ComSpec ?? 'cmd.exe' : command,
    usesWindowsBunShim ? ['/d', '/s', '/c', command, ...args] : args,
    {
      cwd,
      detached,
      env: environment,
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  const processHandle = { child, result: null, done: null };
  processHandle.done = new Promise((resolveResult) => {
    child.once('error', (error) => {
      processHandle.result = { error };
      resolveResult(processHandle.result);
    });
    child.once('exit', (code, signal) => {
      processHandle.result = { code, signal };
      resolveResult(processHandle.result);
    });
  });
  processes.add(processHandle);
  void processHandle.done.then(() => processes.delete(processHandle));
  return processHandle;
}

function describeExit(label, result) {
  if (result.error) return `${label} no pudo iniciarse: ${result.error.message}`;
  return `${label} terminó inesperadamente (código ${result.code ?? result.signal}).`;
}

async function runCommand(name, signal) {
  const spec = commandSpecs[name];
  const processHandle = launch(spec.command, spec.args, spec.cwd, false, { ...process.env, ...spec.environment });
  const stopOnAbort = () => void stopProcess(processHandle);
  signal.addEventListener('abort', stopOnAbort, { once: true });
  const result = await processHandle.done;
  signal.removeEventListener('abort', stopOnAbort);

  if (signal.aborted) throw new Error('Arranque interrumpido.');
  if (result.error) throw new Error(`${name}: ${result.error.message}`);
  if (result.code !== 0) throw new Error(`${name} falló con código ${result.code ?? result.signal}.`);
}

function stopTaskTree(processHandle) {
  return new Promise((resolveStop) => {
    if (!processHandle.child.pid) return resolveStop();
    const taskkill = spawn('taskkill', ['/PID', String(processHandle.child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    taskkill.once('error', resolveStop);
    taskkill.once('exit', resolveStop);
  });
}

async function stopProcess(processHandle) {
  if (processHandle.result || !processHandle.child.pid) return;

  if (process.platform === 'win32') {
    await stopTaskTree(processHandle);
  } else {
    try {
      process.kill(-processHandle.child.pid, 'SIGTERM');
    } catch {
      processHandle.child.kill('SIGTERM');
    }
  }

  const exited = await Promise.race([processHandle.done.then(() => true), delay(5_000).then(() => false)]);
  if (exited) return;

  if (process.platform === 'win32') {
    processHandle.child.kill();
    return;
  }

  try {
    process.kill(-processHandle.child.pid, 'SIGKILL');
  } catch {
    processHandle.child.kill('SIGKILL');
  }
}

async function main() {
  const localMode = process.argv.includes('--local');
  const controller = new AbortController();
  let resolveInterrupted;
  let servicesMayBeRunning = false;
  const localProcesses = new Map();
  const interrupted = new Promise((resolveInterruptedSignal) => {
    resolveInterrupted = resolveInterruptedSignal;
  });
  const onSignal = () => {
    controller.abort();
    resolveInterrupted();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const operations = {
      runCommand: (name) => {
        if (name === 'services' || name === 'localInfrastructure') servicesMayBeRunning = true;
        return runCommand(name, controller.signal);
      },
      assertPortAvailable,
      prepareNodeModuleMountpoints,
      startLocalService: (name) => {
        const spec = commandSpecs[name === 'api' ? 'localApi' : 'localWeb'];
        const processHandle = launch(spec.command, spec.args, spec.cwd, false, { ...process.env, ...spec.environment });
        localProcesses.set(name, processHandle);
        return processHandle;
      },
      waitForReady: (name, processHandle) => waitForReady(
        processHandle,
        name === 'api' ? 'http://127.0.0.1:3001/api/ready' : 'http://127.0.0.1:5174/',
        name === 'api' ? 'API' : 'web',
        controller.signal,
      ),
    };

    if (localMode) {
      await runLocalStartupSequence(operations);
      console.log('KPASÓ local está disponible en http://127.0.0.1:5174/. Detené API y web con Ctrl+C.');
      const completed = await Promise.race([
        ...[...localProcesses.entries()].map(async ([name, processHandle]) => ({ name, result: await processHandle.done })),
        interrupted.then(() => null),
      ]);
      if (completed) throw new Error(describeExit(`El proceso ${completed.name}`, completed.result));
    } else {
      await runStartupSequence(operations);
      console.log('KPASÓ está disponible en http://127.0.0.1:5174/. Detené API y web con Ctrl+C.');
      const logs = launch(commandSpecs.logs.command, commandSpecs.logs.args, commandSpecs.logs.cwd, false);
      const result = await Promise.race([logs.done, interrupted.then(() => null)]);
      if (result) throw new Error(describeExit('La salida de Compose', result));
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      console.error(error instanceof Error ? error.message : 'El entorno local no pudo iniciarse.');
      process.exitCode = 1;
    }
  } finally {
    controller.abort();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await Promise.all([...processes].map(stopProcess));
    if (servicesMayBeRunning && !localMode) {
      try {
        await runCommand('stop', new AbortController().signal);
      } catch (error) {
        console.error(error instanceof Error ? `No se pudieron detener los servicios: ${error.message}` : 'No se pudieron detener los servicios.');
        process.exitCode = 1;
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main();
}
