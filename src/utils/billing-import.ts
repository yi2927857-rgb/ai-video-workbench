import type { BillingTransaction } from '../types/billing';

export interface PlatformBillingRecord {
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

export interface BillingImportSnapshot {
  version: 1;
  fileName: string;
  importedAt: string;
  records: PlatformBillingRecord[];
  /** 服务器端长期累计导入信息；旧版浏览器缓存可没有这些字段。 */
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

export type BillingMatchStatus = 'match' | 'mismatch' | 'missing-local' | 'missing-task' | 'missing-amount';

export interface BillingMatch {
  record: PlatformBillingRecord;
  status: BillingMatchStatus;
  localAmount?: number;
  difference?: number;
  missingLocalKind?: 'pre-ledger-history' | 'current-gap';
  platformPricePerMillion?: number;
  localPricePerMillion?: number;
  differencePercent?: number;
  reason?: 'rounding' | 'rate-mismatch' | 'settlement-difference';
}

const aliases = {
  taskId: ['任务id', 'taskid', 'requestid', '请求id', '请求编号', '任务编号'],
  model: ['模型', '模型名称', 'model', 'modelname'],
  amount: ['金额', '花费', '费用', '扣费', '消费金额', '实际费用', 'cost', 'amount', 'price'],
  tokens: ['token', 'tokens', '总token', 'totaltokens', 'usagetokens'],
  time: ['时间', '创建时间', '发生时间', '调用时间', 'createdat', 'timestamp', 'date'],
  description: ['说明', '备注', '详情', '描述', 'description', 'note'],
};

function normalizedKey(value: string): string {
  return value.toLowerCase().replace(/[\s_\-:/（）()]/g, '');
}

function readField(row: Record<string, unknown>, candidates: string[]): unknown {
  const normalized = new Map(Object.entries(row).map(([key, value]) => [normalizedKey(key), value]));
  for (const candidate of candidates) {
    const value = normalized.get(normalizedKey(candidate));
    if (value !== undefined && value !== null && String(value).trim()) return value;
  }
  return undefined;
}

function numberFrom(value: unknown, currencyOnly = false): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.abs(value) : undefined;
  const text = String(value ?? '').replace(/,/g, '');
  const currency = /[¥￥]\s*(-?\d+(?:\.\d+)?)/.exec(text);
  const match = currency || (!currencyOnly ? /-?\d+(?:\.\d+)?/.exec(text) : null);
  if (!match) return undefined;
  const number = Number(match[1] ?? match[0]);
  return Number.isFinite(number) ? Math.abs(number) : undefined;
}

function taskIdFrom(row: Record<string, unknown>): string | undefined {
  const direct = readField(row, aliases.taskId);
  if (direct) return String(direct).trim();
  const combined = Object.values(row).map(String).join(' ');
  return /(?:nto?|img):[^\s,;]*task_[A-Za-z0-9]+|task_[A-Za-z0-9]+/.exec(combined)?.[0];
}

export function canonicalTaskId(value: string): string {
  return (/task_[A-Za-z0-9]+/i.exec(value)?.[0] || value.trim()).toLowerCase();
}

function normalizeRow(row: Record<string, unknown>, index: number): PlatformBillingRecord {
  const explicitAmount = readField(row, aliases.amount);
  const fallbackCurrency = Object.values(row).find((value) => /[¥￥]\s*\d/.test(String(value)));
  const timeValue = readField(row, aliases.time);
  const timeMs = timeValue ? Date.parse(String(timeValue)) : NaN;
  const description = readField(row, aliases.description);
  const fallbackDescription = Object.values(row).filter(Boolean).slice(0, 3).join(' · ') || `平台记录 ${index + 1}`;
  return {
    id: `platform-${index + 1}`,
    taskId: taskIdFrom(row),
    model: String(readField(row, aliases.model) ?? '').trim() || undefined,
    amount: numberFrom(explicitAmount ?? fallbackCurrency, explicitAmount === undefined),
    tokens: numberFrom(readField(row, aliases.tokens)),
    occurredAt: Number.isFinite(timeMs) ? new Date(timeMs).toISOString() : undefined,
    description: String(description ?? fallbackDescription).trim(),
  };
}

function parseCsvRows(text: string): Record<string, unknown>[] {
  const source = text.replace(/^\uFEFF/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] || '';
  const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted && character === delimiter) {
      row.push(field.trim());
      field = '';
      continue;
    }
    if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field.trim());
      field = '';
      if (row.some(Boolean)) rows.push(row);
      row = [];
      continue;
    }
    field += character;
  }
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  const headers = rows.shift() || [];
  if (!headers.length) return [];
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header || `column-${index + 1}`, values[index] ?? ''])));
}

function jsonRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object');
  if (!value || typeof value !== 'object') return [];
  const container = value as Record<string, unknown>;
  for (const key of ['data', 'list', 'records', 'items', 'results']) {
    if (Array.isArray(container[key])) return jsonRows(container[key]);
  }
  return [container];
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== 'string' || !value.trim()) return {};
  try { return objectValue(JSON.parse(value)) || {}; } catch { return {}; }
}

/** 识别 scripts/export-newtoken-billing.ts 生成的长期平台 quota 档案。 */
function parseNewTokenArchive(value: unknown): PlatformBillingRecord[] | null {
  const archive = objectValue(value);
  if (!archive || !Array.isArray(archive.records) || !objectValue(archive.rates)) return null;
  const rates = archive.rates as Record<string, unknown>;
  const records: PlatformBillingRecord[] = [];
  archive.records.forEach((raw, index) => {
    const row = objectValue(raw);
    const platform = objectValue(row?.platform);
    if (!row || !platform) return;
    const other = parseJsonObject(platform.other);
    const taskId = String(other.task_id || '').trim();
    // 没有任务 ID 的“预扣 generate”事件无法可靠对应本地任务；跳过以避免与 actual_quota 重复计算。
    if (!taskId) return;
    const origin = String(row.origin || '').trim();
    const rate = objectValue(rates[origin]);
    const quotaPerUnit = numberFrom(rate?.quotaPerUnit);
    const exchangeRate = numberFrom(rate?.usdExchangeRate) ?? 1;
    const currency = String(rate?.currency || '').toUpperCase();
    const actualQuota = numberFrom(other.actual_quota);
    const eventQuota = numberFrom(platform.quota);
    const rawQuota = actualQuota ?? eventQuota;
    const amount = rawQuota !== undefined && quotaPerUnit && quotaPerUnit > 0 && currency === 'CNY'
      ? Math.round((rawQuota / quotaPerUnit * exchangeRate) * 1_000_000) / 1_000_000
      : undefined;
    const content = String(platform.content || '').trim();
    const tokenMatch = /tokens\s*=\s*(\d+)/i.exec(content);
    const otherMultiplierMatch = /otherMultiplier\s*=\s*(\d+(?:\.\d+)?)/i.exec(content);
    const directTokens = numberFrom(platform.prompt_tokens) || 0;
    const completionTokens = numberFrom(platform.completion_tokens) || 0;
    const createdAt = Number(platform.created_at);
    const group = String(platform.group || '').trim() || undefined;
    const accounts = Array.isArray(row.accounts) ? row.accounts.map(String).filter(Boolean).join(' / ') : '';
    records.push({
      id: String(row.archiveId || `platform-${index + 1}`),
      taskId,
      model: String(platform.model_name || '').trim() || undefined,
      amount,
      tokens: tokenMatch ? Number(tokenMatch[1]) : (directTokens + completionTokens || undefined),
      occurredAt: Number.isFinite(createdAt) ? new Date(createdAt * 1000).toISOString() : undefined,
      description: [group, content || `平台任务类型 ${String(platform.type ?? '未知')}`, actualQuota !== undefined ? '按 actual_quota 结算' : '按 quota 结算'].filter(Boolean).join(' · '),
      group,
      account: accounts || undefined,
      rawQuota,
      amountSource: actualQuota !== undefined ? 'actual_quota' : 'quota',
      groupRatio: numberFrom(other.group_ratio),
      modelRatio: numberFrom(other.model_ratio),
      otherMultiplier: numberFrom(other.video_input) ?? numberFrom(otherMultiplierMatch?.[1]) ?? 1,
    });
  });
  return records;
}

