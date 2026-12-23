import { expect, it, vi } from 'vitest';

const constructed = vi.hoisted(() => vi.fn());
vi.mock('pg', () => ({ Pool: class { constructor(options: unknown) { constructed(options); } } }));
import { createApplicationPool } from './application-pool.ts';

it('bounds database acquisition, execution and lock waits independently from migrations', () => {
  createApplicationPool({ options: '-c search_path=fixture,public' });
  expect(constructed).toHaveBeenCalledWith(expect.objectContaining({
    max: 20, connectionTimeoutMillis: 1000, statement_timeout: 2000, lock_timeout: 500,
    options: '-c search_path=fixture,public -c jit=off',
  }));
});
