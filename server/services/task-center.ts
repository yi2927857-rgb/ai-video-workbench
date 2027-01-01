import fs from 'node:fs';
import { listTaskHistory, type StoredTaskHistoryEntry } from './task-history-store.ts';
import { listImageTasks, type StoredImageTask } from './image-task-store.ts';
import { listGenerationSubmissions, type GenerationSubmission } from './generation-submission-store.ts';
import { getBillingSummary, type BillingTransaction } from './billing-store.ts';
import { listVideoArchives, archiveFilePath } from './video-archive.ts';
import { listImageArchives, imageArchiveFilePath } from './image-archive.ts';
import { listNewTokenAccounts } from './newtoken-client.ts';
import { findNewTokenModel } from '../config/newtoken-models.ts';
import { findNewTokenImageModel } from '../config/newtoken-image-models.ts';
import { findModel } from '../config/video-models.ts';
import type { TaskArchiveState, TaskCenterCostSummary, TaskCenterDetail, TaskCenterFilters, TaskCenterItem, TaskCenterPage, TaskKind, TaskState } from '../../src/types/tasks.ts';

export interface PlatformTaskCost {
  amount: number;
  kind: 'settled' | 'refunded';
  group?: string;
}

export interface TaskArchiveSource {
  kind: TaskKind;
  taskId: string;
  id: string;
  status: TaskArchiveState;
  url?: string;
  error?: string;
  size?: number;
  modelId?: string;
  modelLabel?: string;
  prompt?: string;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  createdAt: string;
  updatedAt: string;
  ratio?: string;
  resolution?: string;
  durationSeconds?: number;
  estimatedPoints?: number;
}

export interface TaskCenterSources {
  videos: StoredTaskHistoryEntry[];
  images: StoredImageTask[];
  submissions: GenerationSubmission[];
  archives: TaskArchiveSource[];
  transactions: BillingTransaction[];
  accountLabels?: Record<string, string>;
  /** Optional map of upstream NewToken task_id -> exact reconciled platform cost. */
  platformCosts?: Record<string, PlatformTaskCost>;
}

function round(value: number): number { return Math.round((value + Number.EPSILON) * 10_000) / 10_000; }
function time(value: string | number): number { const result = typeof value === 'number' ? value : Date.parse(value); return Number.isFinite(result) ? result : 0; }
function safeUrl(value: unknown): string | undefined {
  return typeof value === 'string' && (/^https?:\/\//i.test(value) || /^\/api\//.test(value)) ? value : undefined;
}
function taskKey(kind: TaskKind, taskId: string): string { return `${kind}:task:${taskId}`; }
function selectedModel(id: string | undefined, kind: TaskKind, labels: Record<string, string>) {
  const separator = id?.lastIndexOf('@') ?? -1;
  const baseId = separator > 0 ? id!.slice(0, separator) : id;
  const account = separator > 0 ? id!.slice(separator + 1) : 'primary';
  const model = kind === 'image' ? findNewTokenImageModel(baseId || '') : findNewTokenModel(baseId || '') || findModel(baseId || '');
  return { modelLabel: model?.label || id || '未知模型', accountLabel: labels[account] };
}
function parameters(value: { ratio?: string; resolution?: string; durationSeconds?: number; quality?: string }): Record<string, string | number | boolean> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Record<string, string | number | boolean>;
}
function empty(kind: TaskKind, id: string, now: number): TaskCenterDetail {
  return {
    id, kind, status: 'unknown', modelLabel: '未知模型', prompt: '原提示词未保存', createdAt: now, updatedAt: now,
    parameters: {}, archive: { status: 'none' }, billing: { status: 'unknown', eventCount: 0 },
    snapshotAvailable: false, billingEvents: [],
  };
}
function knownStatus(value: unknown): TaskState {
  return ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'].includes(String(value)) ? value as TaskState : 'unknown';
}

function upstreamNewTokenTaskId(taskId?: string): string | undefined {
  if (!taskId) return undefined;
  if (taskId.startsWith('nto:') || taskId.startsWith('nt:')) {
    const parts = taskId.split(':');
    return parts.length >= 2 ? parts[parts.length - 1] : undefined;
  }
  if (taskId.startsWith('task_')) return taskId;
  return undefined;
}

/** 单机开源版不读取私有上游对账日志。 */
export function loadNewTokenPlatformTaskCosts(): Record<string, PlatformTaskCost> {
  return {};
}

