import type { ReferenceAsset } from '../types/video';

const MIN_RATIO = 0.4;
const MAX_RATIO = 2.5;
const MAX_BYTES = 30 * 1024 * 1024;

export type PreparedVideoImage = {
  dataUrl: string;
  transform?: NonNullable<ReferenceAsset['imageTransform']>;
};

export function paddedVideoImageSize(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('无法读取参考图片尺寸，未提交生成任务');
  }
  const ratio = width / height;
  return {
    width: ratio < MIN_RATIO ? Math.ceil(height * MIN_RATIO) : width,
    height: ratio > MAX_RATIO ? Math.ceil(width / MAX_RATIO) : height,
  };
}

/** Prepare the actual bytes sent to video providers; saved canvas assets stay untouched. */
export async function prepareVideoReferenceImage(dataUrl: string): Promise<PreparedVideoImage> {
  if (!/^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(dataUrl)) {
    throw new Error('参考图片格式不受支持，未提交生成任务');
  }
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('无法读取参考图片，未提交生成任务'));
    image.src = dataUrl;
  });
  const originalWidth = image.naturalWidth;
  const originalHeight = image.naturalHeight;
  const size = paddedVideoImageSize(originalWidth, originalHeight);
  if (size.width === originalWidth && size.height === originalHeight) return { dataUrl };

  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('浏览器无法处理参考图片，未提交生成任务');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(image, Math.floor((size.width - originalWidth) / 2), Math.floor((size.height - originalHeight) / 2));
  let padded = canvas.toDataURL('image/png');
  if (Math.ceil(padded.split(',')[1].length * 3 / 4) > MAX_BYTES) padded = canvas.toDataURL('image/jpeg', 0.95);
  if (Math.ceil(padded.split(',')[1].length * 3 / 4) > MAX_BYTES) {
    throw new Error('参考图补边后超过 30MB，请先缩小图片，未提交生成任务');
  }
  return {
    dataUrl: padded,
    transform: { kind: 'auto-pad', originalWidth, originalHeight, outputWidth: size.width, outputHeight: size.height },
  };
}
