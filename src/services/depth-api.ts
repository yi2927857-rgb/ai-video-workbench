import type { DepthJob, DepthPreset, DepthSettings } from '../types/depth';
async function request<T>(path: string, body?: object): Promise<T> {
  const controller = new AbortController(), timer = window.setTimeout(() => controller.abort(), body ? 15000 : 8000);
  try {
    const response = await fetch(`/api/depth${path}`, { ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' as const }), signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(response.status === 404 ? '当前入口还未加载本机深度功能，请先保存画布，再从桌面重新打开新版入口' : data.error || '无法读取本机深度任务');
    return data as T;
  } catch (error) {
    if (controller.signal.aborted) throw new Error(body ? '本机提交响应超时，任务是否创建仍在查询，请勿连续点击；不会自动重新提交。' : '本机任务状态读取超时，稍后会继续查询；不会重新创建任务。');
    throw error;
  } finally { window.clearTimeout(timer); }
}
export const fetchDepthSettings = () => request<DepthSettings>('/settings');
export const fetchDepthJobs = (sourceId: string) => request<{ jobs: DepthJob[] }>(`/jobs?sourceId=${encodeURIComponent(sourceId)}`);
export const submitDepth = (sourceId: string, preset: DepthPreset) => request<{ job: DepthJob }>('/jobs', { sourceId, preset });
export const retryDepth = (id: string) => request<{ job: DepthJob }>(`/jobs/${id}/retry`, {});
export const cancelDepth = (id: string) => request<{ job: DepthJob }>(`/jobs/${id}/cancel`, {});
