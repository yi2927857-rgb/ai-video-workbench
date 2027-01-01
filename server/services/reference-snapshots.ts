import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { dataDirectory } from './data-directory.ts';
import type { TaskReferenceManifestEntry } from '../../src/types/tasks.ts';

const root = path.join(dataDirectory(), 'task-reference-files');
const MAX_BYTES = 250 * 1024 * 1024;
// No SVG/HTML or arbitrary MIME types on an authenticated, same-origin endpoint.
const mediaTypes = new Set([
  'image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/avif',
  'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/webm',
  'video/mp4', 'video/webm', 'video/quicktime', 'video/mpeg', 'video/x-matroska',
]);
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function blobPath(ownerId: string, hash: string): string {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid reference snapshot hash');
  return path.join(root, createHash('sha256').update(ownerId).digest('hex'), `${hash}.blob`);
}

/** Return verified bytes, not a mutable filename that could be swapped after validation. */
export async function readReferenceSnapshot(ownerId: string, reference: TaskReferenceManifestEntry): Promise<Buffer> {
  if (reference.snapshot?.status !== 'ready' || !reference.mime || !mediaTypes.has(reference.mime)
    || !reference.mime.startsWith(`${reference.kind}/`)) throw new Error('Reference snapshot unavailable');
  const file = blobPath(ownerId, reference.snapshot.hash);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES || stat.size !== reference.byteLength) throw new Error('Reference snapshot size mismatch');
  const bytes = await fs.readFile(file);
  if (bytes.length !== reference.byteLength || digest(bytes) !== reference.snapshot.hash) throw new Error('Reference snapshot integrity check failed');
  return bytes;
}

async function saveBlob(ownerId: string, bytes: Buffer, reference: TaskReferenceManifestEntry): Promise<void> {
  if (reference.snapshot?.status !== 'ready') throw new Error('Missing snapshot hash');
  const file = blobPath(ownerId, reference.snapshot.hash);
  await fs.mkdir(path.dirname(file), { recursive: true });
  try { await readReferenceSnapshot(ownerId, reference); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  // Publish only a fully written and verified file. link() never overwrites an
  // existing blob, including a corrupt one; competing submissions deduplicate.
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    if (digest(await fs.readFile(temporary)) !== reference.snapshot.hash) throw new Error('Reference snapshot write check failed');
    try { await fs.link(temporary, file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await readReferenceSnapshot(ownerId, reference);
  } finally { await fs.rm(temporary, { force: true }); }
}

/** Copies only the actual inline request bytes, never a later canvas lookup.
 * Local/remote URLs remain explicitly unbacked: no arbitrary URL fetches,
 * private signed URL persistence, filesystem paths, or SSRF surface. */
export async function captureReferenceSnapshots(
  ownerId: string, body: Record<string, unknown>, manifest: TaskReferenceManifestEntry[],
): Promise<TaskReferenceManifestEntry[]> {
  const rows = structuredClone(manifest);
  let total = 0;
  for (const row of rows) {
    delete row.snapshot;
    if (row.source !== 'inline') {
      row.snapshot = { status: 'unavailable', reason: row.source === 'remote' ? 'remote-not-fetched' : 'unsupported-source' };
      continue;
    }
    const bucket = row.kind === 'image' ? 'images' : row.kind === 'audio' ? 'audios' : 'videos';
    const values = Array.isArray(body[bucket]) ? body[bucket] as unknown[] : [];
    const value = values[row.index - 1];
    const input = typeof value === 'string' ? value : value && typeof value === 'object' ? (value as Record<string, unknown>).dataUrl : undefined;
    const inline = typeof input === 'string' ? /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]*)$/i.exec(input) : null;
    if (!inline) { row.snapshot = { status: 'unavailable', reason: 'invalid-inline' }; continue; }
    const mime = inline[1].toLowerCase();
    if (!mediaTypes.has(mime) || !mime.startsWith(`${row.kind}/`)) { row.snapshot = { status: 'unavailable', reason: 'unsupported-media' }; continue; }
    const encoded = inline[2].replace(/\s/g, '');
    if (encoded.length > Math.ceil(MAX_BYTES / 3) * 4) throw new Error('Reference snapshots exceed 250 MiB');
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.toString('base64') !== encoded) { row.snapshot = { status: 'unavailable', reason: 'invalid-inline' }; continue; }
    total += bytes.length;
    if (total > MAX_BYTES) throw new Error('Reference snapshots exceed 250 MiB');
    const hash = digest(bytes);
    if (row.contentHash !== hash || row.mime !== mime || row.byteLength !== bytes.length) throw new Error('Reference manifest no longer matches submitted bytes');
    row.snapshot = { status: 'ready', hash };
    await saveBlob(ownerId, bytes, row);
  }
  return rows;
}
