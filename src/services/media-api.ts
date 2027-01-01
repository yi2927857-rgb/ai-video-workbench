export interface ArchivedVideo {
  id: string;
  taskId: string;
  status: 'pending' | 'saving' | 'ready' | 'failed';
  createdAt: string;
  updatedAt: string;
  size?: number;
  error?: string;
  localUrl?: string;
  modelId?: string;
  modelLabel?: string;
  prompt?: string;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  durationSeconds?: number;
  ratio?: string;
  resolution?: string;
  estimatedPoints?: number;
  actualPoints?: number;
  coverUrl?: string;
}

export interface ArchivedImage {
  id: string;
  taskId: string;
  status: 'pending' | 'saving' | 'ready' | 'failed';
  createdAt: string;
  updatedAt: string;
  size?: number;
  mimeType?: string;
  error?: string;
  localUrl?: string;
  modelId?: string;
  modelLabel?: string;
  prompt?: string;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  ratio?: string;
  resolution?: string;
  estimatedPoints?: number;
}
export async function fetchArchivedVideos(): Promise<ArchivedVideo[]> {
  const response = await fetch('/api/media/archive'); const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || '无法读取本地视频库');
  return (body as { videos?: ArchivedVideo[] }).videos || [];
}
export async function deleteArchivedVideo(id: string): Promise<void> {
  const response = await fetch(`/api/media/archive/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok) throw new Error('删除本地视频失败');
}
export async function retryArchivedVideo(id: string): Promise<void> {
  const response = await fetch(`/api/media/archive/${encodeURIComponent(id)}/retry`, { method: 'POST' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || '重试保存视频失败');
}

export async function fetchArchivedImages(): Promise<ArchivedImage[]> {
  const response = await fetch('/api/media/image-archive'); const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || '无法读取本地图片库');
  return (body as { images?: ArchivedImage[] }).images || [];
}

export async function deleteArchivedImage(id: string): Promise<void> {
  const response = await fetch(`/api/media/image-archive/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok) throw new Error('删除本地图片失败');
}
export async function retryArchivedImage(id: string): Promise<void> {
  const response = await fetch(`/api/media/image-archive/${encodeURIComponent(id)}/retry`, { method: 'POST' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || '重试保存图片失败');
}
