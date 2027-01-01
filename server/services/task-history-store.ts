import fs from 'node:fs';
import path from 'node:path';
import { dataDirectory } from './data-directory.ts';

export type StoredTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

export interface StoredTaskHistoryEntry {
  /** 服务端恢复轮询专用，不作为客户端权限依据。 */
  ownerId?: string;
  billingScope?: string | null;
  recoveryEnabled?: boolean;
  nextPollAt?: number;
  pollErrors?: number;
  checkedAt?: number;
  queryUnavailable?: boolean;
  queryError?: string;
  taskId: string;
  modelId?: string;
  modelLabel: string;
  mode: 'text2video' | 'image2video' | 'full-reference';
  prompt: string;
  status: StoredTaskStatus;
  requestId?: string;
  videoUrl?: string;
  coverUrl?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  ratio?: string;
  resolution?: string;
  durationSeconds?: number;
  estimatedPoints?: number;
  actualPoints?: number;
}

const root = path.join(dataDirectory(), 'task-history');

function safeOwner(ownerId: string): string {
  return ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'owner';
}

function historyPath(ownerId: string): string {
  return path.join(root, `${safeOwner(ownerId)}.json`);
}

function backupPath(ownerId: string): string {
  return `${historyPath(ownerId)}.bak`;
}

function finiteNumber(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function optionalText(value: unknown, max = 2_000): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

function normalizeEntry(value: unknown, ownerId?: string): StoredTaskHistoryEntry | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const input = value as Partial<StoredTaskHistoryEntry>;
  const taskId = optionalText(input.taskId, 300);
  if (!taskId) return undefined;
  const status: StoredTaskStatus = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'].includes(String(input.status))
    ? input.status as StoredTaskStatus
    : 'unknown';
  const mode = input.mode === 'image2video' || input.mode === 'full-reference' ? input.mode : 'text2video';
  const createdAt = finiteNumber(input.createdAt) ?? Date.now();
  return {
    ownerId: optionalText(input.ownerId, 100) || ownerId,
    billingScope: typeof input.billingScope === 'string' ? input.billingScope : input.billingScope === null ? null : undefined,
    recoveryEnabled: input.recoveryEnabled === true,
    nextPollAt: finiteNumber(input.nextPollAt),
    pollErrors: finiteNumber(input.pollErrors),
    checkedAt: finiteNumber(input.checkedAt),
    queryUnavailable: input.queryUnavailable === true,
    queryError: optionalText(input.queryError, 1_000),
    taskId,
    modelId: optionalText(input.modelId, 240),
    modelLabel: optionalText(input.modelLabel, 240) || '未知模型',
    mode,
    prompt: optionalText(input.prompt, 20_000) || '（原提示词未保存）',
    status,
    requestId: optionalText(input.requestId, 500),
    videoUrl: optionalText(input.videoUrl, 4_000),
    coverUrl: optionalText(input.coverUrl, 4_000),
    error: optionalText(input.error, 2_000),
    createdAt,
    updatedAt: finiteNumber(input.updatedAt) ?? createdAt,
    projectId: optionalText(input.projectId, 200),
    projectName: optionalText(input.projectName, 300),
    nodeId: optionalText(input.nodeId, 200),
    ratio: optionalText(input.ratio, 30),
    resolution: optionalText(input.resolution, 30),
    durationSeconds: finiteNumber(input.durationSeconds),
    estimatedPoints: finiteNumber(input.estimatedPoints),
    actualPoints: finiteNumber(input.actualPoints),
  };
}

function parseFile(filePath: string, ownerId?: string): StoredTaskHistoryEntry[] {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  if (!Array.isArray(parsed)) throw new Error('任务历史文件格式损坏');
  return parsed.map((value) => normalizeEntry(value, ownerId)).filter((entry): entry is StoredTaskHistoryEntry => !!entry);
}

function readEntries(ownerId: string): StoredTaskHistoryEntry[] {
  const filePath = historyPath(ownerId);
  try {
    return parseFile(filePath, ownerId);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    try { return parseFile(backupPath(ownerId), ownerId); } catch { throw error; }
  }
}

