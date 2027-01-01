import type { TaskCenterDetail, TaskCenterFilters, TaskCenterPage } from '../types/tasks';

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || '任务记录暂时无法读取');
  return body as T;
}

export async function fetchTaskCenter(filters: TaskCenterFilters, signal?: AbortSignal): Promise<TaskCenterPage> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') query.set(key, String(value));
  const body = await request<TaskCenterPage>(`/api/tasks?${query}`, signal);
  if (!body || !Array.isArray(body.items) || !body.counts || !Number.isFinite(body.total) || !Number.isFinite(body.page) || !Number.isFinite(body.pageSize)) {
    throw new Error('任务列表格式异常，请刷新记录；原任务未被改动');
  }
  return body;
}

export async function fetchTaskCenterDetail(id: string, signal?: AbortSignal): Promise<TaskCenterDetail> {
  const body = await request<{ task: TaskCenterDetail }>(`/api/tasks/${encodeURIComponent(id)}`, signal);
  if (!body?.task || body.task.id !== id || !body.task.archive || !body.task.billing || !Array.isArray(body.task.billingEvents) || !body.task.parameters) {
    throw new Error('任务详情格式异常，请刷新记录；原任务未被改动');
  }
  return body.task;
}
