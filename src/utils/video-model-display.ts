import type { VideoModelInfo } from '../types/video';

export function modelComparablePrice(model: VideoModelInfo): number {
  const seconds = Math.max(1, model.capabilities.durationOptions?.at(-1) || model.capabilities.duration.max || 1);
  if (model.billingMode === 'per-request' && model.priceCnyPerRequest !== undefined) return model.priceCnyPerRequest / seconds;
  if (model.priceCnyPerSecond !== undefined) return model.priceCnyPerSecond;
  if (model.priceCnyPerMillionTokens !== undefined && model.estimatedTokensPerSecond !== undefined) {
    return model.priceCnyPerMillionTokens * model.estimatedTokensPerSecond / 1_000_000;
  }
  return model.estimatedCostCny30s === undefined ? Number.MAX_VALUE : model.estimatedCostCny30s / 30;
}

/** Display stable, readable channel names even while a running backend still serves older catalog labels. */
export function displayVideoChannel(model: VideoModelInfo, _models: VideoModelInfo[]): string {
  if (model.id === 'nt-doubao-sd2.5-token@api4') {
    return `${model.channelLabel || model.label} · 720P低价参考（Token计费，1080P另计）`;
  }
  if (model.provider !== 'zongheng') return model.channelLabel || model.label;
  const resolutions = model.capabilities.resolutions.map((value) => value.toUpperCase()).join('／') || '清晰度待确认';
  return `渠道 ${model.id.replace(/^zh-/, '')} · ${resolutions}`;
}

export function displayVideoDescription(model: VideoModelInfo): string {
  if (model.provider !== 'zongheng') return model.desc;
  const caps = model.capabilities;
  return [
    `图片≤${caps.maxReferenceImages}张`,
    caps.maxReferenceAudios ? `音频≤${caps.maxReferenceAudios}段` : '',
    caps.maxReferenceVideos ? `视频≤${caps.maxReferenceVideos}段` : '',
    '成功率未知 · 尚未实测',
  ].filter(Boolean).join(' · ');
}
