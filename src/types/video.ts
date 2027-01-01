/** 视频生成相关类型定义（前端与本地 API 的契约） */

/** 生成模式：文生视频 / 图生视频 / 全能参考（三个模式共用同一后端任务接口） */
export type VideoMode = 'text2video' | 'image2video' | 'full-reference';

export type VideoTaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

export interface VideoModelCapabilities {
  ratios: string[];
  resolutions: string[];
  /** 视频时长范围（秒，整数，step 步进）——前端滑杆按此配置自由选择 */
  duration: { min: number; max: number; step: number };
  /** 供应商返回离散可选时长时，不允许用连续滑杆补造选项。 */
  durationOptions?: number[];
  /** 是否支持生成原生音频（generate_audio；与「参考音频」无关） */
  audio: boolean;
  /** 参考图片数量上限（张） */
  maxReferenceImages: number;
  /** 参考视频数量上限（段）；未声明的渠道为 0 */
  maxReferenceVideos?: number;
  /** 参考音频数量上限（段） */
  maxReferenceAudios: number;
  /** 单段参考音频最短时长（秒） */
  minReferenceAudioDuration: number;
  /** 单段参考音频最长时长（秒） */
  maxReferenceAudioDuration: number;
  /** 全部参考音频总时长上限（秒） */
  maxTotalReferenceAudioDuration: number;
}

/** GET /api/video/models 返回的模型信息 */
export interface VideoModelInfo {
  id: string;
  label: string;
  desc: string;
  modelId: string | null;
  endpointId: string | null;
  /** 是否已在控制台核实（配置文件中 verified 标记） */
  verified: boolean;
  /** 是否已填入可用的 model 值 */
  configured: boolean;
  /** 当前 NewToken API Key 的 /v1/models 目录是否列出该兼容渠道；官方任务协议不使用此字段。 */
  accountAvailability?: 'available' | 'unavailable' | 'unknown';
  /** 当前模型条目使用的服务端 API 分组；不包含密钥。 */
  accountId?: string;
  accountLabel?: string;
  /** 所属平台：火山方舟官方 / NewToken 中转 */
  provider?: 'ark' | 'newtoken' | 'zongheng';
  /** NewToken 内部的实际协议类型；用于让页面明确区分两条 API。 */
  apiProtocol?: 'videos' | 'official-tasks' | 'zongheng-videos';
  /** 同一模型不同供应渠道的分组标识与展示名。 */
  familyId?: string;
  familyLabel?: string;
  channelLabel?: string;
  /** 平台近期成功率（百分比）；未公布时为空。 */
  successRate?: number;
  /** 当前工作台对该渠道的真实生成结果。 */
  localTestStatus?: 'passed' | 'failed';
  /** 价格（人民币/秒，估算参考价） */
  priceCnyPerSecond?: number;
  /** NewToken 平台积分/秒 */
  pricePointsPerSecond?: number;
  /** 计费方式；Token 模型按任务返回的 usage.total_tokens 最终结算。 */
  billingMode?: 'per-second' | 'per-million-tokens' | 'per-request';
  priceCnyPerRequest?: number;
  /** 人民币/百万 Token。 */
  priceCnyPerMillionTokens?: number;
  /** Token price tiers, selected according to output resolution. */
  priceCnyPerMillionTokensByResolution?: Record<string, number>;
  /** Token price tiers when the request includes reference video. */
  priceCnyPerMillionTokensWithVideoRefByResolution?: Record<string, number>;
  /** 仅用于按时长显示预估费用；实际费用以任务 usage.total_tokens 为准。 */
  estimatedTokensPerSecond?: number;
  estimatedTokensPerSecondByResolution?: Record<string, number>;
  /** 已知场景下的 30 秒费用估算，不代表固定价格。 */
  estimatedCostCny30s?: number;
  /** 价格说明文字 */
  priceNote?: string;
  /** 账单实证的时效性；unverified 仅为旧配置估算，不能当作已核价。 */
  priceConfidence?: 'observed' | 'stale' | 'unverified' | 'group-estimate';
  capabilities: VideoModelCapabilities;
}

/** 生成参数（对应官方顶层字段 ratio / duration / resolution / generate_audio / watermark） */
export interface VideoParams {
  ratio: string;
  resolution: string;
  duration: number;
  /** 官方字段 generate_audio：是否让 Seedance 为输出视频生成声音（与参考音频无关） */
  generateAudio: boolean;
  watermark: boolean;
}

/**
 * 统一参考素材结构。
 * - id：每个素材的唯一 ID（生成编号/删除时用于精确定位，编号不会因删除而错位）
 * - displayName：人类可读编号（图片1 / 音频1），上传时分配后不再改变
 * - type：image / audio（预留 video）
 * - data：base64 data URL（'' 表示仍在读取，读取完成后填充）
 * - duration：音频时长（秒），元数据读取后填充
 */
