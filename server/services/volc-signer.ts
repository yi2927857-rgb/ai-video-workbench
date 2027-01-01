/**
 * 火山引擎 OpenAPI 签名（SigV4 / HMAC-SHA256）。
 *
 * 用于素材资产 API（CreateAssetGroup / CreateAsset / GetAsset）：
 *   Service = ark, Region = cn-beijing, Version = 2024-01-01
 * 端点：https://open.volcengineapi.com?Action=<Action>&Version=<Version>
 *
 * 签名结构（火山引擎开放平台标准 v4，与公开签名规范一致）：
 *   CanonicalRequest = Method + '\n' + URI + '\n' + CanonicalQuery + '\n'
 *                      + CanonicalHeaders + '\n' + SignedHeaders + '\n' + HashedPayload
 *   StringToSign      = 'HMAC-SHA256\n' + X-Date + '\n' + Scope + '\n' + sha256(CanonicalRequest)
 *   Scope             = <YYYYMMDD>/<region>/<service>/request
 *   SigningKey        = HMAC(HMAC(HMAC(HMAC(SK, date), region), service), 'request')
 *   Authorization     = 'HMAC-SHA256 Credential=<AK>/<Scope>, SignedHeaders=..., Signature=...'
 * 头部：Content-Type / Host / X-Content-Sha256 / X-Date
 *
 * 说明：纯函数、可注入日期，便于本地结构测试；首次真实调用将用方舟返回的鉴权错误校准细节。
 */

import { createHash, createHmac } from 'node:crypto';

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function hmacHex(key: Buffer | string, data: string): string {
  return hmac(key, data).toString('hex');
}

/** RFC3986 编码（与签名规范一致） */
function enc(v: string): string {
  return encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface SignOptions {
  method: string;
  /** 例如 open.volcengineapi.com（签名 Host 头用） */
  host: string;
  /** 路径，默认 '/' */
  path?: string;
  /** 查询参数，例如 { Action: 'CreateAsset', Version: '2024-01-01' } */
  query: Record<string, string>;
  /** 请求体 JSON 字符串（可为空串） */
  body: string;
  accessKeyId: string;
  secretKey: string;
  region: string;
  service: string;
  /** 可注入，便于测试 */
  date?: Date;
}

export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
  signature: string;
}

/** 计算签名并返回完整 URL 与请求头（不含 Host，Host 由 HTTP 客户端自动填充） */
export function signRequest(opts: SignOptions): SignedRequest {
  const {
    method,
    host,
    path = '/',
    query,
    body,
    accessKeyId,
    secretKey,
    region,
    service,
    date = new Date(),
  } = opts;

  const xDate = date.toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
  const shortDate = xDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const canonicalHeaders = [
    `content-type:application/json`,
    `host:${host}`,
    `x-content-sha256:${payloadHash}`,
    `x-date:${xDate}`,
  ].join('\n');
  const signedHeaders = 'content-type;host;x-content-sha256;x-date';

  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${enc(k)}=${enc(query[k])}`)
    .join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    path,
    canonicalQuery,
    `${canonicalHeaders}\n`,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${shortDate}/${region}/${service}/request`;
  const stringToSign = ['HMAC-SHA256', xDate, scope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmac(secretKey, shortDate);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'request');
  const signature = hmacHex(kSigning, stringToSign);

  const authorization = `HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const qs = canonicalQuery ? `?${canonicalQuery}` : '';
  return {
    url: `https://${host}${path}${qs}`,
    headers: {
      'Content-Type': 'application/json',
      'X-Content-Sha256': payloadHash,
      'X-Date': xDate,
      Authorization: authorization,
    },
    signature,
  };
}
