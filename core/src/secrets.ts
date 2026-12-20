export interface Secrets { get(key: string): string | undefined; set(key: string, value: string): void; delete(key: string): void }

// Memory only: nothing here is ever written to disk.
export function createSecrets(initial: Record<string, string>): Secrets {
  const values = new Map(Object.entries(initial));
  return {
    get: (key) => values.get(key),
    set: (key, value) => { values.set(key, value); },
    delete: (key) => { values.delete(key); },
  };
}
