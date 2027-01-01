import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), 'data', 'image-tasks');

export type StoredImageTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

export interface StoredImageTask {
  taskId: string;
  status: StoredImageTaskStatus;
  ownerId: string;
  billingScope?: string;
  modelId: string;
  modelLabel: string;
  accountId: string;
  prompt: string;
  ratio: string;
  resolution: string;
  quality: string;
  referenceCount: number;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  createdAt: string;
  updatedAt: string;
  checkedAt?: string;
  nextPollAt?: number;
  pollErrors?: number;
  remoteUrl?: string;
  localUrl?: string;
  archiveId?: string;
  error?: string;
  estimatedPoints?: number;
}

function safeOwner(ownerId: string): string {
  return ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'owner';
}

function taskPath(ownerId: string): string { return path.join(ROOT, `${safeOwner(ownerId)}.json`); }

function read(ownerId: string): StoredImageTask[] {
  try {
    const value = JSON.parse(fs.readFileSync(taskPath(ownerId), 'utf8'));
    if (!Array.isArray(value)) throw new Error('生图任务记录格式损坏，已停止写入以保护原记录');
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function write(ownerId: string, tasks: StoredImageTask[]): void {
  const filePath = taskPath(ownerId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(tasks, null, 2), 'utf8');
  fs.renameSync(temp, filePath);
}

export function getImageTask(ownerId: string, taskId: string): StoredImageTask | undefined {
  return read(ownerId).find((item) => item.taskId === taskId);
}

export function listImageTasks(ownerId: string): StoredImageTask[] {
  return read(ownerId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function upsertImageTask(ownerId: string, patch: StoredImageTask): StoredImageTask {
  const tasks = read(ownerId);
  const index = tasks.findIndex((item) => item.taskId === patch.taskId);
  const previous = index < 0 ? undefined : tasks[index];
  const next = { ...previous, ...patch, ownerId, updatedAt: patch.updatedAt || new Date().toISOString() };
  if (index < 0) tasks.unshift(next);
  else tasks[index] = next;
  write(ownerId, tasks);
  return next;
}

export function listPendingImageTasks(): StoredImageTask[] {
  if (!fs.existsSync(ROOT)) return [];
  const result: StoredImageTask[] = [];
  for (const file of fs.readdirSync(ROOT).filter((item) => item.endsWith('.json'))) {
    try {
      const rows = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')) as StoredImageTask[];
      if (Array.isArray(rows)) result.push(...rows.filter((row) => row.status === 'queued' || row.status === 'running' || row.status === 'unknown'));
    } catch (error) {
      console.error(`[image-task-store] 无法读取任务文件 ${file}:`, error instanceof Error ? error.message : error);
    }
  }
  return result.sort((a, b) => (a.nextPollAt || 0) - (b.nextPollAt || 0) || a.createdAt.localeCompare(b.createdAt));
}
