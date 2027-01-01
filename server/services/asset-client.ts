/**
 * 火山方舟「虚拟人像素材资产库 / Assets API」客户端（真实模式：火山引擎 OpenAPI + AK/SK 签名）。
 *
 * 已确认（官方文档/原厂协议/官方说明，多源一致）：
 * - 素材资产 API 走火山引擎 OpenAPI 体系：Service=ark, Region=cn-beijing, Version=2024-01-01，
 *   使用 AK/SK 签名鉴权（非 ARK_API_KEY Bearer）；ARK_API_KEY 仅用于 Seedance 视频生成，两者不混用；
 * - 链路：CreateAssetGroup（虚拟人像 GroupType=AIGC，GroupId 长期复用）→ CreateAsset（GroupId + URL）→
 *   GetAsset 轮询 → 仅 Status=Active 可用于 Seedance；
 * - 引用方式：content[].image_url.url = "asset://<AssetId>"，role=reference_image；
 * - CreateAsset 入参：URL（可访问地址）、AssetType（Image/Video/Audio）、Name（可选，仅管理用）。
 *
 * 密钥只从 .env 读取（VOLC_ACCESS_KEY / VOLC_SECRET_KEY），绝不打印、不返回前端、不写日志。
 * 未配置 AK/SK 时自动进入 MOCK 模式（响应明确带 mock:true，UI 必须标注，不代表真实认证）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { signRequest } from './volc-signer.ts';

const OPENAPI_DEFAULT_HOST = 'open.volcengineapi.com';
const ASSET_VERSION = '2024-01-01';
const ASSET_REGION = 'cn-beijing';
const ASSET_SERVICE = 'ark';

/** GroupId 持久化文件（首次创建后长期复用，不每个人物新建 Group） */
const GROUP_FILE = path.resolve(process.cwd(), 'data', 'asset-group.json');

/** MOCK：创建后约 8 秒转为 Active（模拟异步处理） */
const MOCK_ACTIVE_AFTER_MS = 8000;
/** MOCK：固定复用的 GroupId */
const MOCK_GROUP_ID = 'mock-group-aigc-1';

export interface AssetApiResult {
  /** true = 模拟模式结果，不代表真实认证 */
  mock: boolean;
  assetId?: string;
  groupId?: string;
  status?: 'Processing' | 'Active' | 'Failed';
  error?: string;
  requestId?: string;
}

interface AssetResponse {
  ResponseMetadata?: {
    RequestId?: string;
    Error?: { Code?: string; Message?: string };
  };
  Result?: {
    Id?: string;
    GroupId?: string;
    Status?: string;
    ErrorMessage?: string;
  };
}

function hasCredentials(): boolean {
  return !!(process.env.VOLC_ACCESS_KEY?.trim() && process.env.VOLC_SECRET_KEY?.trim());
}

/** 素材资产 API 是否真实模式（配置了 AK/SK） */
export function isAssetApiReal(): boolean {
  return hasCredentials();
}

/**
 * 把火山引擎资产 API 的常见业务错误翻译成中文（保留原始错误码与 Request ID）。
 */
export function friendlyAssetError(
  status: number,
  code: string,
  msg: string,
  action: string,
  requestId: string,
): string {
  let hint = '';
  if (code === 'SubscriptionRequired') {
    hint =
      '当前火山引擎账号套餐未包含「虚拟人像素材资产库」权限（API 要求 advanced/premium 套餐）。请前往火山引擎控制台开通/升级相应套餐后重试；或先使用平台「预置虚拟人像库」。';
  } else if (code === 'NoPermission' || code === 'Forbidden' || /permission|unauthorized/i.test(code)) {
    hint = '当前账号没有该操作的权限，请检查密钥权限或已开通的权益。';
  } else if (code === 'AssetNotFound' || /not found/i.test(msg)) {
    hint = '素材不存在或不属于当前账号，请检查 Asset ID。';
  } else if (code === 'AssetNotReady') {
    hint = '素材尚未处理完成（未 Active），请继续轮询。';
  }
  const base = `素材资产 API 错误 [${status}] (${code}): ${msg}`;
  const lines = [hint ? `${hint}\n${base}` : base, `Action=${action}`];
  if (requestId) lines.push(`Request ID：${requestId}`);
  return lines.join('\n');
}

