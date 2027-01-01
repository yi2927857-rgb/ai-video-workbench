import {
  NewTokenError,
  getNewTokenImageTask,
} from './newtoken-client.ts';
import { refundFailedTask } from './billing-store.ts';
import { getImageArchive, queueImageArchive } from './image-archive.ts';
import { getImageTask, listPendingImageTasks, upsertImageTask, type StoredImageTask } from './image-task-store.ts';

const POLL_INTERVAL_MS = 15_000;
const MAX_PER_CYCLE = 8;
let running = false;
let timer: ReturnType<typeof setInterval> | undefined;

function normalizeStatus(raw: string): StoredImageTask['status'] {
  const normalized = raw.toLowerCase();
  if (['queued', 'pending', 'created'].includes(normalized)) return 'queued';
  if (['in_progress', 'processing', 'running'].includes(normalized)) return 'running';
  if (['succeeded', 'completed', 'complete', 'success'].includes(normalized)) return 'succeeded';
  if (['failed', 'expired'].includes(normalized)) return 'failed';
  if (['cancelled', 'canceled'].includes(normalized)) return 'cancelled';
  return 'unknown';
}

function resultUrl(raw: Record<string, unknown>): string | undefined {
  const output = Array.isArray(raw.output) ? raw.output as Array<{ url?: string }> : [];
  const images = Array.isArray(raw.images) ? raw.images as Array<{ url?: string } | string> : [];
  const firstImage = images[0];
  return (raw.image_url || raw.url || raw.video_url || output.find((item) => item?.url)?.url
    || (firstImage && typeof firstImage === 'object' ? firstImage.url : undefined)
    || (raw.result && typeof raw.result === 'object' ? (raw.result as { url?: string }).url : undefined)
    || (raw.metadata && typeof raw.metadata === 'object' ? (raw.metadata as { result_urls?: string[] }).result_urls?.[0] : undefined)) as string | undefined;
}

async function pollOne(task: StoredImageTask): Promise<void> {
  const current = getImageTask(task.ownerId, task.taskId);
  if (!current || !['queued', 'running', 'unknown'].includes(current.status)) return;
  if ((current.nextPollAt || 0) > Date.now()) return;
  const { upstreamId, accountId } = parseTaskId(current.taskId);
  try {
    const raw = await getNewTokenImageTask(upstreamId, accountId) as unknown as Record<string, unknown>;
    const status = normalizeStatus(String(raw.status || 'unknown'));
    const url = resultUrl(raw);
    const rawError = raw.error && typeof raw.error === 'object' ? raw.error as { message?: string } : undefined;
    let localUrl = current.localUrl;
    let archiveId = current.archiveId;
    if (status === 'succeeded' && url) {
      const archive = queueImageArchive(current.ownerId, current.taskId, url, {
        modelId: current.modelId,
        modelLabel: current.modelLabel,
        prompt: current.prompt,
        projectId: current.projectId,
        projectName: current.projectName,
        nodeId: current.nodeId,
        ratio: current.ratio,
        resolution: current.resolution,
        estimatedPoints: current.estimatedPoints,
      });
      archiveId = archive.id;
      localUrl = `/api/media/image-archive/${archive.id}/file`;
    }
    const next = upsertImageTask(current.ownerId, {
      ...current,
      status,
      remoteUrl: url || current.remoteUrl,
      localUrl,
      archiveId,
      error: status === 'failed' || status === 'cancelled' ? rawError?.message || `上游任务${status === 'failed' ? '失败' : '已取消'}` : undefined,
      checkedAt: new Date().toISOString(),
      nextPollAt: status === 'succeeded' || status === 'failed' || status === 'cancelled' ? undefined : Date.now() + POLL_INTERVAL_MS,
      pollErrors: 0,
      updatedAt: new Date().toISOString(),
    });
    if (next.status === 'failed' || next.status === 'cancelled') {
      try { refundFailedTask(next.taskId, next.billingScope); }
      catch (error) { console.error('[image-task-recovery] 本地失败任务退款记录失败:', error); }
    }
  } catch (error) {
    // 查询失败只改变下次查询时间，不得把任务改成生成失败或触发退款。
    const failures = (current.pollErrors || 0) + 1;
    const backoff = Math.min(POLL_INTERVAL_MS * 2 ** Math.min(failures, 4), 180_000);
    upsertImageTask(current.ownerId, {
      ...current,
      checkedAt: new Date().toISOString(),
      nextPollAt: Date.now() + backoff,
      pollErrors: failures,
      error: error instanceof NewTokenError ? error.message : '暂时无法查询，工作台将自动重试',
      updatedAt: new Date().toISOString(),
    });
  }
}

function parseTaskId(taskId: string): { accountId: string; upstreamId: string } {
  const rest = taskId.startsWith('img:') ? taskId.slice(4) : taskId;
  const separator = rest.indexOf(':');
  if (separator < 0) return { accountId: 'primary', upstreamId: rest };
  return { accountId: rest.slice(0, separator) || 'primary', upstreamId: rest.slice(separator + 1) };
}

async function runCycle(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const due = listPendingImageTasks().filter((task) => (task.nextPollAt || 0) <= Date.now()).slice(0, MAX_PER_CYCLE);
    for (const task of due) await pollOne(task);
  } catch (error) {
    console.error('[image-task-recovery] 任务恢复轮询异常:', error);
  } finally { running = false; }
}

/** 只做上游 GET 状态查询；服务重启后会自动接管尚未结束的生图任务。 */
export function startImageTaskRecovery(): void {
  if (timer) return;
  void runCycle();
  timer = setInterval(() => void runCycle(), POLL_INTERVAL_MS);
  timer.unref?.();
}

export function stopImageTaskRecovery(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}

export function imageTaskResponse(task: StoredImageTask): Record<string, unknown> {
  const archived = task.archiveId ? getImageArchive(task.ownerId, task.archiveId) : undefined;
  return {
    id: task.taskId,
    taskId: task.taskId,
    status: task.status,
    imageUrl: archived?.status === 'ready' ? `/api/media/image-archive/${archived.id}/file` : task.remoteUrl,
    localImageUrl: archived?.status === 'ready' ? `/api/media/image-archive/${archived.id}/file` : undefined,
    archiveStatus: archived?.status,
    error: task.error ? { message: task.error } : undefined,
    model: task.modelId,
    modelLabel: task.modelLabel,
    prompt: task.prompt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}
