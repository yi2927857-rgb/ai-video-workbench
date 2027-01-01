/**
 * NewToken 生图模型精选配置（价格复核：2026-10-04，上游模型目录）。
 * - 可用性始终以各账号分组的 /v1/models 实时目录为准，未开放的配置不会展示。
 * - 实际价格以你配置的中转站实时账单为准。
 * - 单张价格是当前分组估算；多参考图附加费和最终实际费用以平台账单为准。
 * - 排序：按「一张图估算价」从低到高（性价比优先），全部接入。
 */

export type NewTokenImageProtocol = 'sync' | 'async';

export interface NewTokenImageModelConfig {
  id: string;
  /** 中转平台模型名（生图专用，来自中转通道实时目录） */
  platformModel: string;
  label: string;
  desc: string;
  familyId: string;
  familyLabel: string;
  channelLabel: string;
  /** sync = POST /v1/images/generations 直接返回图片；async = POST /v1/videos 任务 + 轮询 */
  protocol: NewTokenImageProtocol;
  /** 接入分组（三者最低价的 默认分组） */
  group: string;
  groupRatio: number;
  /** 平台点数/张（广场快照；async 已按 4 倍计价单位折算） */
  pricePointsPerImage?: number;
  /** 估算人民币/张（模型基础计费额 × 账号分组 0.925x） */
  priceCnyPerImage?: number;
  /** 从第 2 张参考图起每张额外预估费用（仅部分模型） */
  priceCnyPerExtraReference?: number;
  /** 分辨率档（由模型名决定：1k / 2k / 4k / 默认） */
  size?: string;
  priceNote?: string;
}

const GROUP_RATIO = 1.0;

function cny(points?: number): number | undefined {
  if (points === undefined) return undefined;
  return Math.round(points * GROUP_RATIO * 10000) / 10000;
}

