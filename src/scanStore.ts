/**
 * Remembers which scan files were opened (File System Access API handles, kept in IndexedDB),
 * so a project can reopen its scan without asking the user to select it again.
 * Only available in Chromium-based browsers; elsewhere every function quietly does nothing.
 */

interface PermissionHandle extends FileSystemFileHandle {
  queryPermission?(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>;
}

interface PickerWindow {
  showOpenFilePicker?(options: {
    multiple?: boolean;
    excludeAcceptAllOption?: boolean;
    types?: { description: string; accept: Record<string, string[]> }[];
  }): Promise<FileSystemFileHandle[]>;
}

const DB_NAME = 'track-profile';
const STORE = 'scan-handles';

export const canPickFiles = typeof (window as PickerWindow).showOpenFilePicker === 'function' && typeof indexedDB !== 'undefined';

/** Ask the user for scan files. Returns null if cancelled. */
export async function pickScanFiles(): Promise<FileSystemFileHandle[] | null> {
  const picker = (window as PickerWindow).showOpenFilePicker;
  if (!picker) return null;
  try {
    return await picker.call(window, {
      multiple: true,
      types: [{
        description: '3D-Scan (GLB, glTF oder OBJ mit zugehörigen Dateien)',
        accept: { 'model/gltf-binary': ['.glb'], 'model/gltf+json': ['.gltf'], 'model/obj': ['.obj'], 'model/mtl': ['.mtl'], 'application/octet-stream': ['.bin', '.ktx2'], 'image/*': ['.png', '.jpg', '.jpeg', '.webp'] },
      }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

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

/** Remember the files of a scan under its content fingerprint. */
export async function rememberScan(fingerprint: string, handles: FileSystemFileHandle[]): Promise<void> {
  if (!canPickFiles || !handles.length) return;
  try { await transact('readwrite', (store) => store.put(handles, fingerprint)); } catch (error) { console.warn('Could not remember scan location', error); }
}

export async function rememberedScan(fingerprint: string): Promise<FileSystemFileHandle[] | null> {
  if (!canPickFiles) return null;
  try { return (await transact<FileSystemFileHandle[] | undefined>('readonly', (store) => store.get(fingerprint))) ?? null; } catch { return null; }
}

/**
 * Read remembered files, asking for read permission if needed (must run soon after a user action).
 * Returns null if permission is refused or a file has moved or been deleted.
 */
export async function readRemembered(handles: FileSystemFileHandle[]): Promise<File[] | null> {
  try {
    for (const handle of handles as PermissionHandle[]) {
      let state = (await handle.queryPermission?.({ mode: 'read' })) ?? 'granted';
      if (state !== 'granted') state = (await handle.requestPermission?.({ mode: 'read' })) ?? 'denied';
      if (state !== 'granted') return null;
    }
    return await Promise.all(handles.map((handle) => handle.getFile()));
  } catch (error) {
    console.warn('Remembered scan could not be read', error);
    return null;
  }
}
