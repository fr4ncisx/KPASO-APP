import { readFileSync } from 'node:fs';

const names = ['PGPASSWORD', 'POSTGRES_PASSWORD', 'MIGRATOR_PASSWORD', 'RUNTIME_PASSWORD', 'BACKUP_PASSWORD', 'OIDC_CLIENT_SECRET', 'AUTH_SIGNING_KEY', 'OPERATIONS_METRICS_TOKEN', 'TURNSTILE_SECRET_KEY', 'GEMINI_API_KEY'] as const;

export function loadSecretFiles(environment: Readonly<Record<string, string | undefined>>, read: (path: string, encoding: 'utf8') => string = readFileSync) {
  const values: Record<string, string> = {};
  for (const name of names) {
    const path = environment[`${name}_FILE`];
    if (!path) continue;
    if (environment[name]) throw new Error('Conflicting secret configuration');
    let value: string;
    try { value = read(path, 'utf8').replace(/\r?\n$/, ''); }
    catch { throw new Error('Secret file is unavailable'); }
    if (!value.trim() || Buffer.byteLength(value) > 32768) throw new Error('Secret file is empty or oversized');
    values[name] = value;
  }
  return values;
}
