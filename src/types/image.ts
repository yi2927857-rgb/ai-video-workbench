/** 生图（NewToken 通用模型广场：GPT Image / NanoBlana）类型定义 */

export type ImageTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

/** GET /api/image/models 返回的生图模型信息 */
export interface ImageModelInfo {
  id: string;
  label: string;
  desc: string;
  familyId: string;
  familyLabel: string;
  channelLabel: string;
  /** sync = 直接返回图片；async = 提交任务后轮询 */
  protocol: 'sync' | 'async';
  /** 模型对应的 NewToken 接入分组 */
  group: string;
  groupRatio: number;
  /** 平台点数/张 */
  pricePointsPerImage?: number;
  /** 估算人民币/张 */
  priceCnyPerImage?: number;
  /** 第 2 张参考图起的预估单张附加费 */
  priceCnyPerExtraReference?: number;
  /** 分辨率档（1k/2k/4k/默认） */
  size?: string;
  priceNote?: string;
  maxReferenceImages: number;
  ratios: string[];
  resolutions: string[];
  qualityOptions: string[];
  accountId?: string;
  accountLabel?: string;
  accountAvailability?: 'available' | 'unavailable' | 'unknown';
  billingReady?: boolean;
  disabledReason?: string;
  configured: boolean;
}

export interface CreateImageRequest {
  referenceMetadata?: import('./tasks').ReferenceInputMetadata;
  model: string;
  prompt: string;
  images: string[];
  ratio: string;
  resolution: string;
  quality: 'auto' | 'low' | 'medium' | 'high';
  /** 从项目画布提交时用于任务与归档关联，不会发送到上游。 */
  projectId?: string;
  projectName?: string;
  nodeId?: string;
}

/** 生图任务信息（异步轮询 / 同步直接返回） */
export interface ImageTaskInfo {
  id: string;
  status: ImageTaskStatus;
  imageUrl?: string;
  /** 本机归档成功后优先使用的私有文件地址。 */
  localImageUrl?: string;
  archiveStatus?: 'pending' | 'saving' | 'ready' | 'failed';
  model?: string;
  modelLabel?: string;
  prompt?: string;
  createdAt?: string;
  updatedAt?: string;
  error?: { message?: string };
}
