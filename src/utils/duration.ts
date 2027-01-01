/** 视频时长范围（与 video-models.ts 的 capabilities.duration 对应） */
export interface DurationRange {
  min: number;
  max: number;
  step: number;
}

/**
 * 把时长收敛（clamp）到模型允许的范围内，并规整到 step 的整数倍。
 * 例如 2.5 设为 25 秒后切换到最大 15 秒的 2.0 Fast → 自动变为 15。
 */
export function clampDuration(range: DurationRange, value: number, options?: number[]): number {
  if (options?.length) return options.reduce((best, option) => Math.abs(option - value) < Math.abs(best - value) ? option : best, options[0]);
  const stepped = Math.round(value / range.step) * range.step;
  return Math.min(range.max, Math.max(range.min, stepped));
}
