/**
 * 4 个 Seedance 模型的统一配置（第一版仅包含：Seedance 2.5 / 2.0 / 2.0 Fast / 2.0 Mini）。
 *
 * modelId 已按火山方舟「模型广场」当前取值填入（用户确认）：
 *   - Seedance 2.5     : doubao-seedance-2-5-260628
 *   - Seedance 2.0     : doubao-seedance-2-0-260128
 *   - Seedance 2.0 Fast: doubao-seedance-2-0-fast-260128
 *   - Seedance 2.0 Mini: doubao-seedance-2-0-mini-260615
 *
 * 参考素材限制（以火山方舟官方文档为准，2026-08）：
 *   - Seedance 2.5（《Doubao Seedance 2.5 提示词指南》）：图片 ≤30 张（4K 以内）；
 *     音频 ≤10 段、单段 2~30s、所有音频总时长 ≤30s；单次参考素材总计 ≤50（30 图 + 10 视频 + 10 音频）；
 *     当前 2.5 API 分辨率仅 480P / 720P（不支持 1080P / 4K）。
 *   - Seedance 2.0 系列（官方 API 文档）：图片 ≤9 张（单张 <30MB）；音频 ≤3 段
 *     （仅 MP3/WAV，单段 2~15s、<15MB、所有音频总时长 ≤15s）；视频 ≤3 段；
 *     官方限制「不支持纯文本+音频、纯音频输入」。
 *   - 提示词引用规则（官方）：使用「素材类型 + 序号」引用，例如"图片1""音频2"，
 *     序号为该素材在 content 中同类素材里的排序（从 1 开始）——因此前端编号必须连续，
 *     删除素材后需重新连续编号并同步改写 Prompt 中的引用。
 *   - 整个请求体（含 Base64 素材）官方限制 ≤64MB，本地在调用方舟前做预检。
 */

export type SeedanceModelId =
  | 'seedance-2-5'
  | 'seedance-2-0'
  | 'seedance-2-0-fast'
  | 'seedance-2-0-mini';

