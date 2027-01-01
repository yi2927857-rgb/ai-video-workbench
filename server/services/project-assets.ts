import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const ROOT = path.resolve(process.cwd(), 'data', 'project-assets');
const TYPES: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/webm': 'weba',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
};
const MIME_BY_EXTENSION: Record<string, string> = {
  ...Object.fromEntries(Object.entries(TYPES).map(([mime, extension]) => [extension, mime])),
  mp3: 'audio/mpeg', wav: 'audio/wav', weba: 'audio/webm',
};

function directory(ownerId: string, projectId: string): string {
  if (!/^proj-[a-zA-Z0-9-]+$/.test(projectId)) throw new Error('项目 ID 不合法');
  const owner = ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'owner';
  return path.join(ROOT, owner, projectId);
}

export function storeProjectAsset(ownerId: string, projectId: string, bytes: Buffer, mime: string): { assetId: string; url: string } {
  const extension = TYPES[mime.toLowerCase()];
  if (!extension) throw new Error(`不支持的素材类型：${mime}`);
  if (!bytes.length || bytes.length > 250 * 1024 * 1024) throw new Error('素材为空或超过 250 MB');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const assetId = `${hash}.${extension}`;
  const folder = directory(ownerId, projectId);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, assetId);
  if (!fs.existsSync(file)) {
    const temporary = path.join(folder, `${assetId}.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, bytes);
      if (createHash('sha256').update(fs.readFileSync(temporary)).digest('hex') !== hash) throw new Error('素材写入后校验失败');
      fs.renameSync(temporary, file);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== hash) throw new Error('素材文件无法通过读取校验');
  return { assetId, url: `/api/projects/${encodeURIComponent(projectId)}/assets/${assetId}` };
}

export function projectAssetFile(ownerId: string, projectId: string, assetId: string): { file: string; mime: string } | undefined {
  const match = /^([a-f0-9]{64})\.([a-z0-9]+)$/.exec(assetId);
  if (!match || !MIME_BY_EXTENSION[match[2]]) return undefined;
  const file = path.join(directory(ownerId, projectId), assetId);
  return fs.existsSync(file) ? { file, mime: MIME_BY_EXTENSION[match[2]] } : undefined;
}

export function storeLegacyDataUrl(ownerId: string, projectId: string, value: string): string | undefined {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(value);
  if (!match || !TYPES[match[1].toLowerCase()]) return undefined;
  return storeProjectAsset(ownerId, projectId, Buffer.from(match[2].replace(/\s/g, ''), 'base64'), match[1]).url;
}
