import type { CreateImageRequest, ImageModelInfo, ImageTaskInfo } from '../types/image';
import { GenerationApiError, submitGeneration } from './generation-submission';

export class ImageApiError extends Error {
  readonly code?: string;
  readonly fallbackModelId?: string;

  constructor(message: string, payload?: { code?: string; fallbackModelId?: string }) {
    super(message);
    this.name = 'ImageApiError';
    this.code = payload?.code;
    this.fallbackModelId = payload?.fallbackModelId;
  }
}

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
    const payload = data as { error?: string; code?: string; fallbackModelId?: string } | null;
    throw new ImageApiError(payload?.error || `请求失败 (HTTP ${res.status})`, payload || undefined);
  }
  return data as T;
}

/** GET /api/image/models —— 生图模型列表（服务端已按性价比排序） */
export async function fetchImageModels(): Promise<ImageModelInfo[]> {
  const data = await request<{ models: ImageModelInfo[] }>('/api/image/models');
  return data.models || [];
}

/** POST /api/image/generate —— 生成一张图（同步返回 imageUrl；异步返回 taskId） */
export async function generateImage(body: CreateImageRequest): Promise<ImageTaskInfo & { taskId?: string }> {
  try {
    return await submitGeneration<ImageTaskInfo & { taskId?: string }>(
      'image', '/api/image/generate', body as unknown as Record<string, unknown>,
    );
  } catch (error) {
    if (error instanceof GenerationApiError) {
      throw new ImageApiError(error.message, { code: error.code, fallbackModelId: error.fallbackModelId });
    }
    throw error;
  }
}

/** GET /api/image/tasks/:id —— 轮询异步生图任务 */
export async function fetchImageTask(taskId: string): Promise<ImageTaskInfo> {
  return request<ImageTaskInfo>(`/api/image/tasks/${encodeURIComponent(taskId)}`);
}

export async function fetchImageHistory(): Promise<ImageTaskInfo[]> {
  const data = await request<{ history?: ImageTaskInfo[] }>('/api/image/history');
  return data.history || [];
}
