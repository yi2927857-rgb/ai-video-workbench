/** Read dimensions from supported reference image formats without decoding or changing the file. */
export function imageDimensions(data: Buffer): { width: number; height: number } | null {
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    for (let offset = 2; offset + 9 < data.length;) {
      if (data[offset] !== 0xff) break;
      let marker = offset + 1;
      while (data[marker] === 0xff) marker++;
      if (marker >= data.length) break;
      const kind = data[marker];
      if (kind === 0xd9 || kind === 0xda) break;
      if (kind === 0x01 || (kind >= 0xd0 && kind <= 0xd7)) { offset = marker + 1; continue; }
      if (marker + 2 >= data.length) break;
      const length = data.readUInt16BE(marker + 1);
      if (length < 2 || marker + 1 + length > data.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(kind) && length >= 7) {
        return { height: data.readUInt16BE(marker + 4), width: data.readUInt16BE(marker + 6) };
      }
      offset = marker + 1 + length;
    }
  }
  if (data.length >= 30 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    const kind = data.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) };
    if (kind === 'VP8 ' && data[23] === 0x9d && data[24] === 0x01 && data[25] === 0x2a) {
      return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
    }
    if (kind === 'VP8L' && data[20] === 0x2f) {
      return { width: 1 + data[21] + ((data[22] & 0x3f) << 8), height: 1 + (data[22] >> 6) + (data[23] << 2) + ((data[24] & 0x0f) << 10) };
    }
  }
  return null;
}

/** Reject stale clients before upload, reservation or a paid upstream task. */
export function invalidVideoReferenceRatio(images: unknown): string | null {
  if (!Array.isArray(images)) return null;
  for (const [index, image] of images.entries()) {
    if (typeof image !== 'string') continue;
    const match = /^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(image.trim());
    if (!match) continue; // The normal asset validator reports unsupported data URLs.
    const dimensions = imageDimensions(Buffer.from(match[1], 'base64'));
    if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) {
      return `参考图片${index + 1}无法读取尺寸，未提交生成任务`;
    }
    const ratio = dimensions.width / dimensions.height;
    if (ratio < 0.4 || ratio > 2.5) {
      return `参考图片${index + 1}宽高比为 ${ratio.toFixed(2)}（${dimensions.width}×${dimensions.height}），超出 0.4–2.5；请刷新工作台让自动补边生效，未提交生成任务`;
    }
  }
  return null;
}
