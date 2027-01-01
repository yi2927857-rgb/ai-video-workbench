import type { EnhancementJob, EnhancementResolution, EnhancementSettings, EnhancementTier } from '../types/enhancement';
async function request<T>(url: string, body?: object, setup = false): Promise<T> {
  const response = await fetch(`/api/enhancement${url}`, { ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', ...(setup ? { 'X-Workbench-Setup': '1' } : {}) }, body: JSON.stringify(body) } : {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '无法连接视频增强服务');
  return data;
}
export const fetchEnhancementSettings = () => request<EnhancementSettings>('/settings');
export const saveEnhancementKey = (apiKey: string) => request('/settings', { apiKey }, true);
export const fetchEnhancements = () => request<{ jobs: EnhancementJob[] }>('/jobs');
export interface EnhancementQuote { duration: number; width: number; height: number; estimatedCny: number; tier: EnhancementTier; resolution: EnhancementResolution; fps: number; }
export const quoteEnhancement = (sourceArchiveId: string, tier: EnhancementTier, resolution: EnhancementResolution) => request<EnhancementQuote>('/quote', { sourceArchiveId, tier, resolution });
export const submitEnhancement = (sourceArchiveId: string, tier: EnhancementTier, resolution: EnhancementResolution, maxCny: number) => request<{ job: EnhancementJob }>('/jobs', { sourceArchiveId, tier, resolution, maxCny });
export const refreshEnhancement = (id: string, retryArchive = false) => request(`/jobs/${encodeURIComponent(id)}/refresh`, { retryArchive });
