/**
 * 素材中转：校验并规范化浏览器上传的 base64 data URL（不落盘，直接透传给方舟）。
 * 图片与音频的格式/大小限制以火山方舟官方文档为准（2026-08）。
 */

/** 参考图片：单张 <30MB（官方口径） */
export const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
/** 参考音频：单段 <15MB（官方口径：mp3/wav，2~15 秒，<15MB） */
export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
/** 参考视频：本地转发限制；最终仍以上游渠道公开限制为准。 */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** 官方认可的参考音频格式：第一版仅 MP3 / WAV */
const AUDIO_MIME_PATTERN = /^audio\/(?:mpeg|mp3|wav|x-wav)$/i;
const VIDEO_MIME_PATTERN = /^video\/(?:mp4|quicktime|webm|mpeg)$/i;

export type AssetValidation = { ok: true; dataUrl: string } | { ok: false; error: string };

/**
 * 校验图片 data URL（PNG / JPG / WebP），返回规范化结果。
 * Seedance 的 image_url.url 支持 base64 data URL。
 */
export function validateImageDataUrl(dataUrl: string): AssetValidation {
  const m = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!m) {
    return { ok: false, error: '该文件格式暂不支持，图片请使用 PNG / JPG / WebP' };
  }
  const raw = m[2];
  const bytes = Math.floor((raw.length * 3) / 4);
  if (bytes > MAX_IMAGE_BYTES) {
    return { ok: false, error: `图片过大（${(bytes / 1024 / 1024).toFixed(1)}MB），官方限制单张 <30MB` };
  }
  return { ok: true, dataUrl: `data:${m[1]};base64,${raw}` };
}

/**
 * 校验音频 data URL（第一版仅 MP3 / WAV），返回规范化结果。
 * 字段结构按官方 { "type": "audio_url", "audio_url": { "url": ... }, "role": "reference_audio" }。
 */
export function validateAudioDataUrl(dataUrl: string): AssetValidation {
  const m = /^data:(audio\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!m) {
    return { ok: false, error: '该文件格式暂不支持，音频请使用 MP3 / WAV' };
  }
  const mime = m[1].toLowerCase();
  if (!AUDIO_MIME_PATTERN.test(mime)) {
    return { ok: false, error: `该文件格式暂不支持（${mime}），第一版仅支持 MP3 / WAV` };
  }
  const raw = m[2];
  const bytes = Math.floor((raw.length * 3) / 4);
  if (bytes > MAX_AUDIO_BYTES) {
    return { ok: false, error: `音频过大（${(bytes / 1024 / 1024).toFixed(1)}MB），官方限制单段 <15MB` };
  }
  return { ok: true, dataUrl: `data:${mime};base64,${raw}` };
}

/** 校验参考视频 data URL；视频随后会上传到 TOS，再以临时 URL 发给 NewToken。 */
export function validateVideoDataUrl(dataUrl: string): AssetValidation {
  const m = /^data:(video\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!m) return { ok: false, error: '该文件格式暂不支持，参考视频请使用 MP4 / MOV / WebM' };
  const mime = m[1].toLowerCase();
  if (!VIDEO_MIME_PATTERN.test(mime)) {
    return { ok: false, error: `该文件格式暂不支持（${mime}），参考视频请使用 MP4 / MOV / WebM` };
  }
  const raw = m[2];
  const bytes = Math.floor((raw.length * 3) / 4);
  if (bytes > MAX_VIDEO_BYTES) {
    return { ok: false, error: `参考视频过大（${(bytes / 1024 / 1024).toFixed(1)}MB），本地转发限制为 200MB` };
  }
  return { ok: true, dataUrl: `data:${mime};base64,${raw}` };
}