export const NEWTOKEN_IMAGE_MODELS: NewTokenImageModelConfig[] = [
  {
    id: 'nt-img-nana-banana-2',
    platformModel: 'nana-banana-2',
    label: 'NanoBlana 2',
    desc: '默认清晰度 · 异步 · 约 ¥0.0740/张（参考估算）',
    familyId: 'nana-banana-2',
    familyLabel: 'NanoBlana 2',
    channelLabel: '默认 · 异步',
    protocol: 'async',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.08,
    priceCnyPerImage: cny(0.08),
  },
  {
    id: 'nt-img-nana-banana-2-sync',
    platformModel: 'nana-banana-2_sync',
    label: 'NanoBlana 2',
    desc: '默认清晰度 · 同步 · 约 ¥0.0740/张（参考估算）',
    familyId: 'nana-banana-2',
    familyLabel: 'NanoBlana 2',
    channelLabel: '默认 · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.08,
    priceCnyPerImage: cny(0.08),
  },
  {
    id: 'nt-img-nana-banana-pro',
    platformModel: 'nana-banana-pro',
    label: 'NanoBlana Pro',
    desc: 'Pro 高清 · 异步 · 约 ¥0.0925/张（参考估算）',
    familyId: 'nana-banana-pro',
    familyLabel: 'NanoBlana Pro',
    channelLabel: 'Pro · 异步',
    protocol: 'async',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.1,
    priceCnyPerImage: cny(0.1),
  },
  {
    id: 'nt-img-nana-banana-pro-sync',
    platformModel: 'nana-banana-pro_sync',
    label: 'NanoBlana Pro',
    desc: 'Pro 高清 · 同步 · 约 ¥0.0925/张（参考估算）',
    familyId: 'nana-banana-pro',
    familyLabel: 'NanoBlana Pro',
    channelLabel: 'Pro · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.1,
    priceCnyPerImage: cny(0.1),
  },
  {
    id: 'nt-img-gpt-image2-1k',
    platformModel: 'gpt-image2-1k',
    label: 'GPT Image 2',
    desc: '1K · 异步 · 约 ¥0.0925/张（参考估算）',
    familyId: 'gpt-image-2',
    familyLabel: 'GPT Image 2',
    channelLabel: '1K · 异步',
    protocol: 'async',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.1,
    priceCnyPerImage: cny(0.1),
    size: '1k',
  },
  {
    id: 'nt-img-gpt-image2-2k',
    platformModel: 'gpt-image2-2k',
    label: 'GPT Image 2',
    desc: '2K · 异步 · 约 ¥0.0925/张（参考估算）',
    familyId: 'gpt-image-2',
    familyLabel: 'GPT Image 2',
    channelLabel: '2K · 异步',
    protocol: 'async',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.1,
    priceCnyPerImage: cny(0.1),
    size: '2k',
  },
  {
    id: 'nt-img-nana-banana-2-4k',
    platformModel: 'nana-banana-2-4k',
    label: 'NanoBlana 2',
    desc: '4K · 异步 · 本机历史任务已成功 · 约 ¥0.1295/张（参考估算）',
    familyId: 'nana-banana-2',
    familyLabel: 'NanoBlana 2',
    channelLabel: '4K · 异步',
    protocol: 'async',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.14,
    priceCnyPerImage: cny(0.14),
    size: '4k',
  },
  {
    id: 'nt-img-nana-banana-2-4k-sync',
    platformModel: 'nana-banana-2-4k_sync',
    label: 'NanoBlana 2',
    desc: '4K · 同步 · 约 ¥0.1295/张（参考估算）',
    familyId: 'nana-banana-2',
    familyLabel: 'NanoBlana 2',
    channelLabel: '4K · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.14,
    priceCnyPerImage: cny(0.14),
    size: '4k',
  },
  {
    id: 'nt-img-nana-banana-pro-4k',
    platformModel: 'nana-banana-pro-4k',
    label: 'NanoBlana Pro',
    desc: 'Pro 4K · 异步 · 本机历史任务已成功 · 约 ¥0.1295/张（参考估算）',
    familyId: 'nana-banana-pro',
    familyLabel: 'NanoBlana Pro',
    channelLabel: 'Pro 4K · 异步',
    protocol: 'async',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.14,
    priceCnyPerImage: cny(0.14),
    size: '4k',
  },
  {
    id: 'nt-img-nana-banana-pro-4k-sync',
    platformModel: 'nana-banana-pro-4k_sync',
    label: 'NanoBlana Pro',
    desc: 'Pro 4K · 同步 · 约 ¥0.1295/张（参考估算）',
    familyId: 'nana-banana-pro',
    familyLabel: 'NanoBlana Pro',
    channelLabel: 'Pro 4K · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.14,
    priceCnyPerImage: cny(0.14),
    size: '4k',
  },
  {
    id: 'nt-img-gpt-image-2',
    platformModel: 'gpt-image-2',
    label: 'GPT Image 2',
    desc: '默认清晰度 · 同步 · 约 ¥0.1295/张（参考估算）',
    familyId: 'gpt-image-2',
    familyLabel: 'GPT Image 2',
    channelLabel: '默认 · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.14,
    priceCnyPerImage: cny(0.14),
  },
  {
    id: 'nt-img-gpt-image-2.5-flare',
    platformModel: 'gpt-image-2.5-flare',
    label: 'GPT Image 2.5',
    desc: '2.5 Flare · 同步 · 1K/2K/4K 同价 · 约 ¥0.1388/张',
    familyId: 'gpt-image-2.5',
    familyLabel: 'GPT Image 2.5',
    channelLabel: 'Flare · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.15,
    priceCnyPerImage: cny(0.15),
    priceNote: '2026-10-04 广场标价 ¥0.1388/张；账号消费日志实际为 ¥0.13875/张。',
  },
  {
    id: 'nt-img-gpt-image-2.5-sunburst',
    platformModel: 'gpt-image-2.5-sunburst',
    label: 'GPT Image 2.5',
    desc: '2.5 Sunburst · 同步 · 1K/2K/4K 同价 · 约 ¥0.1388/张',
    familyId: 'gpt-image-2.5',
    familyLabel: 'GPT Image 2.5',
    channelLabel: 'Sunburst · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.15,
    priceCnyPerImage: cny(0.15),
    priceNote: '2026-10-04 广场标价 ¥0.1388/张；账号消费日志实际为 ¥0.13875/张。',
  },
  {
    id: 'nt-img-gpt-image-2.6-flare',
    platformModel: 'gpt-image-2.6-flare',
    label: 'GPT Image 2.6',
    desc: '2.6 Flare · 同步 · 1K/2K/4K 同价 · 约 ¥0.1388/张',
    familyId: 'gpt-image-2.6',
    familyLabel: 'GPT Image 2.6',
    channelLabel: 'Flare · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.15,
    priceCnyPerImage: cny(0.15),
    priceNote: '2026-11-20 NewToken 模型广场标价 ¥0.1388/张；详情称 1K/2K/4K 同价。API 7 实时目录确认开放；分组最终扣费以账单为准。',
  },
  {
    id: 'nt-img-gpt-image-2.6-sunburst',
    platformModel: 'gpt-image-2.6-sunburst',
    label: 'GPT Image 2.6',
    desc: '2.6 Sunburst · 同步 · 1K/2K/4K 同价 · 约 ¥0.1388/张',
    familyId: 'gpt-image-2.6',
    familyLabel: 'GPT Image 2.6',
    channelLabel: 'Sunburst · 同步',
    protocol: 'sync',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.15,
    priceCnyPerImage: cny(0.15),
    priceNote: '2026-11-20 NewToken 模型广场标价 ¥0.1388/张；详情称 1K/2K/4K 同价。API 7 实时目录确认开放；分组最终扣费以账单为准。',
  },
  {
    id: 'nt-img-gpt-image2-4k',
    platformModel: 'gpt-image2-4k',
    label: 'GPT Image 2',
    desc: '4K · 异步 · 约 ¥0.1480/张（参考估算）',
    familyId: 'gpt-image-2',
    familyLabel: 'GPT Image 2',
    channelLabel: '4K · 异步',
    protocol: 'async',
    group: '默认分组',
    groupRatio: GROUP_RATIO,
    pricePointsPerImage: 0.16,
    priceCnyPerImage: cny(0.16),
    size: '4k',
  },
  {
    id: 'nt-img-seedream5pro-1k',
    platformModel: 'dola-seedream-5-0-pro-260628-1k',
    label: 'Seedream 5.0 Pro',
    desc: '1K · 同步 · 约 ¥0.1683/张；第 2 张参考图起另计费',
    familyId: 'seedream-5-pro',
    familyLabel: 'Seedream 5.0 Pro',
    channelLabel: '1K · 同步',
    protocol: 'sync',
    group: 'seedream5pro',
    groupRatio: 0.55,
    pricePointsPerImage: 0.306,
    priceCnyPerImage: 0.1683,
    priceCnyPerExtraReference: 0.01155,
    size: '1k',
    priceNote: '2026-10-04 广场及模型文档：官方 ¥0.306/张 × 0.55；首张参考图免费，后续每张 ¥0.021 × 0.55。账号分组开放后才显示。',
  },
  {
    id: 'nt-img-seedream5pro-2k',
    platformModel: 'dola-seedream-5-0-pro-260628-2k',
    label: 'Seedream 5.0 Pro',
    desc: '2K · 同步 · 约 ¥0.3366/张；第 2 张参考图起另计费',
    familyId: 'seedream-5-pro',
    familyLabel: 'Seedream 5.0 Pro',
    channelLabel: '2K · 同步',
    protocol: 'sync',
    group: 'seedream5pro',
    groupRatio: 0.55,
    pricePointsPerImage: 0.612,
    priceCnyPerImage: 0.3366,
    priceCnyPerExtraReference: 0.01155,
    size: '2k',
    priceNote: '2026-10-04 广场及模型文档：官方 ¥0.612/张 × 0.55；首张参考图免费，后续每张 ¥0.021 × 0.55。账号分组开放后才显示。',
  },
];

export function findNewTokenImageModel(id: string): NewTokenImageModelConfig | undefined {
  return NEWTOKEN_IMAGE_MODELS.find((model) => model.id === id);
}

/** Local upload ceiling. GPT provider limits are not published in the current platform docs. */
export function imageReferenceLimit(model: NewTokenImageModelConfig): number {
  return model.familyId.startsWith('gpt-image') ? 16 : 7;
}