/** Join by exact IDs only. Timing, matching prices or matching prompts never imply the same charge. */
export function buildTaskCenter(sources: TaskCenterSources, now = Date.now()): TaskCenterDetail[] {
  const rows = new Map<string, TaskCenterDetail>();
  const ledgerAliases = new Map<string, Set<string>>();
  const labels = sources.accountLabels || {};
  for (const video of sources.videos.filter((item) => !item.taskId.startsWith('img:'))) {
    const id = taskKey('video', video.taskId);
    rows.set(id, {
      ...empty('video', id, video.createdAt), taskId: video.taskId, status: video.status,
      modelId: video.modelId, modelLabel: video.modelLabel, prompt: video.prompt,
      projectId: video.projectId, projectName: video.projectName, nodeId: video.nodeId,
      parameters: parameters({ ratio: video.ratio, resolution: video.resolution, durationSeconds: video.durationSeconds }),
      updatedAt: video.updatedAt, error: video.error, queryError: video.queryUnavailable ? video.queryError || '查询暂不可用' : undefined,
      billing: { status: 'unknown', estimated: video.estimatedPoints, eventCount: 0 }, resultUrl: safeUrl(video.videoUrl),
    });
  }
  for (const image of sources.images) {
    const id = taskKey('image', image.taskId);
    rows.set(id, {
      ...empty('image', id, time(image.createdAt)), taskId: image.taskId, status: image.status,
      modelId: image.modelId, modelLabel: image.modelLabel, accountLabel: labels[image.accountId], prompt: image.prompt,
      projectId: image.projectId, projectName: image.projectName, nodeId: image.nodeId,
      parameters: parameters({ ratio: image.ratio, resolution: image.resolution, quality: image.quality }),
      updatedAt: time(image.updatedAt), error: ['failed', 'cancelled'].includes(image.status) ? image.error : undefined,
      queryError: (image.pollErrors || 0) > 0 ? image.error : undefined,
      billing: { status: 'unknown', estimated: image.estimatedPoints, eventCount: 0 }, resultUrl: safeUrl(image.remoteUrl),
    });
  }
  for (const archive of sources.archives) {
    const id = taskKey(archive.kind, archive.taskId);
    let row = rows.get(id);
    if (!row) {
      row = {
        ...empty(archive.kind, id, time(archive.createdAt)), taskId: archive.taskId, status: 'succeeded',
        modelId: archive.modelId, modelLabel: archive.modelLabel || '未知模型', prompt: archive.prompt || '原提示词未保存',
        projectId: archive.projectId, projectName: archive.projectName, nodeId: archive.nodeId,
        parameters: parameters({ ratio: archive.ratio, resolution: archive.resolution, durationSeconds: archive.durationSeconds }),
        updatedAt: time(archive.updatedAt), billing: { status: 'unknown', estimated: archive.estimatedPoints, eventCount: 0 },
      };
      rows.set(id, row);
    }
    row.archive = { status: archive.status, id: archive.id, url: safeUrl(archive.url), error: archive.error, size: archive.size };
    if (archive.status === 'ready') { row.status = 'succeeded'; row.resultUrl = safeUrl(archive.url); }
    if (archive.status === 'missing' && row.resultUrl?.startsWith('/api/media/')) row.resultUrl = undefined;
  }
  for (const submission of [...sources.submissions].sort((a, b) => b.createdAt - a.createdAt)) {
    const responseId = submission.responseBody?.taskId || submission.responseBody?.id;
    const taskId = submission.taskId || (typeof responseId === 'string' ? responseId : undefined);
    const id = taskId ? taskKey(submission.kind, taskId) : `${submission.kind}:submission:${submission.submissionId}`;
    let row = rows.get(id);
    if (!row) {
      const status: TaskState = submission.state === 'rejected' ? 'rejected'
        : submission.state === 'uncertain' || (submission.state === 'processing' && now - submission.updatedAt > 180_000) ? 'uncertain'
          : submission.state === 'processing' ? 'submitting' : knownStatus(submission.responseBody?.status);
      row = { ...empty(submission.kind, id, submission.createdAt), taskId, status, updatedAt: submission.updatedAt };
      rows.set(id, row);
    }
    const aliases = ledgerAliases.get(id) || new Set<string>();
    aliases.add(`submission:${submission.kind}:${submission.submissionId}`);
    ledgerAliases.set(id, aliases);
    // Newest submission first; older duplicate metadata must not replace its immutable summary.
    if (row.submission) continue;
    const summary = submission.summary;
    row.submissionId = submission.submissionId;
    row.submission = { id: submission.submissionId, state: submission.state, requestHash: submission.requestHash, referenceCounts: summary?.referenceCounts, references: summary?.references ? structuredClone(summary.references) : undefined, createdAt: submission.createdAt };
    row.snapshotAvailable = !!summary;
    row.modelId ||= summary?.model;
    const selected = selectedModel(summary?.model || row.modelId, row.kind, labels);
    if (row.modelLabel === '未知模型') row.modelLabel = selected.modelLabel;
    row.accountLabel ||= selected.accountLabel;
    row.prompt = summary?.prompt || row.prompt;
    row.projectId ||= summary?.projectId;
    row.projectName ||= summary?.projectName;
    row.nodeId ||= summary?.nodeId;
    row.parameters = { ...row.parameters, ...summary?.parameters, ...parameters({ ratio: summary?.ratio, resolution: summary?.resolution, quality: summary?.quality }) };
    if (row.parameters.duration !== undefined) delete row.parameters.durationSeconds;
    row.createdAt = Math.min(row.createdAt, submission.createdAt);
    row.updatedAt = Math.max(row.updatedAt, submission.updatedAt);
    row.resultUrl ||= safeUrl(submission.responseBody?.imageUrl);
    if (row.status === 'rejected' || row.status === 'uncertain') {
      const message = submission.responseBody?.error || submission.responseBody?.message;
      row.error ||= typeof message === 'string' ? message : undefined;
    }
  }
  const eventsByTask = new Map<string, BillingTransaction[]>();
  for (const event of sources.transactions) {
    if (!event.taskId || event.type === 'recharge') continue;
    const events = eventsByTask.get(event.taskId) || [];
    events.push(event);
    eventsByTask.set(event.taskId, events);
  }
  for (const row of rows.values()) {
    const aliases = ledgerAliases.get(row.id) || new Set<string>();
    if (row.taskId) aliases.add(row.taskId);
    const matched = new Map<string, BillingTransaction>();
    for (const alias of aliases) for (const event of eventsByTask.get(alias) || []) matched.set(event.id, event);
    const events = [...matched.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const expenses = events.filter((event) => event.type === 'expense');
    const charged = expenses.reduce((sum, event) => sum + event.amount, 0);
    const refunded = events.filter((event) => event.type === 'refund').reduce((sum, event) => sum + event.amount, 0);
    const net = round(charged - refunded);
    const base = expenses.find((event) => event.actualAmount !== undefined)
      || expenses.find((event) => event.estimatedAmount !== undefined || event.billingSource === 'local-estimate');
    row.billingEvents = events.map((event) => ({ id: event.id, type: event.type as 'expense' | 'refund' | 'unpriced', amount: event.amount, note: event.note, createdAt: event.occurredAt || event.createdAt, source: event.billingSource }));
    const netLocal = events.some((event) => event.type === 'expense' || event.type === 'refund') ? net : undefined;
    const upstreamTid = upstreamNewTokenTaskId(row.taskId);
    const platformCost = upstreamTid ? sources.platformCosts?.[upstreamTid] : undefined;
    const platformActual = platformCost?.amount;
    const effectiveCost = platformActual !== undefined ? platformActual : netLocal;
    const costSource = platformActual !== undefined
      ? 'platform'
      : netLocal !== undefined
        ? (base?.actualAmount !== undefined ? 'usage-settled' : 'local-estimate')
        : 'unknown';
    const localStatus = charged > 0 && Math.abs(net) < 0.0001 ? 'refunded' : base?.actualAmount !== undefined ? 'settled'
      : expenses.length && ['submitting', 'queued', 'running', 'unknown', 'uncertain'].includes(row.status) ? 'pending'
        : expenses.length || row.billing.estimated !== undefined ? 'estimated' : 'unknown';
    row.billing = {
      eventCount: events.length,
      estimated: base?.estimatedAmount ?? row.billing.estimated,
      actual: base?.actualAmount,
      netLocal,
      platformActual,
      platformGroup: platformCost?.group,
      effectiveCost,
      costSource,
      status: platformCost ? platformCost.kind : localStatus,
    };
  }
  return [...rows.values()].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

export function readTaskCenter(ownerId: string, scope?: string): TaskCenterDetail[] {
  const videoArchives: TaskArchiveSource[] = listVideoArchives(ownerId).map((entry) => {
    const missing = entry.status === 'ready' && !fs.existsSync(archiveFilePath(ownerId, entry));
    return { ...entry, kind: 'video', status: missing ? 'missing' : entry.status, url: missing ? undefined : entry.localUrl };
  });
  const imageArchives: TaskArchiveSource[] = listImageArchives(ownerId).map((entry) => {
    const missing = entry.status === 'ready' && !fs.existsSync(imageArchiveFilePath(ownerId, entry));
    return { ...entry, kind: 'image', status: missing ? 'missing' : entry.status, url: missing ? undefined : entry.localUrl };
  });
  return buildTaskCenter({
    videos: listTaskHistory(ownerId), images: listImageTasks(ownerId), submissions: listGenerationSubmissions(ownerId),
    archives: [...videoArchives, ...imageArchives], transactions: getBillingSummary(scope).transactions,
    accountLabels: Object.fromEntries(listNewTokenAccounts().map((account) => [account.id, account.label])),
    platformCosts: loadNewTokenPlatformTaskCosts(),
  });
}

export function filterTaskCenter(rows: TaskCenterDetail[], filters: TaskCenterFilters): TaskCenterPage {
  const keyword = (filters.query || '').trim().toLocaleLowerCase();
  const active = (row: TaskCenterItem) => ['submitting', 'queued', 'running'].includes(row.status);
  const uncertain = (row: TaskCenterItem) => ['unknown', 'uncertain'].includes(row.status);
  const failed = (row: TaskCenterItem) => ['failed', 'cancelled', 'rejected'].includes(row.status);
  const filtered = rows.filter((row) => (!filters.kind || filters.kind === 'all' || row.kind === filters.kind)
    && (!filters.projectId || row.projectId === filters.projectId)
    && (filters.from === undefined || row.createdAt >= filters.from) && (filters.to === undefined || row.createdAt <= filters.to)
    && (!keyword || [row.prompt, row.modelLabel, row.accountLabel, row.projectName, row.taskId, row.submissionId].some((value) => value?.toLocaleLowerCase().includes(keyword)))
    && (!filters.status || filters.status === 'all' || (filters.status === 'active' ? active(row) : filters.status === 'uncertain' ? uncertain(row) : filters.status === 'failed' ? failed(row) : row.status === 'succeeded')));
  const pageSize = Math.max(1, Math.min(50, Math.floor(filters.pageSize || 20)));
  const maxPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(maxPage, Math.max(1, Math.floor(filters.page || 1)));
  let totalCost = 0;
  let platformSettledCost = 0;
  let platformSettledCount = 0;
  let localOnlyCost = 0;
  let localOnlyCount = 0;
  let zeroCostCount = 0;
  let unknownCostCount = 0;
  for (const row of filtered) {
    const cost = row.billing.effectiveCost;
    if (cost === undefined) {
      if (row.status === 'rejected') zeroCostCount += 1;
      else unknownCostCount += 1;
      continue;
    }
    if (Math.abs(cost) < 0.0001) {
      zeroCostCount += 1;
      if (row.billing.costSource === 'platform') platformSettledCount += 1;
      continue;
    }
    totalCost += cost;
    if (row.billing.costSource === 'platform') {
      platformSettledCost += cost;
      platformSettledCount += 1;
    } else {
      localOnlyCost += cost;
      localOnlyCount += 1;
    }
  }
  const costSummary: TaskCenterCostSummary = {
    totalCost: round(totalCost),
    platformSettledCost: round(platformSettledCost),
    platformSettledCount,
    localOnlyCost: round(localOnlyCost),
    localOnlyCount,
    zeroCostCount,
    unknownCostCount,
  };
  return {
    items: filtered.slice((page - 1) * pageSize, page * pageSize).map(({ submission: _submission, billingEvents: _events, resultUrl: _url, ...item }) => ({ ...item, prompt: item.prompt.slice(0, 180) })),
    total: filtered.length, page, pageSize,
    counts: { video: filtered.filter((row) => row.kind === 'video').length, image: filtered.filter((row) => row.kind === 'image').length,
      active: filtered.filter(active).length, uncertain: filtered.filter(uncertain).length, succeeded: filtered.filter((row) => row.status === 'succeeded').length, failed: filtered.filter(failed).length },
    costSummary,
  };
}
