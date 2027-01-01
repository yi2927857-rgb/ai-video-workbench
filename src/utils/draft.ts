import type { ReferenceAsset, VideoMode, VideoParams } from '../types/video';

const KEY = 'ai-video-workbench:draft:v1';

export interface WorkbenchDraft {
  modelId?: string;
  mode: VideoMode;
  prompt: string;
  params: VideoParams;
  images: ReferenceAsset[];
  audios: ReferenceAsset[];
}

function isMode(value: unknown): value is VideoMode {
  return value === 'text2video' || value === 'image2video' || value === 'full-reference';
}

function validAsset(value: unknown): value is ReferenceAsset {
  if (!value || typeof value !== 'object') return false;
  const asset = value as Partial<ReferenceAsset>;
  return typeof asset.id === 'string'
    && typeof asset.displayName === 'string'
    && (asset.type === 'image' || asset.type === 'audio')
    && typeof asset.fileName === 'string'
    && typeof asset.mimeType === 'string'
    && typeof asset.data === 'string';
}

export function loadDraft(): Partial<WorkbenchDraft> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const value = JSON.parse(raw) as Partial<WorkbenchDraft>;
    return {
      modelId: typeof value.modelId === 'string' ? value.modelId : undefined,
      mode: isMode(value.mode) ? value.mode : undefined,
      prompt: typeof value.prompt === 'string' ? value.prompt : undefined,
      params: value.params && typeof value.params === 'object' ? value.params : undefined,
      images: Array.isArray(value.images) ? value.images.filter(validAsset) : undefined,
      audios: Array.isArray(value.audios) ? value.audios.filter(validAsset) : undefined,
    };
  } catch {
    return {};
  }
}

/** 草稿仅保存在当前电脑浏览器，不会上传服务器或发送给模型平台。 */
export function saveDraft(draft: WorkbenchDraft): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(draft));
    return true;
  } catch {
    // 图片/音频 Base64 过大时可能超过浏览器配额；不影响生成和历史记录。
    return false;
  }
}

export function clearDraft(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 存储不可用时静默忽略 */
  }
}
