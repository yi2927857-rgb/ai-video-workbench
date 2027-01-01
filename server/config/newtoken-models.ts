/**
 * NewToken 视频模型历史配置（账号可用性于运行时从 /v1/models 刷新）。
 * 历史发现的 Seedance 视频通道均保留；运行时按当前账号目录自动启停。已核验项写明数值，
 * 平台当前未公开的价格/成功率保持 undefined，由前端明确显示“未公布”。
 * 同一模型家族由前端合并成渠道下拉。
 */

export type NewTokenImageInput = 'seedance' | 'veo31' | 'ingredients';

export type NewTokenModelId =
  | 'nt-doubao-sd2.0-fast-token'
  | 'nt-video-ultra-720p-fast'
  | 'nt-sd2.0-720p-fast-official'
  | 'nt-doubao-sd2.0-token'
  | 'nt-sd2.0-720p-official'
  | 'nt-doubao-sd2.0-mini-token'
  | 'nt-doubao-sd2.5-token'
  | 'nt-doubao-sd2.5-flash-token'
  | 'nt-doubao-sd2.6-token'
  | 'nt-doubao-sd2.6-flash-token'
  | 'nt-video-fast-480p'
  | 'nt-video-fast-720p'
  | 'nt-video-pro-720p'
  | 'nt-video-ultra-720p'
  | 'nt-veo-3-1'
  | 'nt-veo-3-1-1080p'
  | 'nt-veo-omni-flash'
  | 'nt-veo-omni-flash-1080p'
  | 'nt-sd2.5-720p-official'
  | 'nt-sd2.0-1080p-official'
  | 'nt-sd2.0-720p-mini-official'
  | 'nt-video-ultra2.5-720p'
  | 'nt-video-ultra-720p-mini'
  | 'nt-veo-omni-flash-video-edit'
  | 'nt-veo-omni-flash-video-edit-1080p'
  | 'nt-magi-2-1080p'
  | 'nt-happywan-video-token';

export interface NewTokenModelConfig {
  id: NewTokenModelId;
  platformModel: string;
  label: string;
  desc: string;
  familyId: string;
  familyLabel: string;
  channelLabel: string;
  /** 模型广场近期开单成功率；平台会动态更新。接入时未取到实时值可省略（前端显示“成功率未公布”，且不会成为家族默认渠道）。 */
  successRate?: number;
  verified: boolean;
  localTestStatus?: 'passed' | 'failed';
  /** 省略时使用历史 /v1/videos 按秒协议。 */
  apiProtocol?: 'videos' | 'official-tasks';
  billingMode?: 'per-second' | 'per-million-tokens';
  pricePointsPerSecond?: number;
  priceCnyPerSecond?: number;
  priceCnyPerMillionTokens?: number;
  /** 由真实消耗账单反推的 Token 密度；其它模型仅作同规格估算。 */
  estimatedTokensPerSecond?: number;
  /** Resolution-specific Token estimate for models whose pixel/token density changes by output size. */
  estimatedTokensPerSecondByResolution?: Record<string, number>;
  /** Resolution-specific published price tier before account discount. */
  priceCnyPerMillionTokensByResolution?: Record<string, number>;
  priceCnyPerMillionTokensWithVideoRefByResolution?: Record<string, number>;
  estimatedCostCny30s?: number;
  priceNote?: string;
  imageInput: NewTokenImageInput;
  capabilities: {
    ratios: string[];
    resolutions: string[];
    duration: { min: number; max: number; step: number };
    audio: boolean;
    maxReferenceImages: number;
    maxReferenceVideos?: number;
    maxReferenceAudios: number;
    minReferenceAudioDuration: number;
    maxReferenceAudioDuration: number;
    maxTotalReferenceAudioDuration: number;
  };
}

const seedance20Caps = {
  ratios: ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'],
  resolutions: ['720p'],
  duration: { min: 4, max: 15, step: 1 },
  audio: false,
  maxReferenceImages: 9,
  maxReferenceVideos: 1,
  maxReferenceAudios: 0,
  minReferenceAudioDuration: 0,
  maxReferenceAudioDuration: 0,
  maxTotalReferenceAudioDuration: 0,
};

