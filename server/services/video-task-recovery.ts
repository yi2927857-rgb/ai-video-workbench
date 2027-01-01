import { ArkError, getGenerationTask } from './ark-client.ts';
import {
  getNewTokenOfficialTask,
  getNewTokenTask,
  NewTokenError,
} from './newtoken-client.ts';
import { getExpenseByTaskId, refundFailedTask } from './billing-store.ts';
import { queueVideoArchive } from './video-archive.ts';
import { getTaskHistory, listRecoverableTaskHistory, upsertTaskHistory } from './task-history-store.ts';
import { settleNewTokenTaskUsage } from './newtoken-task-billing.ts';
import type { StoredTaskHistoryEntry, StoredTaskStatus } from './task-history-store.ts';

const POLL_INTERVAL_MS = 15_000;
const MAX_PER_CYCLE = 8;
let running = false;
let timer: ReturnType<typeof setInterval> | undefined;

function parseScopedId(taskId: string, prefix: 'nt:' | 'nto:'): { accountId: string; upstreamId: string } {
  const rest = taskId.slice(prefix.length);
  const separator = rest.indexOf(':');
  return separator < 0
    ? { accountId: 'primary', upstreamId: rest }
    : { accountId: rest.slice(0, separator) || 'primary', upstreamId: rest.slice(separator + 1) };
}

function metadata(entry: StoredTaskHistoryEntry, billing?: ReturnType<typeof getExpenseByTaskId>) {
  return {
    modelId: entry.modelId || billing?.modelId,
    modelLabel: entry.modelLabel || billing?.modelLabel,
    prompt: entry.prompt,
    projectId: entry.projectId,
    projectName: entry.projectName,
    nodeId: entry.nodeId,
    durationSeconds: entry.durationSeconds || billing?.durationSeconds,
    ratio: entry.ratio,
    resolution: entry.resolution,
    estimatedPoints: entry.estimatedPoints ?? billing?.estimatedAmount ?? billing?.amount,
    actualPoints: billing?.actualAmount ?? entry.actualPoints,
    coverUrl: entry.coverUrl,
  };
}

function normalizeStatus(status: string | undefined): StoredTaskStatus {
  const value = (status || 'unknown').toLowerCase();
  if (['queued', 'pending', 'created'].includes(value)) return 'queued';
  if (['processing', 'in_progress', 'running'].includes(value)) return 'running';
  if (['succeeded', 'completed', 'complete', 'success'].includes(value)) return 'succeeded';
  if (['failed', 'expired'].includes(value)) return 'failed';
  if (['cancelled', 'canceled'].includes(value)) return 'cancelled';
  return 'unknown';
}

async function pollOne(ownerId: string, entry: StoredTaskHistoryEntry): Promise<void> {
  const current = getTaskHistory(ownerId, entry.taskId);
  if (!current?.recoveryEnabled || !['queued', 'running', 'unknown'].includes(current.status)) return;
  const scope = current.billingScope || undefined;
  let status: StoredTaskStatus = 'unknown';
  let remoteUrl: string | undefined;
  let coverUrl = current.coverUrl;
  let requestId = current.requestId;
  let totalTokens = 0;
  let upstreamError: string | undefined;
  try {
    if (current.taskId.startsWith('nto:')) {
      const { accountId, upstreamId } = parseScopedId(current.taskId, 'nto:');
      const raw = await getNewTokenOfficialTask(upstreamId, accountId);
      status = normalizeStatus(raw.status);
      remoteUrl = raw.content?.video_url || undefined;
      upstreamError = raw.error?.message;
      totalTokens = Number(raw.usage?.total_tokens || 0);
    } else if (current.taskId.startsWith('nt:') || current.taskId.startsWith('task_')) {
      const { accountId, upstreamId } = current.taskId.startsWith('nt:')
        ? parseScopedId(current.taskId, 'nt:')
        : { accountId: 'primary', upstreamId: current.taskId };
      const raw = await getNewTokenTask(upstreamId, accountId);
      status = normalizeStatus(raw.status);
      remoteUrl = raw.video_url || raw.url || raw.output?.find((item) => item?.type === 'video' && item.url)?.url
        || raw.result?.video_url || raw.result?.url || raw.metadata?.result_urls?.[0] || undefined;
      upstreamError = raw.error?.message;
    } else {
      const raw = await getGenerationTask(current.taskId);
      status = normalizeStatus(raw.status);
      remoteUrl = raw.content?.video_url_hd || raw.content?.video_url || undefined;
      coverUrl = raw.content?.cover_url || coverUrl;
      requestId = raw.requestId || requestId;
      upstreamError = raw.error?.message;
    }

    if (status === 'failed' || status === 'cancelled') {
      refundFailedTask(current.taskId, scope);
    }
    if (status === 'succeeded' && current.taskId.startsWith('nto:') && totalTokens > 0) {
      settleNewTokenTaskUsage(current.taskId, totalTokens, scope);
    }
    const billing = getExpenseByTaskId(current.taskId, scope);
    const nextPatch: Partial<StoredTaskHistoryEntry> & { taskId: string } = {
      ...current,
      status,
      videoUrl: remoteUrl || current.videoUrl,
      coverUrl,
      requestId,
      error: status === 'failed' || status === 'cancelled' ? upstreamError || '上游报告任务失败' : undefined,
      actualPoints: billing?.actualAmount ?? current.actualPoints,
      checkedAt: Date.now(),
      pollErrors: 0,
      queryUnavailable: false,
      queryError: '',
      nextPollAt: status === 'queued' || status === 'running' || status === 'unknown' ? Date.now() + POLL_INTERVAL_MS : undefined,
      updatedAt: Date.now(),
    };
    if (status === 'succeeded' && remoteUrl) queueVideoArchive(ownerId, current.taskId, remoteUrl, metadata(nextPatch as StoredTaskHistoryEntry, billing));
    upsertTaskHistory(ownerId, nextPatch);
  } catch (error) {
    const failures = (current.pollErrors || 0) + 1;
    const backoff = Math.min(POLL_INTERVAL_MS * 2 ** Math.min(failures, 4), 180_000);
    upsertTaskHistory(ownerId, {
      ...current,
      checkedAt: Date.now(),
      nextPollAt: Date.now() + backoff,
      pollErrors: failures,
      queryUnavailable: true,
      queryError: error instanceof Error ? error.message.slice(0, 1_000) : '状态查询暂时失败',
      // Keep status and error unchanged: a failed GET is not a failed generation.
      updatedAt: Date.now(),
    });
    if (!(error instanceof ArkError) && !(error instanceof NewTokenError)) {
      console.warn('[video-task-recovery] 状态查询暂时失败，稍后重试:', error instanceof Error ? error.message : error);
    }
  }
}

async function runCycle(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const tasks = listRecoverableTaskHistory().slice(0, MAX_PER_CYCLE);
    for (const { ownerId, entry } of tasks) await pollOne(ownerId, entry);
  } catch (error) {
    console.error('[video-task-recovery] 任务恢复轮询异常:', error);
  } finally { running = false; }
}

/** 只执行上游只读状态查询，服务重启后接管明确登记的生成任务。 */
export function startVideoTaskRecovery(): void {
  if (timer) return;
  void runCycle();
  timer = setInterval(() => void runCycle(), POLL_INTERVAL_MS);
  timer.unref?.();
}
