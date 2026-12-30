// A small async key/value store: IndexedDB in the browser, a Map in tests.
// Each signed-in user gets a database of their own, so one person's songs
// never show up for another on a shared device, and signing out deletes it.

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export const dbName = (userId: number) => `tabernacle-offline-u${userId}`;
const STORE = 'kv';

function promised<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function openWithStore(name: string, version?: number): Promise<IDBDatabase> {
  const open = indexedDB.open(name, version);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE);
  };
  return promised(open);
}

export async function openIDB(name: string): Promise<KV> {
  let db = await openWithStore(name);
  if (!db.objectStoreNames.contains(STORE)) {
    // Left without its store somehow (an interrupted delete, say): add it.
    const v = db.version + 1;
    db.close();
    db = await openWithStore(name, v);
  }
  // Another tab deleting this database (sign-out) must not be blocked by us.
  db.onversionchange = () => db.close();
  const run = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) =>
    promised(f(db.transaction(STORE, mode).objectStore(STORE)));
  return {
    get: <T>(key: string) => run('readonly', (s) => s.get(key)) as Promise<T | undefined>,
    put: async (key, value) => {
      // $state proxies can't be cloned into IndexedDB: store plain data.
      await run('readwrite', (s) => s.put(JSON.parse(JSON.stringify(value)), key));
    },
    del: async (key) => {
      await run('readwrite', (s) => s.delete(key));
    },
    keys: async () => (await run('readonly', (s) => s.getAllKeys())).map(String),
  };
}

export function deleteIDB(name: string): Promise<void> {
  return new Promise((res) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => res();
  });
}

/** In-memory store for tests. Values are copied, like IndexedDB does. */
export function memoryKV(): KV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  const copy = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  return {
    data,
    get: async <T>(key: string) => copy(data.get(key)) as T | undefined,
    put: async (key, value) => void data.set(key, copy(value)),
    del: async (key) => void data.delete(key),
    keys: async () => [...data.keys()],
  };
}
