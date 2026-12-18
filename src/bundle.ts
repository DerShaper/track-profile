/**
 * Project bundles: one ZIP file (extension .trackprofile) that holds `project.json`
 * and the scan files under `scan/`, so a project can be reopened without selecting the scan again.
 */
import { Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate, ZipPassThrough, strFromU8, strToU8 } from 'fflate';

export const BUNDLE_EXTENSION = '.trackprofile';
const PROJECT_ENTRY = 'project.json';
const SCAN_DIR = 'scan/';

type OnProgress = (fraction: number) => Promise<void> | void;

/** True if the file starts like a ZIP archive. */
export async function isBundle(file: File): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
}

async function streamFile(file: File, onChunk: (chunk: Uint8Array) => void): Promise<void> {
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    onChunk(value);
  }
}

/** Write the project and its scan files into one ZIP (scan files stored uncompressed). */
export async function writeBundle(project: unknown, files: File[], onProgress?: OnProgress): Promise<Blob> {
  const parts: BlobPart[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) { failure = error; return; }
    parts.push(chunk.slice());
  });
  const json = new ZipDeflate(PROJECT_ENTRY, { level: 6 });
  zip.add(json);
  json.push(strToU8(JSON.stringify(project, null, 2)), true);
  const total = files.reduce((sum, file) => sum + file.size, 0) || 1;
  let written = 0;
  for (const file of files) {
    const entry = new ZipPassThrough(SCAN_DIR + file.name);
    entry.mtime = file.lastModified || Date.now();
    zip.add(entry);
    await streamFile(file, (chunk) => { entry.push(chunk); written += chunk.length; });
    entry.push(new Uint8Array(0), true);
    await onProgress?.(written / total);
    if (failure) throw failure;
  }
  zip.end();
  if (failure) throw failure;
  return new Blob(parts, { type: 'application/zip' });
}

/** Read a project bundle: the parsed project.json and the scan files. */
export async function readBundle(file: File, onProgress?: OnProgress): Promise<{ project: unknown; files: File[] }> {
  const entries = new Map<string, Uint8Array[]>();
  const pending: Promise<void>[] = [];
  let failure: Error | null = null;
  const unzip = new Unzip((entry) => {
    const name = entry.name;
    if (name !== PROJECT_ENTRY && !(name.startsWith(SCAN_DIR) && name.length > SCAN_DIR.length && !name.endsWith('/'))) return;
    const chunks: Uint8Array[] = [];
    entries.set(name, chunks);
    pending.push(new Promise<void>((resolve) => {
      entry.ondata = (error, chunk, final) => {
        if (error) { failure = error; resolve(); return; }
        chunks.push(chunk);
        if (final) resolve();
      };
    }));
    entry.start();
  });
  unzip.register(UnzipPassThrough);
  unzip.register(UnzipInflate);
  let read = 0;
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) { unzip.push(new Uint8Array(0), true); break; }
    unzip.push(value);
    read += value.length;
    await onProgress?.(read / (file.size || 1));
    if (failure) throw failure;
  }
  await Promise.all(pending);
  if (failure) throw failure;
  const json = entries.get(PROJECT_ENTRY);
  if (!json) throw new Error('Die Projektdatei enthält kein project.json.');
  const project: unknown = JSON.parse(strFromU8(concat(json)));
  const modified = (project as { scanModified?: unknown } | null)?.scanModified;
  const files: File[] = [];
  for (const [name, chunks] of entries) {
    if (name === PROJECT_ENTRY) continue;
    files.push(new File(chunks as BlobPart[], name.slice(SCAN_DIR.length).split('/').pop()!, { lastModified: typeof modified === 'number' ? modified : Date.now() }));
  }
  return { project, files };
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}
