/**
 * Development only (npm run dev): keeps the open scan and project across page reloads,
 * so code changes can be tested without loading the scan and project again.
 * The scan files are copied into the browser's IndexedDB; the project state goes to localStorage.
 * Not used in the built app.
 */

const DB_NAME = 'track-profile-dev';
const STORE = 'session';
const SCAN_KEY = 'scan';
const STATE_KEY = 'track-profile-dev-session';

export const devSessionEnabled = import.meta.env.DEV && typeof indexedDB !== 'undefined';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function saveDevScan(files: File[]): Promise<void> {
  if (!devSessionEnabled) return;
  try {
    await transact('readwrite', (store) => store.put(files, SCAN_KEY));
    localStorage.removeItem(STATE_KEY);
  } catch (error) { console.warn('[dev] Scan could not be kept for reloads', error); }
}

export async function loadDevScan(): Promise<File[] | null> {
  if (!devSessionEnabled) return null;
  try { return (await transact<File[] | undefined>('readonly', (store) => store.get(SCAN_KEY))) ?? null; } catch { return null; }
}

export function saveDevState(state: unknown): void {
  if (!devSessionEnabled) return;
  try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (error) { console.warn('[dev] Project could not be kept for reloads', error); }
}

export function loadDevState(): unknown {
  if (!devSessionEnabled) return null;
  try { return JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null'); } catch { return null; }
}
