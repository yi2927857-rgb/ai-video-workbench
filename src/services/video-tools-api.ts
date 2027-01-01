import type { EnhancementTarget } from '../utils/video-enhancement-source';
import type { FrameChoice, VideoCrop, VideoToolOutput, VideoToolSource } from '../types/video-tools';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/video-tools${path}`, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(response.status === 404 ? '当前入口尚未加载视频工具，请先保存画布，再从桌面快捷方式重新打开（本机兼容入口3308）' : data.error || '本机视频处理未完成');
  return data as T;
}
export async function prepareVideoToolSource(target: EnhancementTarget): Promise<VideoToolSource> {
  const videoUrl = target.videoUrl || '';
  if (/^data:video\//.test(videoUrl) || videoUrl.startsWith(`blob:${window.location.origin}/`)) {
    const file = await (await fetch(videoUrl)).blob();
    if (file.size > 200 * 1024 * 1024) throw new Error('导入视频超过当前200MiB处理限制');
    return (await request<{ source: VideoToolSource }>('/upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Video-Mime': file.type.split(';')[0] }, body: file })).source;
  }
  return (await request<{ source: VideoToolSource }>('/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) })).source;
}
export const processVideo = (sourceId: string, body: { kind: 'frame' | 'clip' | 'crop' | 'audio'; frame?: FrameChoice; time?: number; start?: number; end?: number; crop?: VideoCrop }) => request<{ output: VideoToolOutput }>(`/sources/${sourceId}/process`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const fetchVideoToolOutputs = (sourceId: string) => request<{ outputs: VideoToolOutput[] }>(`/sources/${sourceId}/outputs`);
