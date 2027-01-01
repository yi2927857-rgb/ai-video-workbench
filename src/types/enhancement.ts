export type EnhancementTier = 'fast' | 'generative';
export type EnhancementResolution = '720p' | '1080p' | '2k' | '4k';
export interface EnhancementJob {
  id: string;
  sourceArchiveId: string;
  sourceTaskId: string;
  sourceLabel: string;
  tier: EnhancementTier;
  resolution: EnhancementResolution;
  fps: number;
  duration: number;
  estimatedCny: number;
  calculatedCny?: number;
  status: 'preparing' | 'submitting' | 'processing' | 'unknown' | 'completed' | 'failed';
  archiveStatus: 'none' | 'saving' | 'ready' | 'failed';
  providerTaskId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  localUrl?: string;
  walletCharged?: boolean;
}
export interface EnhancementSettings {
  configured: boolean;
  canConfigure: boolean;
  canSubmit: boolean;
  tosConfigured: boolean;
  walletBalance?: number;
}
// Official AI MediaKit public pay-as-you-go prices, checked 2026-10-16.
// Output is explicitly fixed at 30fps; estimates are not confirmed upstream bills.
export const ENHANCEMENT_RATES: Record<EnhancementTier, Record<EnhancementResolution, number>> = {
  fast: { '720p': 0.2, '1080p': 0.4, '2k': 0.8, '4k': 1.6 },
  generative: { '720p': 2.5, '1080p': 5, '2k': 10, '4k': 20 },
};
export function enhancementEstimate(tier: EnhancementTier, resolution: EnhancementResolution, seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('视频时长无效');
  return Math.ceil(seconds / 60 * ENHANCEMENT_RATES[tier][resolution] * 10000) / 10000;
}
