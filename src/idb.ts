// One IndexedDB database holds the large local data (media files, Bibles) so
// every window on this origin (control, audience, stage) can read it without
// sending it between windows.

const DB_NAME = 'lumen-media';
const VERSION = 2;
export type StoreName = 'blobs' | 'bibles';

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      for (const name of ['blobs', 'bibles'] as const) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
      }
    };
    req.onsuccess = () => {
      // Let a newer window upgrade the schema instead of blocking it.
      req.result.onversionchange = () => {
        req.result.close();
        dbPromise = null;
      };
      resolve(req.result);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

/**
 * Runs one request. A change is done only once its transaction has committed: a write can still
 * fail then (a full disk is reported as the transaction aborts), after the request said success.
 */
export function idbRequest<T>(store: StoreName, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(store, mode);
        const req = run(tx.objectStore(store));
        req.onerror = () => reject(req.error);
        if (mode === 'readonly') {
          req.onsuccess = () => resolve(req.result);
          return;
        }
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = () => reject(tx.error ?? req.error ?? new Error('The change couldn’t be saved.'));
      }),
  );
}