/** 官方 Seedance 2.0 任务协议接受 generate_audio；具体通道结果仍由上游能力决定。 */
const seedance20OfficialCaps = { ...seedance20Caps, audio: true };

/** Seedance 2.5 兼容渠道能力（720P，时长可达 30s） */
const seedance25Caps = {
  ratios: ['16:9', '9:16', '1:1'],
  resolutions: ['720p'],
  duration: { min: 4, max: 30, step: 1 },
  audio: false,
  maxReferenceImages: 30,
  maxReferenceVideos: 1,
  maxReferenceAudios: 0,
  minReferenceAudioDuration: 0,
  maxReferenceAudioDuration: 0,
  maxTotalReferenceAudioDuration: 0,
};

/** 官方模型目录当前只确认 Flash 提供 720P；更高档位不按标准版推断。 */
const seedance25FlashCaps = {
  ratios: ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'],
  resolutions: ['720p'],
  duration: { min: 4, max: 30, step: 1 },
  // 参考视频可用来做多模态参考，不代表 Flash 已确认支持生成音频开关。
  audio: false,
  maxReferenceImages: 30,
  maxReferenceVideos: 10,
  maxReferenceAudios: 10,
  // 平台协议未给 Flash 的参考音频时长上限，0 表示不做未证实的时长限制。
  minReferenceAudioDuration: 0,
  maxReferenceAudioDuration: 0,
  maxTotalReferenceAudioDuration: 0,
};

/** Seedance 2.6 official output limits; 480P and Draft are intentionally absent. */
const seedance26Caps = {
  ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
  resolutions: ['720p', '1080p', '4k'],
  duration: { min: 4, max: 30, step: 1 },
  audio: true,
  maxReferenceImages: 30,
  maxReferenceVideos: 10,
  maxReferenceAudios: 10,
  minReferenceAudioDuration: 2,
  maxReferenceAudioDuration: 30,
  maxTotalReferenceAudioDuration: 30,
};

/** 2.6 Flash's public model page confirms 720/1080P and 4–30s; media-count caps are unpublished. */
const seedance26FlashCaps = {
  ratios: ['16:9', '9:16', '1:1'],
  resolutions: ['720p', '1080p'],
  duration: { min: 4, max: 30, step: 1 },
  audio: true,
  // Temporary conservative UI caps, borrowed from the published 2.5 Flash limits;
  // these are not claimed as confirmed 2.6 Flash upstream limits.
  maxReferenceImages: 10,
  maxReferenceVideos: 5,
  maxReferenceAudios: 5,
  minReferenceAudioDuration: 0,
  maxReferenceAudioDuration: 0,
  maxTotalReferenceAudioDuration: 0,
};

/** VEO Omni Flash 视频编辑渠道能力（需参考视频输入；账号目录未开放时由运行时禁用） */
const veoEditCaps = {
  ratios: ['16:9', '9:16'],
  resolutions: ['720p'],
  duration: { min: 8, max: 8, step: 1 },
  audio: false,
  maxReferenceImages: 0,
  maxReferenceVideos: 1,
  maxReferenceAudios: 0,
  minReferenceAudioDuration: 0,
  maxReferenceAudioDuration: 0,
  maxTotalReferenceAudioDuration: 0,
};

