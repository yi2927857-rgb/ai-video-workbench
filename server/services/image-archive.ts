import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(process.cwd(), 'data', 'generated-images');
const MAX_BYTES = 40 * 1024 * 1024;

export interface ImageArchiveEntry {
  id: string;
  taskId: string;
  /** 服务端归档用的上游临时地址，不会从图库接口返回。 */
  remoteUrl: string;
  fileName: string;
  status: 'pending' | 'saving' | 'ready' | 'failed';
  createdAt: string;
  updatedAt: string;
  size?: number;
  mimeType?: string;
  error?: string;
  modelId?: string;
  modelLabel?: string;
  prompt?: string;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  ratio?: string;
  resolution?: string;
  estimatedPoints?: number;
}

export type ImageArchiveMetadata = Pick<ImageArchiveEntry,
  'modelId' | 'modelLabel' | 'prompt' | 'projectId' | 'projectName' | 'nodeId' | 'ratio' | 'resolution' | 'estimatedPoints'>;

const running = new Map<string, Promise<void>>();

function safeOwner(ownerId: string): string {
  return ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'owner';
}

function ownerDirectory(ownerId: string): string { return path.join(ROOT, safeOwner(ownerId)); }
function manifestPath(ownerId: string): string { return path.join(ownerDirectory(ownerId), 'index.json'); }
function archiveId(taskId: string): string { return createHash('sha256').update(taskId).digest('hex').slice(0, 24); }

function readEntries(ownerId: string): ImageArchiveEntry[] {
  try {
    const value = JSON.parse(fs.readFileSync(manifestPath(ownerId), 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

function writeEntries(ownerId: string, entries: ImageArchiveEntry[]): void {
  const filePath = manifestPath(ownerId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(entries, null, 2), 'utf8');
  fs.renameSync(temp, filePath);
}

function patchEntry(ownerId: string, id: string, patch: Partial<ImageArchiveEntry>): ImageArchiveEntry | undefined {
  const entries = readEntries(ownerId);
  const index = entries.findIndex((item) => item.id === id);
  if (index < 0) return undefined;
  entries[index] = { ...entries[index], ...patch, updatedAt: new Date().toISOString() };
  writeEntries(ownerId, entries);
  return entries[index];
}

function extensionFor(mimeType: string): string {
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('avif')) return 'avif';
  return 'png';
}

async function saveEntry(ownerId: string, entry: ImageArchiveEntry): Promise<void> {
  const key = `${safeOwner(ownerId)}:${entry.id}`;
  const active = running.get(key);
  if (active) return active;
  const job = (async () => {
    const directory = ownerDirectory(ownerId);
    let finalPath = path.join(directory, entry.fileName);
    let tempPath = `${finalPath}.part`;
    try {
      await fsp.mkdir(directory, { recursive: true });
      patchEntry(ownerId, entry.id, { status: 'saving', error: undefined });
      let bytes: Buffer;
      let mimeType: string;
      if (entry.remoteUrl.startsWith('data:')) {
        const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]*)$/i.exec(entry.remoteUrl);
        if (!match) throw new Error('图片数据格式无效');
        mimeType = match[1].toLowerCase();
        bytes = Buffer.from(match[2], 'base64');
      } else {
        const response = await fetch(entry.remoteUrl, { signal: AbortSignal.timeout(90_000) });
        if (!response.ok || !response.body) throw new Error(`图片下载失败（HTTP ${response.status}）`);
        mimeType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!mimeType.startsWith('image/')) throw new Error(`上游返回的不是图片（${mimeType || '未知格式'}）`);
        const declared = Number(response.headers.get('content-length') || 0);
        if (declared > MAX_BYTES) throw new Error('图片超过 40MB，已停止自动归档');
        bytes = Buffer.from(await response.arrayBuffer());
      }
      if (!mimeType.startsWith('image/')) throw new Error('上游返回的不是图片');
      if (bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error('图片为空或超过 40MB，已停止自动归档');
      const extension = extensionFor(mimeType);
      if (!entry.fileName.endsWith(`.${extension}`)) {
        const nextName = `${entry.id}.${extension}`;
        const nextPath = path.join(directory, nextName);
        await fsp.rm(tempPath, { force: true });
        finalPath = nextPath;
        tempPath = `${finalPath}.part`;
        patchEntry(ownerId, entry.id, { fileName: nextName });
      }
      await fsp.writeFile(tempPath, bytes);
      await fsp.rename(tempPath, finalPath);
      patchEntry(ownerId, entry.id, { status: 'ready', size: bytes.length, mimeType, remoteUrl: '', error: undefined });
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => undefined);
      patchEntry(ownerId, entry.id, { status: 'failed', error: error instanceof Error ? error.message : '图片自动保存失败' });
    }
  })().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

/** 成功生图幂等登记，下载过程不阻塞生成响应；刷新或重启后可续存。 */
export function queueImageArchive(ownerId: string, taskId: string, remoteUrl: string, metadata: Partial<ImageArchiveMetadata> = {}): ImageArchiveEntry {
  const id = archiveId(taskId);
  const entries = readEntries(ownerId);
  const existing = entries.find((item) => item.id === id);
  if (existing) {
    const refreshed = { ...existing, ...metadata, remoteUrl, status: existing.status === 'ready' ? 'ready' as const : 'pending' as const };
    const next = patchEntry(ownerId, id, refreshed) || refreshed;
    if (next.status !== 'ready' || !fs.existsSync(path.join(ownerDirectory(ownerId), next.fileName))) void saveEntry(ownerId, next);
    return next;
  }
  const now = new Date().toISOString();
  const entry = { id, taskId, remoteUrl, fileName: `${id}.png`, status: 'pending' as const, createdAt: now, updatedAt: now, ...metadata };
  writeEntries(ownerId, [entry, ...entries]);
  void saveEntry(ownerId, entry);
  return entry;
}

export function listImageArchives(ownerId: string): Array<ImageArchiveEntry & { localUrl?: string }> {
  return readEntries(ownerId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((entry) => ({
    ...entry,
    remoteUrl: '',
    localUrl: entry.status === 'ready' ? `/api/media/image-archive/${entry.id}/file` : undefined,
  }));
}

export function getImageArchive(ownerId: string, id: string): ImageArchiveEntry | undefined {
  return readEntries(ownerId).find((item) => item.id === id);
}

export function retryImageArchive(ownerId: string, id: string): boolean {
  const entry = readEntries(ownerId).find((item) => item.id === id);
  if (!entry || entry.status === 'ready' || !entry.remoteUrl) return false;
  const refreshed = patchEntry(ownerId, id, { status: 'pending', error: undefined });
  if (refreshed) void saveEntry(ownerId, refreshed);
  return !!refreshed;
}

export function imageArchiveFilePath(ownerId: string, entry: ImageArchiveEntry): string {
  return path.join(ownerDirectory(ownerId), entry.fileName);
}

export async function deleteImageArchive(ownerId: string, id: string): Promise<boolean> {
  const entries = readEntries(ownerId);
  const entry = entries.find((item) => item.id === id);
  if (!entry) return false;
  await fsp.rm(imageArchiveFilePath(ownerId, entry), { force: true });
  await fsp.rm(`${imageArchiveFilePath(ownerId, entry)}.part`, { force: true });
  writeEntries(ownerId, entries.filter((item) => item.id !== id));
  return true;
}

export function resumePendingImageArchives(): void {
  if (!fs.existsSync(ROOT)) return;
  for (const owner of fs.readdirSync(ROOT)) {
    for (const entry of readEntries(owner).filter((item) => item.status !== 'ready')) void saveEntry(owner, entry);
  }
}
