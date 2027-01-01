import type { HistoryEntry } from '../types/video';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || `任务历史请求失败（HTTP ${response.status}）`);
  return body as T;
}

export async function fetchTaskHistory(): Promise<HistoryEntry[]> {
  const body = await request<{ history?: HistoryEntry[] }>('/api/video/history');
  return body.history || [];
}

export async function importLegacyTaskHistory(history: HistoryEntry[]): Promise<HistoryEntry[]> {
  const body = await request<{ history?: HistoryEntry[] }>('/api/video/history/import', {
    method: 'POST',
    body: JSON.stringify({ history }),
  });
  return body.history || [];
}

export async function saveTaskHistory(entry: HistoryEntry): Promise<HistoryEntry> {
  const body = await request<{ entry: HistoryEntry }>(`/api/video/history/${encodeURIComponent(entry.taskId)}`, {
    method: 'PUT',
    body: JSON.stringify(entry),
  });
  return body.entry;
}

export async function clearServerTaskHistory(): Promise<void> {
  await request<{ ok: boolean }>('/api/video/history', { method: 'DELETE' });
}