export interface ReferenceAsset {
  id: string;
  displayName: string;
  type: 'image' | 'audio';
  fileName: string;
  mimeType: string;
  data: string;
  duration?: number;
  /** 图片因超出上游宽高比限制而被本地自动补边时的处理信息。 */
  imageTransform?: {
    kind: 'auto-pad';
    originalWidth: number;
    originalHeight: number;
    outputWidth: number;
    outputHeight: number;
  };
}

/** POST /api/video/tasks 请求体 */
export interface CreateVideoTaskRequest {
  referenceMetadata?: import('./tasks').ReferenceInputMetadata;
  model: string;
  mode: VideoMode;
  prompt: string;
  /** 参考图片 data URL（按「图片N」编号顺序） */
  images: string[];
  /** 参考音频（按「音频N」编号顺序） */
  audios: Array<{ dataUrl: string; duration?: number }>;
  /** 参考视频（按「视频N」编号顺序） */
  videos: string[];
  /** 已认证（Active）的 AI 人物资产（按「人物N」顺序），生成时以官方 Asset ID 引用 */
  persons: Array<{ displayName: string; assetId: string }>;
  parameters: VideoParams;
  /** 从项目画布提交时携带；只用于本机历史归档，不会发给上游。 */
  projectId?: string;
  projectName?: string;
  nodeId?: string;
}

/** GET /api/video/tasks/:id 返回的任务信息（已归一化） */
export interface VideoTaskInfo {
  id: string;
  status: VideoTaskStatus;
  /** 火山方舟 Request ID（技术支持定位用；创建与查询请求均可能返回） */
  requestId?: string;
  content?: {
    videoUrl?: string;
    videoUrlHd?: string;
    /** 服务器已自动归档的本地副本；存在时优先播放，避免上游链接过期。 */
    localVideoUrl?: string;
    coverUrl?: string;
  };
  error?: { code?: string; message?: string };
  createdAt?: string;
  updatedAt?: string;
}

/** 本机服务器持久化的任务历史；localStorage 只作为旧数据迁移和离线缓存。 */
export interface HistoryEntry {
  taskId: string;
  modelId?: string;
  modelLabel: string;
  mode: VideoMode;
  prompt: string;
  status: VideoTaskStatus;
  /** 创建任务时的方舟 Request ID */
  requestId?: string;
  videoUrl?: string;
  coverUrl?: string;
  createdAt: number;
  updatedAt?: number;
  /** 从哪个项目画布发起；旧历史可为空。 */
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  ratio?: string;
  resolution?: string;
  durationSeconds?: number;
  estimatedPoints?: number;
  actualPoints?: number;
  error?: string;
  /** 状态查询暂时失败时仍然保留上游任务状态，不等于生成失败。 */
  queryUnavailable?: boolean;
  queryError?: string;
}

/* ========== AI 虚拟人物资产（人物库） ========== */

/**
 * 人物资产状态机：
 * - idle      未提交（仅本地填写，尚未调用 CreateAsset）
 * - submitting 提交中（CreateAsset 请求已发出）
 * - processing 处理中（方舟 Processing，轮询中）
 * - active    可用（方舟 Status === Active，可被 Seedance 引用）
 * - failed    失败（方舟 Failed / 接口错误）
 */
export type PersonAssetStatus = 'idle' | 'submitting' | 'processing' | 'active' | 'failed';

/**
 * AI 虚拟人物资产（本地人物库条目）。
 * status 的「active」必须来自火山方舟官方 Status === Active，
 * 绝不允许本地伪造；arkStatus 保留方舟原始状态。
 */
export interface VirtualPersonAsset {
  /** 本地唯一 id */
  id: string;
  /** 人物序号（人物1 / 人物2…，独立于图片/音频编号） */
  seq: number;
  /** 展示名：人物N */
  displayName: string;
  /** 用户自定义名称（如「小雨」） */
  name: string;
  /** 本地预览图 data URL（仅本地展示；生成时不用它当参考图） */
  preview: string;
  /** 火山方舟 Asset ID（CreateAsset 成功后返回；未创建为 null） */
  assetId: string | null;
  /** 前端状态机 */
  status: PersonAssetStatus;
  /** 火山方舟原始状态（Processing / Active / Failed） */
  arkStatus?: string;
  /** 失败/错误中文说明 */
  error?: string;
  /** 火山方舟 Request ID（排查用） */
  requestId?: string;
  /** 是否为模拟模式结果（mock=true 时 UI 必须明确标注，不代表真实认证） */
  mock?: boolean;
  createdAt: number;
  updatedAt: number;
}
