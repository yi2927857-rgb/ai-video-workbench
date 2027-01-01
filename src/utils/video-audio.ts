import type { VideoModelInfo } from '../types/video';

/**
 * Effective generate_audio state for display and request submission.
 * The user's stored `preferredGenerateAudio` is kept separately so switching
 * through an unsupported model never silently wipes their choice.
 */
export function isGenerateAudioEnabled(model: Pick<VideoModelInfo, 'capabilities'> | undefined, preferredGenerateAudio: boolean): boolean {
  return Boolean(model?.capabilities.audio && preferredGenerateAudio);
}

/**
 * Human-readable reason shown next to the disabled "生成音频" checkbox.
 * Returns an empty string when the model supports native audio generation.
 */
export function getAudioUnsupportedReason(model?: Pick<VideoModelInfo, 'provider' | 'apiProtocol' | 'capabilities'>): string {
  if (!model) return '尚未选择可用模型';
  if (model.capabilities.audio) return '';
  if (model.provider === 'zongheng') return '该渠道能力未公布，暂不传';
  if (model.provider === 'newtoken' && model.apiProtocol !== 'official-tasks') {
    return '该兼容渠道未确认支持生成音频';
  }
  return '当前模型暂不支持或未确认支持生成音频';
}
