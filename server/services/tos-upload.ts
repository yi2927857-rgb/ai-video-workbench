/**
 * 火山引擎 TOS 上传服务（官方 @volcengine/tos-sdk）。
 *
 * 链路：本地 AI 人物图片 → Express → TOS 私有 Bucket → 临时签名 URL（供 CreateAsset 使用）。
 * - Bucket 保持私有，不改成公共读；
 * - 对象路径：virtual-persons/<uuid>/<文件名>，避免重名；
 * - 签名 URL 有效期 24 小时（CreateAsset 拉取素材所需）。
 *
 * 密钥只从 .env 读取（VOLC_ACCESS_KEY / VOLC_SECRET_KEY / TOS_BUCKET / TOS_REGION / TOS_ENDPOINT），
 * 绝不打印、不返回给前端。
 */

import { randomUUID } from 'node:crypto';
import { TosClient } from '@volcengine/tos-sdk';

/** 签名 URL 有效期（秒）：24 小时 */
const PRESIGN_EXPIRES_SECONDS = 24 * 3600;

export function isTosConfigured(): boolean {
  return !!(
    process.env.VOLC_ACCESS_KEY?.trim() &&
    process.env.VOLC_SECRET_KEY?.trim() &&
    process.env.TOS_BUCKET?.trim() &&
    process.env.TOS_REGION?.trim()
  );
}

function sanitizeFilename(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return (safe || 'person.png').slice(0, 80);
}

export type TosUploadResult =
  | { ok: true; key: string; url: string }
  | { ok: false; error: string };

/**
 * 上传图片到 TOS 私有桶，并生成临时签名 GET URL。
 * （NewToken 平台图生视频参考图复用：图片以 URL 形式传给平台）
 */
export async function uploadPersonImage(
  buffer: Buffer,
  contentType: string,
  originalName: string,
): Promise<TosUploadResult> {
  return uploadToTos(buffer, contentType, originalName, 'virtual-persons');
}

/** 通用 TOS 上传（路径前缀可指定） */
export async function uploadToTos(
  buffer: Buffer,
  contentType: string,
  originalName: string,
  folder = 'uploads',
): Promise<TosUploadResult> {
  const ak = process.env.VOLC_ACCESS_KEY?.trim() || '';
  const sk = process.env.VOLC_SECRET_KEY?.trim() || '';
  const bucket = process.env.TOS_BUCKET?.trim() || '';
  const region = process.env.TOS_REGION?.trim() || '';
  const endpoint = process.env.TOS_ENDPOINT?.trim() || undefined;

  if (!ak || !sk || !bucket || !region) {
    return {
      ok: false,
      error: 'TOS 未配置：请在 .env 中填写 VOLC_ACCESS_KEY / VOLC_SECRET_KEY / TOS_BUCKET / TOS_REGION',
    };
  }

  try {
    const client = new TosClient({
      accessKeyId: ak,
      accessKeySecret: sk,
      region,
      ...(endpoint ? { endpoint } : {}),
    });

    const key = `${folder}/${randomUUID()}/${sanitizeFilename(originalName)}`;
    await client.putObject({
      bucket,
      key,
      body: buffer,
      contentType: contentType || 'image/png',
    });

    const url = client.getPreSignedUrl({
      bucket,
      key,
      method: 'GET',
      expires: PRESIGN_EXPIRES_SECONDS,
    });
    return { ok: true, key, url };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // 只返回错误信息，绝不包含任何密钥
    return { ok: false, error: `TOS 上传失败：${msg}` };
  }
}
