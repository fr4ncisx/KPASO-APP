import { expect, it, vi } from 'vitest';
import { loadSecretFiles } from './secret-files.ts';

it('loads only explicitly configured secret files without exposing values in errors', () => {
  const read = vi.fn(() => 'synthetic-password\n');
  expect(loadSecretFiles({ PGPASSWORD_FILE: '/run/secrets/database' }, read)).toEqual({ PGPASSWORD: 'synthetic-password' });
  expect(read).toHaveBeenCalledWith('/run/secrets/database', 'utf8');
  expect(() => loadSecretFiles({ PGPASSWORD: 'synthetic', PGPASSWORD_FILE: '/run/secrets/database' }, read)).toThrow('Conflicting secret configuration');
  expect(() => loadSecretFiles({ PGPASSWORD_FILE: '/run/secrets/database' }, () => { throw new Error('sensitive path'); })).toThrow('Secret file is unavailable');
  expect(() => loadSecretFiles({ PGPASSWORD_FILE: '/run/secrets/database' }, () => '')).toThrow('Secret file is empty or oversized');
});