/** 真实模式调用（火山引擎 OpenAPI，SigV4 签名） */
async function callAssetAction(action: string, params: Record<string, unknown>): Promise<AssetApiResult> {
  const ak = process.env.VOLC_ACCESS_KEY?.trim() || '';
  const sk = process.env.VOLC_SECRET_KEY?.trim() || '';
  const host = (process.env.VOLC_OPENAPI_BASE || `https://${OPENAPI_DEFAULT_HOST}`)
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');

  const body = JSON.stringify(params);
  const signed = signRequest({
    method: 'POST',
    host,
    path: '/',
    query: { Action: action, Version: ASSET_VERSION },
    body,
    accessKeyId: ak,
    secretKey: sk,
    region: ASSET_REGION,
    service: ASSET_SERVICE,
  });

  const res = await fetch(signed.url, {
    method: 'POST',
    headers: signed.headers,
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let parsed: AssetResponse | null = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  const requestId = parsed?.ResponseMetadata?.RequestId || '';
  const errCode = parsed?.ResponseMetadata?.Error?.Code || '';
  const errMsg = parsed?.ResponseMetadata?.Error?.Message || '';
  if (!res.ok || errCode || errMsg) {
    return {
      mock: false,
      error: friendlyAssetError(res.status, errCode, errMsg, action, requestId),
      requestId,
    };
  }

  const result = parsed?.Result;
  const status = result?.Status;
  return {
    mock: false,
    assetId: result?.Id,
    groupId: result?.GroupId,
    status: status === 'Processing' || status === 'Active' || status === 'Failed' ? status : undefined,
    error: result?.ErrorMessage,
    requestId,
  };
}

/** 读取本地保存的 GroupId（env 优先 → 文件） */
function loadSavedGroupId(): string | null {
  const fromEnv = process.env.VOLC_ASSET_GROUP_ID?.trim();
  if (fromEnv) return fromEnv;
  try {
    const j = JSON.parse(fs.readFileSync(GROUP_FILE, 'utf8')) as { groupId?: string };
    return j.groupId || null;
  } catch {
    return null;
  }
}

/** 保存 GroupId 到本地文件（长期复用） */
function saveGroupId(groupId: string): void {
  try {
    fs.mkdirSync(path.dirname(GROUP_FILE), { recursive: true });
    fs.writeFileSync(GROUP_FILE, JSON.stringify({ groupId, createdAt: Date.now() }, null, 2));
  } catch (e) {
    console.error('[assets] 保存 GroupId 失败（不影响本次创建）:', (e as Error).message);
  }
}

/**
 * 确保存在 AIGC 虚拟人像素材组：已保存则复用，否则 CreateAssetGroup 创建并持久化。
 * 绝不每个人物都新建 Group。
 */
export async function ensureAssetGroup(): Promise<{ groupId: string; created: boolean; mock: boolean }> {
  if (!hasCredentials()) {
    return { groupId: MOCK_GROUP_ID, created: false, mock: true };
  }
  const saved = loadSavedGroupId();
  if (saved) return { groupId: saved, created: false, mock: false };

  const result = await callAssetAction('CreateAssetGroup', {
    Name: 'AI虚拟人物资产组',
    GroupType: 'AIGC',
  });
  if (!result.groupId) {
    throw new Error(result.error || 'CreateAssetGroup 失败：未返回 GroupId');
  }
  saveGroupId(result.groupId);
  return { groupId: result.groupId, created: true, mock: false };
}

/**
 * 创建 AI 虚拟人物素材（真实模式需要可访问的 URL；MOCK 模式忽略 URL）。
 * 调用方需先完成 TOS 上传并传入 URL（或提供公网 URL）。
 */
export async function createVirtualPersonAsset(input: {
  name: string;
  url?: string | null;
}): Promise<AssetApiResult> {
  if (!hasCredentials()) {
    // —— MOCK 模式 ——
    const id = `mock-asset-${Date.now().toString(36)}`;
    mockStore.set(id, Date.now());
    return {
      mock: true,
      assetId: id,
      groupId: MOCK_GROUP_ID,
      status: 'Processing',
      requestId: `MOCK-${Date.now().toString(36)}`,
    };
  }

  const url = (input.url || '').trim();
  if (!url) {
    return {
      mock: false,
      error: '真实模式需要素材的可访问 URL（请先上传到 TOS 或提供公网 URL）',
    };
  }

  const { groupId } = await ensureAssetGroup();
  const result = await callAssetAction('CreateAsset', {
    GroupId: groupId,
    URL: url,
    AssetType: 'Image',
    Name: input.name,
  });
  return { ...result, groupId };
}

/** 查询素材状态 */
export async function getVirtualPersonAsset(assetId: string): Promise<AssetApiResult> {
  if (!hasCredentials()) {
    // —— MOCK 模式 ——
    const createdAt = mockStore.get(assetId);
    if (createdAt === undefined) {
      return { mock: true, error: `asset not found: ${assetId}` };
    }
    const status: 'Processing' | 'Active' = Date.now() - createdAt >= MOCK_ACTIVE_AFTER_MS ? 'Active' : 'Processing';
    return { mock: true, assetId, status, requestId: `MOCK-${Date.now().toString(36)}` };
  }
  return callAssetAction('GetAsset', { AssetId: assetId });
}

const mockStore = new Map<string, number>();
