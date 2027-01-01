import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export interface StoredBillingImportRecord {
  id: string;
  taskId?: string;
  model?: string;
  amount?: number;
  tokens?: number;
  occurredAt?: string;
  description: string;
  group?: string;
  account?: string;
  rawQuota?: number;
  amountSource?: 'actual_quota' | 'quota' | 'file';
  groupRatio?: number;
  modelRatio?: number;
  otherMultiplier?: number;
}

export interface StoredBillingImportSnapshot {
  version: 1;
  fileName: string;
  importedAt: string;
  records: StoredBillingImportRecord[];
  sourceFiles?: string[];
  importCount?: number;
  lastImport?: {
    fileName: string;
    importedAt: string;
    sourceRecordCount: number;
    addedRecordCount: number;
    duplicateRecordCount: number;
  };
  refreshSummary?: {
    refreshedAt: string;
    archivedEventCount: number;
    successfulAccounts: number;
    failedAccounts: number;
  };
}

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const importDir = path.join(projectDir, 'data', 'billing-imports');
const importPath = path.join(importDir, 'owner.json');
const lastGoodPath = path.join(importDir, 'owner-last-good.json');

export function readBillingImport(): StoredBillingImportSnapshot | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(importPath, 'utf8')) as StoredBillingImportSnapshot;
    if (parsed.version !== 1 || !Array.isArray(parsed.records)) throw new Error('账单导入存档格式损坏');
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function recordFingerprint(record: StoredBillingImportRecord): string {
  if (record.taskId) return `task:${(/task_[A-Za-z0-9]+/i.exec(record.taskId)?.[0] || record.taskId.trim()).toLowerCase()}`;
  const signature = [
    record.occurredAt || '',
    record.amount ?? '',
    record.tokens ?? '',
    record.model || '',
    record.description || '',
  ].join('|').toLowerCase();
  return `row:${createHash('sha256').update(signature).digest('hex')}`;
}

/** 合并重复日期范围的账单导出，任务 ID 相同或无任务 ID 的完整记录指纹相同时只保留一条。 */
export function mergeBillingImportSnapshots(
  existing: StoredBillingImportSnapshot | null,
  incoming: StoredBillingImportSnapshot,
): StoredBillingImportSnapshot {
  const merged = new Map<string, StoredBillingImportRecord>();
  for (const record of existing?.records || []) merged.set(recordFingerprint(record), record);
  let addedRecordCount = 0;
  let duplicateRecordCount = 0;
  for (const record of incoming.records) {
    const fingerprint = recordFingerprint(record);
    if (merged.has(fingerprint)) {
      const current = merged.get(fingerprint)!;
      // 同一任务后续刷新可能带回更完整的倍率、Token 或 actual_quota；去重同时补齐元数据。
      merged.set(fingerprint, { ...current, ...record, id: current.id || record.id });
      duplicateRecordCount += 1;
      continue;
    }
    const stableId = fingerprint.startsWith('task:')
      ? `platform-task-${createHash('sha256').update(fingerprint).digest('hex').slice(0, 16)}`
      : `platform-${fingerprint.slice(4, 20)}`;
    merged.set(fingerprint, { ...record, id: stableId });
    addedRecordCount += 1;
  }
  const sourceFiles = Array.from(new Set([...(existing?.sourceFiles || (existing?.fileName ? [existing.fileName] : [])), incoming.fileName])).slice(-100);
  return {
    version: 1,
    fileName: incoming.fileName,
    importedAt: incoming.importedAt,
    records: Array.from(merged.values()).slice(-20_000),
    sourceFiles,
    importCount: (existing?.importCount || (existing ? 1 : 0)) + 1,
    lastImport: {
      fileName: incoming.fileName,
      importedAt: incoming.importedAt,
      sourceRecordCount: incoming.records.length,
      addedRecordCount,
      duplicateRecordCount,
    },
    refreshSummary: incoming.refreshSummary || existing?.refreshSummary,
  };
}

export function writeBillingImport(snapshot: StoredBillingImportSnapshot): StoredBillingImportSnapshot {
  fs.mkdirSync(importDir, { recursive: true });
  if (fs.existsSync(importPath)) fs.copyFileSync(importPath, lastGoodPath);
  const merged = mergeBillingImportSnapshots(readBillingImport(), snapshot);
  const tempPath = `${importPath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(tempPath, importPath);
  return merged;
}

export function clearBillingImport(): void {
  if (!fs.existsSync(importPath)) return;
  fs.mkdirSync(importDir, { recursive: true });
  fs.copyFileSync(importPath, lastGoodPath);
  fs.unlinkSync(importPath);
}
