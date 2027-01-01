import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ROOT = path.resolve(process.cwd(), 'data', 'generated-videos');
const MAX_BYTES = 2 * 1024 * 1024 * 1024;

export interface VideoArchiveEntry {
  id: string;
  taskId: string;
  remoteUrl: string;
  fileName: string;
  status: 'pending' | 'saving' | 'ready' | 'failed';
  createdAt: string;
  updatedAt: string;
  size?: number;
  error?: string;
  modelId?: string;
  modelLabel?: string;
  prompt?: string;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  durationSeconds?: number;
  ratio?: string;
  resolution?: string;
  estimatedPoints?: number;
  actualPoints?: number;
  coverUrl?: string;
}

export type VideoArchiveMetadata = Pick<VideoArchiveEntry,
  'modelId' | 'modelLabel' | 'prompt' | 'projectId' | 'projectName' | 'nodeId' |
  'durationSeconds' | 'ratio' | 'resolution' | 'estimatedPoints' | 'actualPoints' | 'coverUrl'>;

const running = new Map<string, Promise<void>>();

function safeOwner(ownerId: string): string {
  return ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'owner';
}

function ownerDirectory(ownerId: string): string {
  return path.join(ROOT, safeOwner(ownerId));
}

function manifestPath(ownerId: string): string {
  return path.join(ownerDirectory(ownerId), 'index.json');
}

function archiveId(taskId: string): string {
  return createHash('sha256').update(taskId).digest('hex').slice(0, 24);
}