export const NEWTOKEN_MODELS: NewTokenModelConfig[] = [
  {
    id: 'nt-magi-2-1080p',
    platformModel: 'magi-2',
    label: 'Magi-2',
    desc: '1080P · 按秒计价 · 4–30 秒 · 85 折 ¥0.425/秒（2026-12-26 核实）',
    familyId: 'magi-2',
    familyLabel: 'Magi-2',
    channelLabel: 'NewToken · 1080P · 85 折 ¥0.425/秒',
    verified: true,
    apiProtocol: 'official-tasks',
    billingMode: 'per-second',
    priceCnyPerSecond: 0.425,
    priceNote: '2026-12-26 NewToken 模型广场实核：magi-2官转85折（0.85x）原价 ¥0.5/秒、折后 ¥0.425/秒（1080P，Doubao 内容任务协议）；实际结算仍以平台账单为准。',
    imageInput: 'ingredients',
    capabilities: {
      ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
      resolutions: ['1080p'],
      duration: { min: 4, max: 30, step: 1 },
      audio: true,
      maxReferenceImages: 0,
      maxReferenceVideos: 0,
      maxReferenceAudios: 0,
      minReferenceAudioDuration: 0,
      maxReferenceAudioDuration: 0,
      maxTotalReferenceAudioDuration: 0,
    },
  },
  {
    id: 'nt-doubao-sd2.0-fast-token',
    platformModel: 'doubao-seedance-2-0-fast-260128',
    label: 'Seedance 2.0 Fast',
    desc: '官方任务协议 · 按 2.5 实测 Token 密度估算 ¥0.4438/秒 · 15 秒约 ¥6.66 · 广场成功率 81.5%（试错）',
    familyId: 'seedance-2-0-fast',
    familyLabel: 'Seedance 2.0 Fast',
    channelLabel: '官方任务协议 · Token 计费',
    successRate: 81.5,
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    priceCnyPerMillionTokens: 21.452,
    estimatedTokensPerSecond: 20689.966666666667,
    priceNote: '¥21.452/百万 Token；按 2.5 真实账单 620,699 Token/30 秒密度估算约 ¥0.4438/秒、15 秒约 ¥6.66；成功率偏低，最终按 usage.total_tokens 结算',
    imageInput: 'seedance',
    capabilities: seedance20OfficialCaps,
  },
  {
    id: 'nt-video-ultra-720p-fast',
    platformModel: 'video-ultra-720p-fast',
    label: 'Seedance 2.0 Fast',
    desc: 'Ultra 官方兼容 720P · 已知 ¥0.4671/秒 · 已知成功率 0% · 本机历史出片成功',
    familyId: 'seedance-2-0-fast',
    familyLabel: 'Seedance 2.0 Fast',
    channelLabel: 'Ultra 官方兼容 720P · 成功率 0%',
    successRate: 0,
    verified: true,
    localTestStatus: 'passed',
    pricePointsPerSecond: 0.505,
    priceCnyPerSecond: 0.4671,
    priceNote: '价格与成功率为 2026-09-02 广场快照；成功率明确为 0%，仅保留作历史对照，不建议发起付费任务。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-sd2.0-720p-fast-official',
    platformModel: 'sd2.0-720p-fast-official',
    label: 'Seedance 2.0 Fast',
    desc: '官方兼容 720P · 价格 ¥0.54/秒（旧快照）· 成功率未公布',
    familyId: 'seedance-2-0-fast',
    familyLabel: 'Seedance 2.0 Fast',
    channelLabel: '官方兼容 720P · 成功率未公布',
    verified: false,
    priceCnyPerSecond: 0.54,
    priceNote: '¥0.54/秒为 2026-08-21 快照；NewToken 当前广场需登录，未取得当天成功率，因此明确标为未公布。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-doubao-sd2.0-token',
    platformModel: 'doubao-seedance-2-0-260128',
    label: 'Seedance 2.0',
    desc: '官方任务协议 · 按 2.5 实测 Token 密度估算 ¥0.5530/秒 · 15 秒约 ¥8.30 · 成功率 81.5%（已核验快照）',
    familyId: 'seedance-2-0',
    familyLabel: 'Seedance 2.0',
    channelLabel: '官方任务协议 · Token 计费',
    successRate: 81.5,
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    priceCnyPerMillionTokens: 26.7285,
    estimatedTokensPerSecond: 20689.966666666667,
    priceNote: '¥26.7285/百万 Token；按 2.5 真实账单 620,699 Token/30 秒密度估算约 ¥0.5530/秒、15 秒约 ¥8.30。成功率 81.5% 为 2026-09-02 广场快照，最终按 usage.total_tokens 结算。',
    imageInput: 'seedance',
    capabilities: seedance20OfficialCaps,
  },
  {
    id: 'nt-sd2.0-720p-official',
    platformModel: 'sd2.0-720p-official',
    label: 'Seedance 2.0',
    desc: '官方兼容 720P · 价格 ¥0.67/秒（旧快照）· 成功率未公布',
    familyId: 'seedance-2-0',
    familyLabel: 'Seedance 2.0',
    channelLabel: '官方兼容 720P · 成功率未公布',
    verified: false,
    priceCnyPerSecond: 0.67,
    priceNote: '¥0.67/秒为 2026-08-21 快照；NewToken 当前广场需登录，未取得当天成功率，因此明确标为未公布。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-doubao-sd2.5-token',
    platformModel: 'doubao-seedance-2-5-260628',
    label: 'Seedance 2.5',
    desc: '官方任务协议 · 0.58 倍率 · ¥40.5685/百万Token · 历史30秒折算约 ¥25.18',
    familyId: 'seedance-2-5',
    familyLabel: 'Seedance 2.5',
    channelLabel: '官方任务 · 0.58 倍率',
    successRate: 97.4,
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    priceCnyPerMillionTokens: 40.5685,
    estimatedTokensPerSecond: 20689.966666666667,
    estimatedCostCny30s: 25.1808273815,
    priceNote: '管理员确认同一官方模型有 1.00 / 0.58 / 0.62 倍率；按官方原价 ¥70/M 计算约为 ¥70 / ¥40.60 / ¥43.40 每百万 Token。历史成功任务：Seedance 2.5、720P、30 秒实际用量 620,699 Token；按 ¥40.5685/M 折算约 ¥25.18，即约 ¥0.839/秒。Token 消耗会随任务变化，最终以 usage.total_tokens 和平台实际分组结算为准。',
    imageInput: 'seedance',
    capabilities: {
      // Seedance 2.5 官方任务协议支持 21:9；兼容渠道保持各自已核实的范围。
      ratios: ['16:9', '9:16', '1:1', '21:9'],
      resolutions: ['720p'],
      duration: { min: 4, max: 30, step: 1 },
      audio: true,
      maxReferenceImages: 30,
      maxReferenceVideos: 1,
      maxReferenceAudios: 10,
      minReferenceAudioDuration: 2,
      maxReferenceAudioDuration: 30,
      maxTotalReferenceAudioDuration: 30,
    },
  },
  {
    id: 'nt-doubao-sd2.5-flash-token',
    platformModel: 'doubao-seedance-2-5-flash-261115',
    label: 'Seedance 2.5 Flash',
    desc: '官方任务协议 · 720P / 1080P · 4–30 秒 · 按 Token 实际用量结算',
    familyId: 'seedance-2-5-flash',
    familyLabel: 'Seedance 2.5 Flash',
    channelLabel: '官方任务协议 · Token 计费 · 分组价格待核',
    successRate: 57.75,
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    // NewToken 当前广场最低价：5 折组无参考视频 ¥23/M；API key 实际分组仍以账单为准。
    priceCnyPerMillionTokens: 23,
    estimatedTokensPerSecond: 20689.966666666667,
    priceNote: 'NewToken 模型广场 2026-11-20 当前最低 5 折参考价：不含参考视频 ¥23/M Token，含参考视频 ¥14/M；官方原价分别 ¥46/M 与 ¥28/M。API4/API14 的实际分组倍率及 Flash 自身 Token 密度尚无账单核实；每秒费用仅按 Seedance 2.5 历史 Token 密度估算，不是固定价格，最终以本任务 usage 和上游账单为准。',
    imageInput: 'seedance',
    capabilities: seedance25FlashCaps,
  },
  {
    id: 'nt-doubao-sd2.6-token',
    platformModel: 'doubao-seedance-2-6-261215',
    label: 'Seedance 2.6',
    desc: '中转官方任务协议 · 720P/1080P/4K · 4–30 秒 · 按 Token 用量结算',
    familyId: 'seedance-2-6',
    familyLabel: 'Seedance 2.6',
    channelLabel: '中转官方任务 · 分辨率按账号开放 · 单价按 Token 结算',
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    priceCnyPerMillionTokens: 70,
    priceNote: '火山方舟 2026-12-18 标价：720P ¥70/M、1080P ¥77/M、4K ¥31/M（含输入视频分别 ¥42/M、¥46/M、¥19/M）。具体费用以你配置的中转通道实际账单为准。',
    imageInput: 'seedance',
    capabilities: seedance26Caps,
  },
  {
    id: 'nt-doubao-sd2.6-flash-token',
    platformModel: 'doubao-seedance-2-6-flash-261215',
    label: 'Seedance 2.6 Flash',
    desc: '官方任务协议 · 720P/1080P · 4–30 秒 · 未做付费出片验证',
    familyId: 'seedance-2-6-flash',
    familyLabel: 'Seedance 2.6 Flash',
    channelLabel: '中转官方任务协议 · 单价按 Token 结算',
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    priceCnyPerMillionTokens: 28,
    priceNote: '火山方舟 2026-12-18 标价：720P ¥28/M、1080P ¥25/M（含输入视频分别 ¥17/M、¥15/M）。具体费用以你配置的中转通道实际账单为准。',
    imageInput: 'seedance',
    capabilities: seedance26FlashCaps,
  },
  {
    id: 'nt-doubao-sd2.0-mini-token',
    platformModel: 'doubao-seedance-2-0-mini-260615',
    label: 'Seedance 2.0 Mini',
    desc: '官方任务协议 · 按 2.5 实测 Token 密度估算 ¥0.2881/秒 · 15 秒约 ¥4.32 · 广场成功率 81.8%（试错）',
    familyId: 'seedance-2-0-mini',
    familyLabel: 'Seedance 2.0 Mini',
    channelLabel: '官方任务协议 · Token 计费',
    successRate: 81.8,
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    priceCnyPerMillionTokens: 13.9265,
    estimatedTokensPerSecond: 20689.966666666667,
    priceNote: '¥13.9265/百万 Token；按 2.5 真实账单 620,699 Token/30 秒密度估算约 ¥0.2881/秒、15 秒约 ¥4.32；最终按 usage.total_tokens 结算',
    imageInput: 'seedance',
    capabilities: seedance20OfficialCaps,
  },
  {
    id: 'nt-video-fast-480p',
    platformModel: 'video-fast-480p',
    label: 'Seedance 2.0 Fast',
    desc: '最便宜试错 · 480P · ¥0.309/秒 · 成功率 75% · 明确“完全不卡脸”',
    familyId: 'seedance-2-0-fast',
    familyLabel: 'Seedance 2.0 Fast',
    channelLabel: '最便宜试错 · 不卡人脸 · 480P',
    successRate: 75,
    verified: false,
    pricePointsPerSecond: 0.334,
    priceCnyPerSecond: 0.309,
    imageInput: 'seedance',
    capabilities: {
      ...seedance20Caps,
      resolutions: ['480p'],
    },
  },
  {
    id: 'nt-video-fast-720p',
    platformModel: 'video-fast-720p',
    label: 'Seedance 2.0 Fast',
    desc: '903 Fast 720P · 明确不卡人脸 · ¥0.37/秒 · 已知成功率 0%',
    familyId: 'seedance-2-0-fast',
    familyLabel: 'Seedance 2.0 Fast',
    channelLabel: '不卡人脸 · 720P · 成功率 0%',
    successRate: 0,
    verified: false,
    priceCnyPerSecond: 0.37,
    priceNote: '价格与成功率为 2026-09-02 广场快照；成功率明确为 0%，不建议发起付费任务。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-video-pro-720p',
    platformModel: 'video-pro-720p',
    label: 'Seedance 2.0',
    desc: '当前账号已开放 · 低价试错 · 720P · 历史价格 ¥0.4625/秒 · 实时成功率未知',
    familyId: 'seedance-2-0',
    familyLabel: 'Seedance 2.0',
    channelLabel: '低价试错 · 标准 720P · 账号可用',
    successRate: undefined,
    verified: false,
    priceCnyPerSecond: 0.4625,
    priceNote: '2026-09-13 账号 /v1/models 实时目录已确认开放。¥0.4625/秒为 2026-09-02 快照；当时成功率为 0%，但目前无法读取登录后的实时成功率，因此标为未知，仅作低价试错。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-video-ultra-720p',
    platformModel: 'video-ultra-720p',
    label: 'Seedance 2.0',
    desc: 'Ultra 官方兼容 720P · ¥0.5796/秒 · 已知成功率 55.6%',
    familyId: 'seedance-2-0',
    familyLabel: 'Seedance 2.0',
    channelLabel: 'Ultra 官方兼容 720P · 成功率 55.6%',
    successRate: 55.6,
    verified: false,
    priceCnyPerSecond: 0.5796,
    priceNote: '价格与成功率为 2026-09-02 广场快照；成功率偏低，仅保留作渠道对照。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-veo-3-1',
    platformModel: 'veo-3-1',
    label: 'VEO 3.1',
    desc: '明确不卡人脸 · 固定 8 秒 · 首尾帧 / 多参考图 · 广场成功率 97.1% · 本机曾失败',
    familyId: 'veo-3-1',
    familyLabel: 'VEO 3.1',
    channelLabel: '不卡人脸 · 高成功率（本机曾失败）',
    successRate: 97.1,
    verified: false,
    localTestStatus: 'failed',
    pricePointsPerSecond: 0.0648,
    priceCnyPerSecond: 0.0648,
    imageInput: 'veo31',
    capabilities: {
      ratios: ['16:9', '9:16'],
      resolutions: ['720p'],
      duration: { min: 8, max: 8, step: 1 },
      audio: false,
      maxReferenceImages: 8,
      maxReferenceAudios: 0,
      minReferenceAudioDuration: 0,
      maxReferenceAudioDuration: 0,
      maxTotalReferenceAudioDuration: 0,
    },
  },
  {
    id: 'nt-veo-3-1-1080p',
    platformModel: 'veo-3-1-1080p',
    label: 'VEO 3.1',
    desc: '明确不卡人脸 · 1080P · 固定 8 秒 · 广场成功率待统计',
    familyId: 'veo-3-1',
    familyLabel: 'VEO 3.1',
    channelLabel: '不卡人脸 · 1080P',
    successRate: 0,
    verified: false,
    pricePointsPerSecond: 0.1665,
    priceCnyPerSecond: 0.1665,
    imageInput: 'veo31',
    capabilities: {
      ratios: ['16:9', '9:16'],
      resolutions: ['1080p'],
      duration: { min: 8, max: 8, step: 1 },
      audio: false,
      // 文档对 VEO 3.1 规定最多 8 张；商城“9 张”为概述，按接口文档取更安全上限。
      maxReferenceImages: 8,
      maxReferenceAudios: 0,
      minReferenceAudioDuration: 0,
      maxReferenceAudioDuration: 0,
      maxTotalReferenceAudioDuration: 0,
    },
  },
  {
    id: 'nt-veo-omni-flash',
    platformModel: 'veo-omni-flash',
    label: 'VEO Omni Flash',
    desc: '当前账号可用首选 · 固定 10 秒 · 历史价格 ¥0.0648/秒 · 本机实测成功',
    familyId: 'veo-omni-flash',
    familyLabel: 'VEO Omni Flash',
    channelLabel: '当前可用首选 · 720P · 本机实测',
    successRate: 98.8,
    verified: true,
    localTestStatus: 'passed',
    pricePointsPerSecond: 0.0648,
    priceCnyPerSecond: 0.0648,
    priceNote: '2026-09-13 账号 /v1/models 实时目录已确认开放；¥0.0648/秒、98.8% 为 2026-09-02 模型广场快照，本机历史已成功出片。当天最终价格与成功率以 NewToken 账单/广场为准。',
    imageInput: 'ingredients',
    capabilities: {
      ratios: ['16:9', '9:16'],
      resolutions: ['720p'],
      duration: { min: 10, max: 10, step: 1 },
      audio: false,
      maxReferenceImages: 6,
      maxReferenceAudios: 0,
      minReferenceAudioDuration: 0,
      maxReferenceAudioDuration: 0,
      maxTotalReferenceAudioDuration: 0,
    },
  },
  {
    id: 'nt-veo-omni-flash-1080p',
    platformModel: 'veo-omni-flash-1080p',
    label: 'VEO Omni Flash',
    desc: '最高成功率首选 · 明确不卡人脸 · 1080P · 固定 10 秒 · 广场成功率 100%',
    familyId: 'veo-omni-flash',
    familyLabel: 'VEO Omni Flash',
    channelLabel: '最高成功率 · 不卡人脸 · 1080P',
    successRate: 100,
    verified: false,
    pricePointsPerSecond: 0.1665,
    priceCnyPerSecond: 0.1665,
    imageInput: 'ingredients',
    capabilities: {
      ratios: ['16:9', '9:16'],
      resolutions: ['1080p'],
      duration: { min: 10, max: 10, step: 1 },
      audio: false,
      // 官方 Omni 文档规定 Ingredients_images 最多 6 张。
      maxReferenceImages: 6,
      maxReferenceAudios: 0,
      minReferenceAudioDuration: 0,
      maxReferenceAudioDuration: 0,
      maxTotalReferenceAudioDuration: 0,
    },
  },
  {
    id: 'nt-sd2.0-1080p-official',
    platformModel: 'sd2.0-1080p-official',
    label: 'Seedance 2.0',
    desc: '官方 1080P · 未带参考视频按秒计费 · 基础参考价 ¥2.48/秒 · 平台成功率 75%',
    familyId: 'seedance-2-0',
    familyLabel: 'Seedance 2.0',
    channelLabel: '官方 1080P',
    successRate: 75,
    verified: false,
    pricePointsPerSecond: 2.48,
    priceCnyPerSecond: 2.48,
    priceNote: '2026-11-06 用户提供广场报价，结合接口文档确认无参考视频按秒计费。¥2.48/秒为未折扣基础估价；0.5/0.55/0.6/0.62倍率分别为¥1.24/¥1.364/¥1.488/¥1.5376每秒。新密钥的实际分组仍待核实，最终以上游账单为准。',
    imageInput: 'seedance',
    capabilities: { ...seedance20Caps, resolutions: ['1080p'] },
  },
  {
    id: 'nt-sd2.5-720p-official',
    platformModel: 'sd2.5-720p-official',
    label: 'Seedance 2.5',
    desc: '58 折分组已恢复 · 官方兼容 720P · 历史广场 ¥0.865/秒',
    familyId: 'seedance-2-5',
    familyLabel: 'Seedance 2.5',
    channelLabel: '官方兼容 720P · 58 折分组已开放',
    successRate: 91.4,
    verified: false,
    pricePointsPerSecond: 0.865,
    priceCnyPerSecond: 0.865,
    priceNote: '历史模型广场（2026-09-02）：¥0.865/秒、成功率 91.4%。2026-09-13 切换至 doubao-官方价58折分组后，/v1/models 已实时确认重新开放。',
    imageInput: 'seedance',
    capabilities: seedance25Caps,
  },
  {
    id: 'nt-video-ultra2.5-720p',
    platformModel: 'video-ultra2.5-720p',
    label: 'Seedance 2.5',
    desc: 'Ultra 2.5 官方兼容 720P · ¥0.865/秒 · 成功率 20%（不建议）',
    familyId: 'seedance-2-5',
    familyLabel: 'Seedance 2.5',
    channelLabel: 'Ultra 官方兼容 720P',
    successRate: 20,
    verified: false,
    priceCnyPerSecond: 0.865,
    priceNote: '模型广场实测（2026-09-02）：¥0.865/秒，成功率 20%，仅保留作渠道对照，不建议使用。',
    imageInput: 'seedance',
    capabilities: seedance25Caps,
  },
  {
    id: 'nt-video-ultra-720p-mini',
    platformModel: 'video-ultra-720p-mini',
    label: 'Seedance 2.0 Mini',
    desc: 'Ultra Mini 官方兼容 720P · ¥0.3027/秒 · 当前成功率 0%（不建议）',
    familyId: 'seedance-2-0-mini',
    familyLabel: 'Seedance 2.0 Mini',
    channelLabel: 'Ultra Mini 官方兼容 720P',
    successRate: 0,
    verified: false,
    priceCnyPerSecond: 0.3027,
    priceNote: '模型广场实测（2026-09-02）：¥0.3027/秒；当前成功率 0%，不作为可用推荐。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-sd2.0-720p-mini-official',
    platformModel: 'sd2.0-720p-mini-official',
    label: 'Seedance 2.0 Mini',
    desc: '官方兼容 720P · 2026-09-04 广场新出现渠道 · 费率以广场页为准',
    familyId: 'seedance-2-0-mini',
    familyLabel: 'Seedance 2.0 Mini',
    channelLabel: '官方兼容 720P',
    verified: false,
    priceNote: '2026-09-04 新渠道：8/21 广场快照无任何 Mini 官方兼容渠道。今日实时费率/成功率需在广场页确认；接入后建议先做一次低费用实测。',
    imageInput: 'seedance',
    capabilities: seedance20Caps,
  },
  {
    id: 'nt-veo-omni-flash-video-edit',
    platformModel: 'veo-omni-flash-video-edit',
    label: 'VEO Omni Flash 编辑',
    desc: '视频编辑渠道 · 需要参考视频输入 · 工作台已接入视频引用链路',
    familyId: 'veo-omni-flash',
    familyLabel: 'VEO Omni Flash',
    channelLabel: '视频编辑 720P',
    successRate: 87.5,
    verified: false,
    priceCnyPerSecond: 0.0833,
    priceNote: '模型广场实测（2026-09-02）：¥0.0833/秒，成功率 87.5%；需要参考视频，是否可提交以当前账号 /v1/models 为准。',
    imageInput: 'ingredients',
    capabilities: veoEditCaps,
  },
  {
    id: 'nt-veo-omni-flash-video-edit-1080p',
    platformModel: 'veo-omni-flash-video-edit-1080p',
    label: 'VEO Omni Flash 编辑',
    desc: '视频编辑渠道 1080P · 需要参考视频输入 · 工作台已接入视频引用链路',
    familyId: 'veo-omni-flash',
    familyLabel: 'VEO Omni Flash',
    channelLabel: '视频编辑 1080P',
    successRate: 0,
    verified: false,
    priceCnyPerSecond: 0.185,
    priceNote: '模型广场实测（2026-09-02）：¥0.185/秒；成功率 0%，需要参考视频，是否可提交以当前账号 /v1/models 为准。',
    imageInput: 'ingredients',
    capabilities: { ...veoEditCaps, resolutions: ['1080p'] },
  },
  {
    id: 'nt-happywan-video-token',
    platformModel: 'happywan',
    label: 'HappyWan',
    desc: 'HappyWan · 官方内容任务协议 · 480P / 720P / 1080P · 按 Token 实际用量结算',
    familyId: 'happywan',
    familyLabel: 'HappyWan',
    channelLabel: '官转 55 折 · 全分辨率 · 10 秒规格待核',
    verified: false,
    apiProtocol: 'official-tasks',
    billingMode: 'per-million-tokens',
    priceCnyPerMillionTokensByResolution: { '480p': 33, '720p': 28, '1080p': 25 },
    estimatedTokensPerSecondByResolution: { '480p': 9360, '720p': 21600, '1080p': 48600 },
    priceNote: 'NewToken HappyWan 官方文档列出 480P/720P/1080P 档位 ¥33/28/25 每百万 Token；按此 Key 提供的 0.55 倍折扣估算，约 ¥18.15/15.4/13.75 每百万 Token。按文档规格示例暂固定 10 秒；该渠道具体时长、比例及参考素材数量未从账号模型页核实。实际金额按任务 usage 和上游账单结算。',
    imageInput: 'seedance',
    capabilities: {
      ratios: ['16:9'],
      resolutions: ['720p'],
      duration: { min: 10, max: 10, step: 1 },
      audio: false,
      maxReferenceImages: 1,
      maxReferenceVideos: 1,
      maxReferenceAudios: 0,
      minReferenceAudioDuration: 0,
      maxReferenceAudioDuration: 0,
      maxTotalReferenceAudioDuration: 0,
    },
  },
];

export function findNewTokenModel(id: string): NewTokenModelConfig | undefined {
  return NEWTOKEN_MODELS.find((model) => model.id === id);
}

