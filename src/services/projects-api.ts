import type { CanvasSnapshot } from '../utils/canvas-storage';

export interface ProjectInfo {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  nodeCount: number;
  readOnly?: boolean;
  isOwner?: boolean;
  ownerName?: string;
  sharedWithTeam?: boolean;
  canShare?: boolean;
}

export interface ProjectDetail extends ProjectInfo {
  snapshot: CanvasSnapshot;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || `请求失败（HTTP ${response.status}）`);
  return body as T;
}

export async function fetchProjects(): Promise<ProjectInfo[]> {
  return (await request<{ projects: ProjectInfo[] }>('/api/projects')).projects || [];
}

export async function fetchProject(id: string): Promise<ProjectDetail> {
  return (await request<{ project: ProjectDetail }>(`/api/projects/${encodeURIComponent(id)}`)).project;
}

export async function createProject(name: string, snapshot?: CanvasSnapshot): Promise<ProjectInfo> {
  return (await request<{ project: ProjectInfo }>('/api/projects', { method: 'POST', body: JSON.stringify({ name, snapshot }) })).project;
}

export async function renameProject(id: string, name: string): Promise<ProjectInfo> {
  return (await request<{ project: ProjectInfo }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) })).project;
}

export async function deleteProject(id: string): Promise<void> {
  await request(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function setProjectShared(id: string, sharedWithTeam: boolean): Promise<ProjectInfo> {
  return (await request<{ project: ProjectInfo }>(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ sharedWithTeam }),
  })).project;
}