function writeEntries(ownerId: string, entries: StoredTaskHistoryEntry[]): void {
  const filePath = historyPath(ownerId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) fs.copyFileSync(filePath, backupPath(ownerId));
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(entries, null, 2), 'utf8');
  fs.renameSync(temp, filePath);
}

export function listTaskHistory(ownerId: string): StoredTaskHistoryEntry[] {
  return readEntries(ownerId).sort((a, b) => b.createdAt - a.createdAt);
}

export function getTaskHistory(ownerId: string, taskId: string): StoredTaskHistoryEntry | undefined {
  return readEntries(ownerId).find((entry) => entry.taskId === taskId);
}

export function upsertTaskHistory(ownerId: string, patch: Partial<StoredTaskHistoryEntry> & { taskId: string }): StoredTaskHistoryEntry {
  const entries = readEntries(ownerId);
  const index = entries.findIndex((entry) => entry.taskId === patch.taskId);
  const previous = index >= 0 ? entries[index] : undefined;
  const normalized = normalizeEntry({
    ...previous,
    ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
    ownerId,
    createdAt: previous?.createdAt ?? patch.createdAt ?? Date.now(),
    updatedAt: patch.updatedAt ?? Date.now(),
  });
  if (!normalized) throw new Error('任务历史缺少有效 taskId');
  if (previous && ['succeeded', 'failed', 'cancelled'].includes(previous.status)) {
    // Browser and recovery worker can query concurrently; stale queued/running responses
    // must never rewind a terminal task or erase its result.
    normalized.status = previous.status;
  } else if (previous?.status === 'running' && (normalized.status === 'queued' || normalized.status === 'unknown')) {
    normalized.status = 'running';
  }
  if (index >= 0) entries[index] = normalized;
  else entries.unshift(normalized);
  entries.sort((a, b) => b.createdAt - a.createdAt);
  writeEntries(ownerId, entries);
  return normalized;
}

export function importTaskHistory(ownerId: string, incoming: unknown[]): StoredTaskHistoryEntry[] {
  // 旧版浏览器把图片和视频任务混存在同一个 localStorage 列表中。
  // 这是视频历史仓库，因此迁移时先清掉已经误写入的图片任务，并拒绝再次导入。
  const existing = readEntries(ownerId);
  const videoOnly = existing.filter((entry) => !entry.taskId.startsWith('img:'));
  if (videoOnly.length !== existing.length) writeEntries(ownerId, videoOnly);

  for (const value of incoming) {
    const entry = normalizeEntry(value, ownerId);
    if (!entry || entry.taskId.startsWith('img:')) continue;
    const current = getTaskHistory(ownerId, entry.taskId);
    if (!current || entry.updatedAt > current.updatedAt) upsertTaskHistory(ownerId, entry);
  }
  return listTaskHistory(ownerId);
}

/** Enumerate only tasks explicitly marked for server recovery; legacy unknown rows stay opt-in. */
export function listRecoverableTaskHistory(now = Date.now()): Array<{ ownerId: string; entry: StoredTaskHistoryEntry }> {
  if (!fs.existsSync(root)) return [];
  const result: Array<{ ownerId: string; entry: StoredTaskHistoryEntry }> = [];
  for (const file of fs.readdirSync(root).filter((item) => item.endsWith('.json'))) {
    const ownerId = path.basename(file, '.json');
    for (const entry of readEntries(ownerId)) {
      const active = entry.status === 'queued' || entry.status === 'running' || entry.status === 'unknown';
      const actualOwnerId = entry.ownerId || ownerId;
      if (entry.recoveryEnabled && active && (entry.nextPollAt || 0) <= now) result.push({ ownerId: actualOwnerId, entry });
    }
  }
  return result.sort((a, b) => (a.entry.nextPollAt || 0) - (b.entry.nextPollAt || 0) || a.entry.createdAt - b.entry.createdAt);
}

export function clearTaskHistory(ownerId: string): void {
  writeEntries(ownerId, []);
}

export function deleteTaskHistory(ownerId: string, taskId: string): void {
  const entries = readEntries(ownerId);
  const next = entries.filter((entry) => entry.taskId !== taskId);
  if (next.length !== entries.length) writeEntries(ownerId, next);
}
