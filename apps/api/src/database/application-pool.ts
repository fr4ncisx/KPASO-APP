import { Pool, type PoolConfig } from 'pg';
import type { PoolClient } from 'pg';
import { requestBudget } from '../request-budget.ts';

type ConnectCallback = (error: Error | undefined, client: PoolClient | undefined, release: (error?: Error | boolean) => void) => void;

class ApplicationPool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    const budget = requestBudget.getStore();
    const checkout = (complete: ConnectCallback) => {
      if (budget?.expired) { complete(new Error('Request budget expired'), undefined, () => {}); return; }
      super.connect((error, client) => {
        if (error || !client) { complete(error ?? new Error('Database checkout failed'), undefined, () => {}); return; }
        const originalRelease = client.release.bind(client);
        let released = false;
        const cancel = () => client.release(new Error('Request budget expired'));
        client.release = (reason?: Error | boolean) => {
          if (released) return;
          released = true;
          budget?.cancel.delete(cancel);
          originalRelease(reason);
        };
        if (budget?.expired) { cancel(); complete(new Error('Request budget expired'), undefined, () => {}); return; }
        budget?.cancel.add(cancel);
        complete(undefined, client, client.release);
      });
    };
    if (callback) { checkout(callback); return; }
    return new Promise((resolve, reject) => checkout((error, client) => {
      if (error || !client) reject(error ?? new Error('Database checkout failed'));
      else resolve(client);
    }));
  }
}

export function createApplicationPool(options: PoolConfig = {}) {
  return new ApplicationPool({
    ...options,
    options: `${options.options ?? process.env.PGOPTIONS ?? ''} -c jit=off`.trim(),
    max: 20,
    connectionTimeoutMillis: 1000,
    statement_timeout: 2000,
    lock_timeout: 500,
  });
}