export interface VideoModelCapabilities {
  /** 支持的画面比例 */
  ratios: string[];
  /** 支持的分辨率 */
  resolutions: string[];
  /** 视频时长范围（秒，整数，step 步进）——由滑杆按此配置自由选择 */
  duration: { min: number; max: number; step: number };
  /** 是否支持生成原生音频（generate_audio；与「参考音频」无关） */
  audio: boolean;
  /** 参考图片数量上限（张） */
  maxReferenceImages: number;
  /** 参考视频数量上限（段） */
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

export interface VideoModelConfig {
  id: SeedanceModelId;
  label: string;
  desc: string;
  /** 模型ID直连（控制台「开通管理」中可见） */
  modelId: string | null;
  /** 接入点 ID（ep-xxx，控制台「在线推理」中创建） */
  endpointId: string | null;
  /** 是否已核实过该 ID */
  verified: boolean;
  /**
   * 官方列表价（人民币/秒，按 16:9/5s 官方锚点 ÷5 换算；2026-08 文档）。
   * 仅为官方参考价，实际以方舟控制台当前价格为准。
   */
  priceCnyPerSecond?: number;
  /** 价格备注（如官方未公开定价时的说明） */
  priceNote?: string;
  capabilities: VideoModelCapabilities;
}

export const VIDEO_MODELS: VideoModelConfig[] = [
  {
    id: 'seedance-2-5',
    label: 'Seedance 2.5 Pro',
    desc: '旗舰 · 最长 30 秒 · 50 个参考素材',
    modelId: 'doubao-seedance-2-5-260628',
    endpointId: null,
    verified: true,
    // 2026-12-25 火山方舟控制台实核（无视频输入）：480P ¥70/M 约 ¥0.67/秒（实测 ¥0.673/秒）；720P ¥70/M 约 ¥1.51/秒
    priceCnyPerSecond: 1.51,
    priceNote: '火山方舟官方价（2026-12-25 实核，无视频输入）：480P 约 ¥0.67/秒（实测 ¥0.673/秒）、720P 约 ¥1.51/秒（均为 ¥70/百万Token）；含视频输入按 ¥42/M × (输入+输出时长) 计费',
    capabilities: {
      ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
      // 官方：当前 2.5 API 仅 480P / 720P
      resolutions: ['480p', '720p'],
      duration: { min: 4, max: 30, step: 1 },
      audio: true,
      maxReferenceImages: 30,
      maxReferenceVideos: 10,
      maxReferenceAudios: 10,
      minReferenceAudioDuration: 2,
      maxReferenceAudioDuration: 30,
      maxTotalReferenceAudioDuration: 30,
    },
  },
  {
    id: 'seedance-2-0',
    label: 'Seedance 2.0 Pro',
    desc: '主力 · 最高 4K · 原生音频',
    modelId: 'doubao-seedance-2-0-260128',
    endpointId: null,
    verified: true,
    // 官方列表锚点 16:9/5s：720p ¥4.97 → ¥0.99/秒；1080p ¥12.39 → ¥2.48/秒
    priceCnyPerSecond: 0.99,
    priceNote: '官方 720p 参考价 ¥0.99/秒（1080p ¥2.48/秒）',
    capabilities: {
      ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
      resolutions: ['720p', '1080p'],
      // 官方：输出时长 4~15 秒（整数）
      duration: { min: 4, max: 15, step: 1 },
      audio: true,
      maxReferenceImages: 9,
      maxReferenceVideos: 3,
      maxReferenceAudios: 3,
      minReferenceAudioDuration: 2,
      maxReferenceAudioDuration: 15,
      // 官方：2.0 系列所有参考音频总时长 ≤15 秒（不是 3×15）
      maxTotalReferenceAudioDuration: 15,
    },
  },
  {
    id: 'seedance-2-0-fast',
    label: 'Seedance 2.0 Fast',
    desc: '极速出片 · 480P/720P · 低成本',
    modelId: 'doubao-seedance-2-0-fast-260128',
    endpointId: null,
    verified: true,
    // 官方列表锚点 16:9/5s：720p ¥4.00 → ¥0.80/秒；480p ¥1.86 → ¥0.37/秒
    priceCnyPerSecond: 0.8,
    priceNote: '官方 720p 参考价 ¥0.80/秒（480p ¥0.37/秒）',
    capabilities: {
      ratios: ['16:9', '9:16', '1:1'],
      resolutions: ['480p', '720p'],
      duration: { min: 4, max: 15, step: 1 },
      audio: false,
      // Fast/Mini 与 2.0 同属 2.0 系列，参考素材限制按 2.0 官方口径
      maxReferenceImages: 9,
      maxReferenceVideos: 3,
      maxReferenceAudios: 3,
      minReferenceAudioDuration: 2,
      maxReferenceAudioDuration: 15,
      maxTotalReferenceAudioDuration: 15,
    },
  },
  {
    id: 'seedance-2-0-mini',
    label: 'Seedance 2.0 Mini',
    desc: '高性价比 · 480P/720P · 快速出片',
    modelId: 'doubao-seedance-2-0-mini-260615',
    endpointId: null,
    verified: true,
    // 官方列表锚点 16:9/5s：720p ¥2.50 → ¥0.50/秒；480p ¥1.16 → ¥0.23/秒
    priceCnyPerSecond: 0.5,
    priceNote: '官方 720p 参考价 ¥0.50/秒（480p ¥0.23/秒）',
    capabilities: {
      ratios: ['16:9', '9:16', '1:1'],
      resolutions: ['480p', '720p'],
      duration: { min: 4, max: 15, step: 1 },
      audio: false,
      maxReferenceImages: 9,
      maxReferenceVideos: 3,
      maxReferenceAudios: 3,
      minReferenceAudioDuration: 2,
      maxReferenceAudioDuration: 15,
      maxTotalReferenceAudioDuration: 15,
    },
  },
];

export function findModel(id: string): VideoModelConfig | undefined {
  return VIDEO_MODELS.find((m) => m.id === id);
}

/**
 * 校验视频时长：必须为整数且位于该模型 duration.min ~ max 之间。
 * 返回错误提示（null 表示合法）。在调用火山方舟之前使用。
 */
export function validateDuration(caps: VideoModelCapabilities, value: unknown): string | null {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    return `视频时长必须是整数秒`;
  }
  if (n < caps.duration.min || n > caps.duration.max) {
    return `视频时长需在 ${caps.duration.min}~${caps.duration.max} 秒之间（整数）`;
  }
  return null;
}

/** 解析最终发给方舟的 model 字符串：接入点 ID 优先，其次 Model ID */
export function resolveModelString(cfg: VideoModelConfig): string | null {
  if (cfg.endpointId) return cfg.endpointId;
  if (cfg.modelId) return cfg.modelId;
  return null;
}

export function isPlaceholder(value: string | null): boolean {
  if (!value) return true;
  return /^(TODO|xxx|your-|ep-placeholder)/i.test(value);
}

export function toPublicModel(cfg: VideoModelConfig) {
  const resolved = resolveModelString(cfg);
  return {
    id: cfg.id,
    label: cfg.label,
    desc: cfg.desc,
    modelId: cfg.modelId,
    endpointId: cfg.endpointId,
    verified: cfg.verified,
    configured: !!resolved && !isPlaceholder(resolved),
    familyId: cfg.id,
    familyLabel: cfg.label.replace(/ Pro$/, ''),
    channelLabel: '火山方舟直连',
    priceCnyPerSecond: cfg.priceCnyPerSecond,
    priceNote: cfg.priceNote,
    capabilities: cfg.capabilities,
  };
}

export function publicModels() {
  return VIDEO_MODELS.map(toPublicModel);
}