export function parseBillingImport(fileName: string, text: string): BillingImportSnapshot {
  let rows: Record<string, unknown>[];
  let archiveRecords: PlatformBillingRecord[] | null = null;
  if (fileName.toLowerCase().endsWith('.json') || text.trim().startsWith('[') || text.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      archiveRecords = parseNewTokenArchive(parsed);
      rows = archiveRecords ? [] : jsonRows(parsed);
    } catch {
      throw new Error('JSON 文件格式无效');
    }
  } else {
    rows = parseCsvRows(text);
  }
  const records = archiveRecords || rows.map(normalizeRow).filter((record) => record.taskId || record.amount !== undefined || record.model);
  if (!records.length) throw new Error('没有识别到可核对的账单记录，请导入包含任务 ID、模型或金额的 CSV/JSON');
  return { version: 1, fileName, importedAt: new Date().toISOString(), records: records.slice(0, 5000) };
}

export function reconcileBillingImport(records: PlatformBillingRecord[], transactions: BillingTransaction[]): BillingMatch[] {
  const localByTask = new Map<string, BillingTransaction>();
  const localTimes = transactions
    .map((item) => Date.parse(item.occurredAt || item.createdAt))
    .filter(Number.isFinite);
  const ledgerStartedAt = localTimes.length ? Math.min(...localTimes) : undefined;
  transactions.forEach((item) => {
    if (!item.taskId || item.type !== 'expense') return;
    const taskKey = canonicalTaskId(item.taskId);
    const current = localByTask.get(taskKey);
    const isBase = item.estimatedAmount !== undefined || item.billingSource === 'local-estimate';
    if (!current || isBase) localByTask.set(taskKey, item);
  });
  return records.map((record) => {
    if (!record.taskId) return { record, status: 'missing-task' };
    if (record.amount === undefined) return { record, status: 'missing-amount' };
    const local = localByTask.get(canonicalTaskId(record.taskId));
    if (!local) {
      const platformTime = record.occurredAt ? Date.parse(record.occurredAt) : NaN;
      return {
        record,
        status: 'missing-local',
        missingLocalKind: ledgerStartedAt !== undefined && Number.isFinite(platformTime) && platformTime < ledgerStartedAt
          ? 'pre-ledger-history'
          : 'current-gap',
      };
    }
    const localAmount = local.actualAmount ?? local.estimatedAmount ?? local.amount;
    const difference = Math.round((record.amount - localAmount) * 10_000) / 10_000;
    const differencePercent = localAmount > 0 ? difference / localAmount * 100 : undefined;
    const platformPricePerMillion = record.tokens && record.tokens > 0 ? record.amount / record.tokens * 1_000_000 : undefined;
    const localPricePerMillion = record.tokens && record.tokens > 0 ? localAmount / record.tokens * 1_000_000 : undefined;
    return {
      record,
      localAmount,
      difference,
      differencePercent,
      platformPricePerMillion,
      localPricePerMillion,
      reason: Math.abs(difference) <= 0.05 && Math.abs(differencePercent || 0) <= 0.5
        ? 'rounding'
        : platformPricePerMillion !== undefined && localPricePerMillion !== undefined
          ? 'rate-mismatch'
          : 'settlement-difference',
      status: Math.abs(difference) <= 0.01 ? 'match' : 'mismatch',
    };
  });
}
