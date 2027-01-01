import type { CreateVideoTaskRequest, VideoModelInfo, VideoTaskInfo } from '../types/video';
import { submitGeneration } from './generation-submission';
import { prepareVideoReferenceImage } from '../utils/prepare-video-image';

/** 前端 → 本地 API 的统一请求封装（错误信息直接透传服务端中文提示） */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
  } catch {
    throw new Error('无法连接本地 API 服务，请确认已运行 npm run dev（或 npm start）');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* 非 JSON 响应 */
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error;
    throw new Error(msg || `请求失败 (HTTP ${res.status})`);
  }
  return data as T;
}

/** GET /api/video/models —— 模型配置列表 */
export async function fetchModels(signal?: AbortSignal): Promise<VideoModelInfo[]> {
  const data = await request<{ models: VideoModelInfo[] }>('/api/video/models', { signal, cache: 'no-store' });
  return data.models || [];
}

/** POST /api/video/tasks —— 创建任务 */
export async function createVideoTask(
  body: CreateVideoTaskRequest,
): Promise<{ taskId: string; requestId?: string }> {
  const images: string[] = [];
  for (const [index, image] of body.images.entries()) {
    try { images.push((await prepareVideoReferenceImage(image)).dataUrl); }
    catch (error) {
      throw new Error(`参考图片${index + 1}：${error instanceof Error ? error.message : '处理失败，未提交生成任务'}`);
    }
  }
  return submitGeneration<{ taskId: string; requestId?: string }>(
    'video', '/api/video/tasks', { ...body, images } as unknown as Record<string, unknown>,
  );
}

/** GET /api/video/tasks/:id —— 查询任务状态 */
export async function fetchVideoTask(taskId: string): Promise<VideoTaskInfo> {
  return request<VideoTaskInfo>(`/api/video/tasks/${encodeURIComponent(taskId)}`);
}

export function taskStatusLabel(status: string): string {
  const map: Record<string, string> = {
    queued: '排队中',
    running: '生成中',
    succeeded: '已完成',
    failed: '失败',
    cancelled: '已取消',
    unknown: '未知',
  };
  return map[status] || status;
}