function readEntries(ownerId: string): VideoArchiveEntry[] {
  try {
    const value = JSON.parse(fs.readFileSync(manifestPath(ownerId), 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeEntries(ownerId: string, entries: VideoArchiveEntry[]): void {
  const filePath = manifestPath(ownerId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(entries, null, 2), 'utf8');
  fs.renameSync(temp, filePath);
}

function patchEntry(ownerId: string, id: string, patch: Partial<VideoArchiveEntry>): VideoArchiveEntry | undefined {
  const entries = readEntries(ownerId);
  const index = entries.findIndex((item) => item.id === id);
  if (index < 0) return undefined;
  entries[index] = { ...entries[index], ...patch, updatedAt: new Date().toISOString() };
  writeEntries(ownerId, entries);
  return entries[index];
}

async function downloadEntry(ownerId: string, entry: VideoArchiveEntry): Promise<void> {
  const key = `${safeOwner(ownerId)}:${entry.id}`;
  const active = running.get(key);
  if (active) return active;
  const job = (async () => {
    const directory = ownerDirectory(ownerId);
    const finalPath = path.join(directory, entry.fileName);
    const tempPath = `${finalPath}.part`;
    try {
      await fsp.mkdir(directory, { recursive: true });
      patchEntry(ownerId, entry.id, { status: 'saving', error: undefined });
      const response = await fetch(entry.remoteUrl, { signal: AbortSignal.timeout(10 * 60_000), redirect: entry.taskId.startsWith('zh:') ? 'error' : 'follow' });
      if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）`);
      if (entry.taskId.startsWith('zh:') && !/^(?:video\/|application\/octet-stream)/i.test(response.headers.get('content-type') || '')) throw new Error('纵横成片地址未返回视频文件，已停止保存');
      const declared = Number(response.headers.get('content-length') || 0);
      if (declared > MAX_BYTES) throw new Error('视频超过 2GB，已停止自动归档');
      await pipeline(Readable.fromWeb(response.body as never), fs.createWriteStream(tempPath));
      const stat = await fsp.stat(tempPath);
      if (stat.size > MAX_BYTES) throw new Error('视频超过 2GB，已停止自动归档');
      await fsp.rename(tempPath, finalPath);
      patchEntry(ownerId, entry.id, { status: 'ready', size: stat.size, error: undefined });
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => undefined);
      patchEntry(ownerId, entry.id, { status: 'failed', error: error instanceof Error ? error.message : '自动保存失败' });
    }
  })().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

/** 成功任务触发后立即登记并在后台下载；相同 taskId 幂等，不会重复保存。 */
export function queueVideoArchive(ownerId: string, taskId: string, remoteUrl: string, metadata: Partial<VideoArchiveMetadata> = {}): VideoArchiveEntry {
  const id = archiveId(taskId);
  const existing = readEntries(ownerId).find((item) => item.id === id);
  if (existing) {
    const fileExists = fs.existsSync(path.join(ownerDirectory(ownerId), existing.fileName));
    if (existing.status !== 'ready' || !fileExists) {
      const refreshed = patchEntry(ownerId, id, { ...metadata, remoteUrl, status: 'pending', error: undefined }) || { ...existing, ...metadata, remoteUrl, status: 'pending' as const };
      void downloadEntry(ownerId, refreshed);
      return refreshed;
    }
    return patchEntry(ownerId, id, metadata) || { ...existing, ...metadata };
  }
  const now = new Date().toISOString();
  const entry: VideoArchiveEntry = { id, taskId, remoteUrl, fileName: `${id}.mp4`, status: 'pending', createdAt: now, updatedAt: now, ...metadata };
  writeEntries(ownerId, [entry, ...readEntries(ownerId)]);
  void downloadEntry(ownerId, entry);
  return entry;
}

export function updateVideoArchiveMetadata(ownerId: string, taskId: string, metadata: Partial<VideoArchiveMetadata>): VideoArchiveEntry | undefined {
  const entry = readEntries(ownerId).find((item) => item.taskId === taskId);
  return entry ? patchEntry(ownerId, entry.id, metadata) : undefined;
}

export function listVideoArchives(ownerId: string): Array<VideoArchiveEntry & { localUrl?: string }> {
  return readEntries(ownerId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((entry) => ({ ...entry, remoteUrl: '', localUrl: entry.status === 'ready' ? `/api/media/archive/${entry.id}/file` : undefined }));
}

export function getVideoArchive(ownerId: string, id: string): VideoArchiveEntry | undefined {
  return readEntries(ownerId).find((item) => item.id === id);
}

export function retryVideoArchive(ownerId: string, id: string): boolean {
  const entry = readEntries(ownerId).find((item) => item.id === id);
  if (!entry || entry.status === 'ready' || !entry.remoteUrl) return false;
  const refreshed = patchEntry(ownerId, id, { status: 'pending', error: undefined });
  if (refreshed) void downloadEntry(ownerId, refreshed);
  return !!refreshed;
}

export function getReadyArchiveByTask(ownerId: string, taskId: string): VideoArchiveEntry | undefined {
  const entry = readEntries(ownerId).find((item) => item.taskId === taskId && item.status === 'ready');
  if (!entry || !fs.existsSync(path.join(ownerDirectory(ownerId), entry.fileName))) return undefined;
  return entry;
}

export function archiveFilePath(ownerId: string, entry: VideoArchiveEntry): string {
  return path.join(ownerDirectory(ownerId), entry.fileName);
}

export async function deleteVideoArchive(ownerId: string, id: string): Promise<boolean> {
  const entries = readEntries(ownerId);
  const entry = entries.find((item) => item.id === id);
  if (!entry) return false;
  await fsp.rm(archiveFilePath(ownerId, entry), { force: true });
  await fsp.rm(`${archiveFilePath(ownerId, entry)}.part`, { force: true });
  writeEntries(ownerId, entries.filter((item) => item.id !== id));
  return true;
}

export function resumePendingArchives(): void {
  if (!fs.existsSync(ROOT)) return;
  for (const owner of fs.readdirSync(ROOT)) {
    for (const entry of readEntries(owner).filter((item) => item.status === 'pending' || item.status === 'saving')) void downloadEntry(owner, entry);
  }
}
