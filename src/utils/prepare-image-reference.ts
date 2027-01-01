const MAX_EDGE = 1536;
const MAX_BYTES = 4 * 1024 * 1024;

/** Compress only the request copy; keep original canvas assets untouched. */
export async function prepareImageReference(dataUrl: string): Promise<string> {
  if (!/^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(dataUrl)) throw new Error('参考图片格式不受支持');
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('无法读取参考图片'));
    image.src = dataUrl;
  });
  const scale = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
  if (scale === 1 && Math.ceil(dataUrl.split(',')[1].length * 3 / 4) <= MAX_BYTES) return dataUrl;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('浏览器无法处理参考图片');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  let result = canvas.toDataURL('image/jpeg', 0.88);
  for (let quality = 0.78; quality >= 0.5 && Math.ceil(result.split(',')[1].length * 3 / 4) > MAX_BYTES; quality -= 0.08) result = canvas.toDataURL('image/jpeg', quality);
  if (Math.ceil(result.split(',')[1].length * 3 / 4) > MAX_BYTES) throw new Error('参考图片压缩后仍超过 8MB');
  return result;
}
