import fs from 'node:fs';
import path from 'node:path';
import { loadApiSettings, normalizeBaseUrl } from './api-settings.ts';

/**
 * OpenAI / 视频中转兼容 API 客户端。
 *
 * 兼容协议：
 *   - 按秒/通用视频任务: POST /v1/videos & GET /v1/videos/{task_id}
 *   - 官方任务协议透传: POST /api/v3/contents/generations/tasks
 *   - 认证: Authorization: Bearer ${API_KEY}（Key 仅存于服务端 data/api-settings.json 或 .env）
 */

const ENV_DEFAULT_BASE = normalizeBaseUrl(
  process.env.RELAY_BASE_URL || process.env.NEWTOKEN_BASE_URL || '',
);

const REQUEST_TIMEOUT_MS = 60_000;
const MODEL_CACHE_MS = 5 * 60_000;
export interface NewTokenAccount {
  id: string;
  label: string;
  /** 只在服务端内部使用，绝不返回给浏览器或日志。 */
  apiKey: string;
  baseUrl: string;
  origin: string;
}

const MODEL_CACHE_FILE = path.resolve(process.cwd(), 'data', 'newtoken-model-cache.json');

function loadModelCaches(): Map<string, { expiresAt: number; ids: string[] }> {
  try {
    const rows = JSON.parse(fs.readFileSync(MODEL_CACHE_FILE, 'utf8')) as Record<string, { expiresAt?: number; ids?: unknown }>;
    return new Map(Object.entries(rows).filter(([, value]) => Array.isArray(value.ids)).map(([key, value]) => [key, { expiresAt: Number(value.expiresAt) || 0, ids: value.ids as string[] }]));
  } catch { return new Map(); }
}

const modelCaches = loadModelCaches();

function persistModelCaches(): void {
  try {
    fs.mkdirSync(path.dirname(MODEL_CACHE_FILE), { recursive: true });
    const value = Object.fromEntries(modelCaches.entries());
    const temp = `${MODEL_CACHE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(value), 'utf8');
    fs.renameSync(temp, MODEL_CACHE_FILE);
  } catch { /* 缓存失败不影响主流程 */ }
}

export function clearNewTokenModelCache(): void {
  modelCaches.clear();
  try {
    if (fs.existsSync(MODEL_CACHE_FILE)) fs.unlinkSync(MODEL_CACHE_FILE);
  } catch { /* ignore */ }
}

function envSuffix(id: string): string {
  return id === 'primary' ? '' : `_${id.replace(/^api/, '')}`;
}

/** 合并应用内设置（data/api-settings.json）与 .env 中的中转通道；密钥只留在服务端内存。 */
export function listNewTokenAccounts(): NewTokenAccount[] {
  const accounts: NewTokenAccount[] = [];
  const seenIds = new Set<string>();

  // 1. 优先读取用户在界面「API 设置」中保存的通道
  const uiSettings = loadApiSettings();
  for (const ch of uiSettings.relayChannels) {
    if (ch.enabled === false) continue;
    const baseUrl = normalizeBaseUrl(ch.baseUrl || '');
    const apiKey = (ch.apiKey || '').trim();
    if (!baseUrl || !apiKey) continue;
    seenIds.add(ch.id);
    accounts.push({
      id: ch.id,
      label: ch.name || '中转通道',
      apiKey,
      baseUrl,
      origin: baseUrl.replace(/\/v1$/, ''),
    });
  }

  // 2. 兼容 .env 配置（RELAY_API_KEY / RELAY_API_KEY_N 与 NEWTOKEN_API_KEY / NEWTOKEN_API_KEY_N）
  const envRows: Array<{ index: number; key: string; id: string; prefix: 'RELAY' | 'NEWTOKEN' }> = [];
  for (const [name, value] of Object.entries(process.env)) {
    const match = /^(RELAY|NEWTOKEN)_API_KEY(?:_(\d+))?$/.exec(name);
    if (!match || !value?.trim()) continue;
    const prefix = match[1] as 'RELAY' | 'NEWTOKEN';
    const index = match[2] ? Number(match[2]) : 1;
    const id = prefix === 'RELAY'
      ? (index === 1 ? 'env_primary' : `env_api${index}`)
      : (index === 1 ? 'primary' : `api${index}`);
    envRows.push({ index, key: value.trim(), id, prefix });
  }
  envRows.sort((a, b) => a.index - b.index);
  for (const row of envRows) {
    if (seenIds.has(row.id)) continue;
    const suffix = row.index === 1 ? '' : `_${row.index}`;
    const baseUrl = normalizeBaseUrl(
      process.env[`${row.prefix}_BASE_URL${suffix}`] || ENV_DEFAULT_BASE,
    );
    if (!baseUrl) continue;
    seenIds.add(row.id);
    accounts.push({
      id: row.id,
      label: process.env[`${row.prefix}_API_NAME${suffix}`]?.trim() || `中转通道 ${row.index}`,
      apiKey: row.key,
      baseUrl,
      origin: baseUrl.replace(/\/v1$/, ''),
    });
  }

  return accounts;
}

export function getNewTokenAccount(id = 'primary'): NewTokenAccount | undefined {
  return listNewTokenAccounts().find((account) => account.id === id);
}

/** Account-scoped resolution entitlement, explicitly configured by the owner. */
export function newTokenResolutions(accountId: string, platformModel: string, fallback: string[]): string[] {
  const resolutionVars: Record<string, string> = {
    'doubao-seedance-2-0-260128': 'NEWTOKEN_SD20_RESOLUTIONS',
    'doubao-seedance-2-0-fast-260128': 'NEWTOKEN_SD20_FAST_RESOLUTIONS',
    'doubao-seedance-2-0-mini-260615': 'NEWTOKEN_SD20_MINI_RESOLUTIONS',
    'doubao-seedance-2-5-260628': 'NEWTOKEN_SD25_RESOLUTIONS',
    'doubao-seedance-2-5-flash-261115': 'NEWTOKEN_SD25_FLASH_RESOLUTIONS',
    'doubao-seedance-2-6-261215': 'NEWTOKEN_SD26_RESOLUTIONS',
    'doubao-seedance-2-6-flash-261215': 'NEWTOKEN_SD26_FLASH_RESOLUTIONS',
    happywan: 'NEWTOKEN_HAPPYWAN_RESOLUTIONS',
  };
  const variable = resolutionVars[platformModel];
  if (!variable) return fallback;
  const configured = process.env[variable + envSuffix(accountId)];
  if (!configured) return fallback;
  const values = configured.split(',').map(value => value.trim()).filter(value => ['480p', '720p', '1080p', '4k'].includes(value));
  return values.length ? [...new Set(values)] : fallback;
}

/** Account-scoped restriction for groups that explicitly disallow reference videos. */
export function newTokenMaxReferenceVideos(accountId: string, fallback: number): number {
  const raw = process.env[`NEWTOKEN_DISABLE_REFERENCE_VIDEO${envSuffix(accountId)}`]?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' ? 0 : fallback;
}

/** Explicit account price ratios; never infer one group's discount from another key. */
export function newTokenSeedanceGroupRatio(accountId: string): number | undefined {
  const raw = process.env[`NEWTOKEN_SEEDANCE_GROUP_RATIO${envSuffix(accountId)}`];
  const ratio = raw ? Number(raw) : NaN;
  return Number.isFinite(ratio) && ratio > 0 && ratio <= 2 ? ratio : undefined;
}

export function newTokenHappywanGroupRatio(accountId: string): number | undefined {
  const raw = process.env[`NEWTOKEN_HAPPYWAN_GROUP_RATIO${envSuffix(accountId)}`];
  const ratio = raw ? Number(raw) : NaN;
  return Number.isFinite(ratio) && ratio > 0 && ratio <= 2 ? ratio : undefined;
}

export class NewTokenError extends Error {
  status?: number;
  code?: string;
  /** 平台原始响应体（错误信息可能嵌套在 message 里的 JSON 字符串中） */
  raw?: Record<string, unknown> | null;

  constructor(message: string, status?: number, code?: string, raw?: Record<string, unknown> | null) {
    super(message);
    this.name = 'NewTokenError';
    this.status = status;
    this.code = code;
    this.raw = raw ?? null;
  }
}

/** 平台错误嵌套解析：NewToken 常见 { code, message }，message 可能是 JSON 字符串（再套一层 error） */
function extractErrorDetail(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== 'object') return {};
  const o = body as {
    code?: unknown;
    message?: unknown;
    error?: { code?: unknown; message?: unknown };
  };
  let code = typeof o.code === 'string' ? o.code : '';
  let message = typeof o.message === 'string' ? o.message : '';

  // message 是 JSON 字符串时尝试解析（如 fail_to_fetch_task 的场景）
  if (message) {
    try {
      const nested = JSON.parse(message) as { code?: unknown; message?: unknown; error?: { message?: unknown } };
      if (!code && typeof nested.code === 'string') code = nested.code;
      const nestedMsg = nested.error?.message ?? nested.message;
      if (typeof nestedMsg === 'string' && nestedMsg) message = nestedMsg;
    } catch {
      /* message 不是 JSON，保持原样 */
    }
  }
  if (!code && o.error && typeof o.error.code === 'string') code = o.error.code;
  if (!message && o.error && typeof o.error.message === 'string') message = o.error.message;

  return { code, message };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 只对不会产生新费用的 GET 查询做短暂退避；POST 创建任务绝不自动重试。 */
async function fetchWithSafeRetry(url: string, init: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const method = String(init.method || 'GET').toUpperCase();
  const attempts = method === 'GET' ? 3 : 1;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (response.status !== 503 || attempt === attempts) return response;
      const retryAfter = Number(response.headers.get('retry-after') || 0);
      await delay(retryAfter > 0 ? Math.min(retryAfter * 1000, 10_000) : attempt * 1200);
    } catch (error) {
      lastError = error;
      if (attempt === attempts) throw error;
      await delay(attempt * 800);
    }
  }
  throw lastError;
}

/** 统一请求封装：带超时、Bearer 认证、错误映射（中文提示） */
async function request<T>(path: string, init?: RequestInit, base = ENV_DEFAULT_BASE, apiKey = process.env.RELAY_API_KEY?.trim() || process.env.NEWTOKEN_API_KEY?.trim() || '', timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  let res: Response;
  try {
    res = await fetchWithSafeRetry(`${base}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(init?.headers || {}),
      },
    }, timeoutMs);
  } catch (e) {
    // 平台网络问题 / 超时
    const cause = e instanceof Error && 'cause' in e ? (e.cause as { code?: string } | undefined)?.code : undefined;
    const detail = e instanceof Error && e.name === 'TimeoutError' ? `请求超过 ${Math.round(timeoutMs / 1000)} 秒` : cause || '连接中断';
    throw new NewTokenError(`NewToken 平台暂时无法连接（${detail}）。任务查询会自动重试；请勿连续点击生成`, 502, 'NETWORK_ERROR');
  }

  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }

  if (!res.ok) {
    const { code, message } = extractErrorDetail(body);

    if (res.status === 503) {
      throw new NewTokenError(
        `NewToken 平台正在维护或扩容（503）：${message || '请约 10 分钟后再试'}。已创建的任务不会丢失，可稍后从历史记录恢复`,
        503,
        code || 'SERVICE_UNAVAILABLE',
        body,
      );
    }

    if (res.status === 401) {
      throw new NewTokenError(
        'NewToken API Key 无效或缺失，请在 .env 中填写 NEWTOKEN_API_KEY',
        res.status,
        code || 'UNAUTHORIZED',
        body,
      );
    }

    // 余额不足：平台提示「预扣费额度失败」等
    if (res.status === 403 && /无权|权限|group/i.test(`${code} ${message}`)) {
      throw new NewTokenError(`当前 API 密钥没有该分组权限：${message || '请检查密钥分组'}`, res.status, code || 'FORBIDDEN', body);
    }

    if (res.status === 403 || /预扣费|额度|balance|quota/i.test(`${code} ${message}`)) {
      throw new NewTokenError(
        `NewToken 平台余额不足或模型预扣费失败，请到平台充值后重试（${message || ''}）`,
        res.status,
        code,
        body,
      );
    }

    // 模型不存在 / 无可用渠道
    if (code === 'model_not_found' || /No available channel/i.test(message || '')) {
      throw new NewTokenError(
        `NewToken 平台模型不可用：${message || 'No available channel'}（请到平台确认该模型已开通）`,
        res.status,
        code,
        body,
      );
    }

    throw new NewTokenError(
      `NewToken API 错误 [${res.status}]${code ? ` (${code})` : ''}: ${message || '未知错误'}`,
      res.status,
      code,
      body,
    );
  }

  return (body ?? {}) as T;
}

/**
 * 只读查询当前 API Key 所在分组实际暴露的模型。结果短暂缓存，
 * 用于在页面禁用已无可用渠道的旧模型；不会创建任务或产生费用。
 */
export async function listNewTokenModelIds(accountId = 'primary', options: { requireFresh?: boolean } = {}): Promise<string[]> {
  const account = getNewTokenAccount(accountId);
  if (!account) return [];
  const cached = modelCaches.get(account.id);
  if (!options.requireFresh && cached && cached.expiresAt > Date.now()) return cached.ids;
  let body: { data?: Array<{ id?: string } | string>; models?: Array<{ id?: string } | string> };
  try {
    body = await request('/models', undefined, account.baseUrl, account.apiKey);
  } catch (error) {
    // 只有网络故障/平台维护才可临时沿用旧目录。401/403 等权限错误
    // 必须立刻失效，否则旧缓存会把已撤销的分组当成仍可提交。
    const transient = error instanceof NewTokenError
      && (error.code === 'NETWORK_ERROR' || [429, 500, 502, 503, 504].includes(error.status || 0));
    if (!options.requireFresh && transient && cached?.ids.length) return cached.ids;
    modelCaches.delete(account.id);
    persistModelCaches();
    throw error;
  }
  const rows = body.data || body.models || [];
  const ids = rows
    .map((item) => typeof item === 'string' ? item : item.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  modelCaches.set(account.id, { expiresAt: Date.now() + MODEL_CACHE_MS, ids });
  persistModelCaches();
  return ids;
}

export interface NewTokenCreateOptions {
  /** 平台模型名（如 sd2.0-720p） */
  model: string;
  prompt: string;
  /** 参考图片（已转换为 HTTP/HTTPS URL；NewToken 平台不支持 Base64，请求体限 1MB） */
  imageUrls?: string[];
  /** 参考音频（已上传为 HTTP/HTTPS URL；仅官方任务协议使用） */
  audioUrls?: string[];
  /** 参考视频（已上传为 HTTP/HTTPS URL；仅公开声明支持的视频参考渠道使用） */
  videoUrls?: string[];
  /** 目标模型所用的参考图片字段格式。 */
  imageInput: 'seedance' | 'veo31' | 'ingredients';
  parameters: {
    ratio: string;
    duration: number;
    resolution?: string;
    generateAudio?: boolean;
    watermark?: boolean;
    /** Official Seedance 2.5 draft mode; omitted for normal generation. */
    draft?: boolean;
    /** Upstream draft task ID, only after ownership and status validation. */
    draftTaskId?: string;
  };
}

/** 纯函数：按各兼容接口文档组装请求体，便于本地零费用校验。 */
export function buildNewTokenRequestBody(opts: NewTokenCreateOptions): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: opts.model,
    prompt: opts.prompt,
    duration: opts.parameters.duration,
  };

  if (opts.parameters.ratio) body.aspect_ratio = opts.parameters.ratio;
  if (opts.parameters.resolution) body.resolution = opts.parameters.resolution;
  if (opts.parameters.generateAudio !== undefined) body.generate_audio = opts.parameters.generateAudio;

  const images = opts.imageUrls?.filter(Boolean) ?? [];
  if (images.length > 0) {
    if (opts.imageInput === 'seedance') {
      body.extra_images = images;
    } else if (opts.imageInput === 'veo31' && images.length <= 2) {
      body.images = images;
    } else {
      body.Ingredients_images = images;
    }
  }
  const videos = opts.videoUrls?.filter(Boolean) ?? [];
  if (videos.length > 0) body.extra_videos = videos;
  return body;
}

/** 官方 Seedance 任务协议请求体（/api/v3/contents/generations/tasks）。 */
export function buildNewTokenOfficialRequestBody(opts: NewTokenCreateOptions): Record<string, unknown> {
  const { draft, draftTaskId } = opts.parameters;
  if ((draft !== undefined || draftTaskId !== undefined) && opts.model !== 'doubao-seedance-2-5-260628') {
    throw new Error('草稿模式仅适用于 Seedance 2.5 官方任务协议');
  }
  if (draftTaskId !== undefined && (!draftTaskId.trim() || draftTaskId.length > 200)) {
    throw new Error('草稿任务编号无效');
  }
  const content: Array<Record<string, unknown>> = [{ type: 'text', text: opts.prompt }];
  for (const url of opts.imageUrls?.filter(Boolean) ?? []) {
    content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' });
  }
  for (const url of opts.audioUrls?.filter(Boolean) ?? []) {
    content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' });
  }
  for (const url of opts.videoUrls?.filter(Boolean) ?? []) {
    content.push({ type: 'video_url', video_url: { url }, role: 'reference_video' });
  }
  if (draftTaskId !== undefined) content.push({ type: 'draft_task', draft_task: { id: draftTaskId } });

  const body: Record<string, unknown> = {
    model: opts.model,
    content,
    duration: opts.parameters.duration,
    resolution: opts.parameters.resolution,
    ratio: opts.parameters.ratio,
  };
  if (opts.parameters.generateAudio !== undefined) body.generate_audio = opts.parameters.generateAudio;
  if (opts.parameters.watermark !== undefined) body.watermark = opts.parameters.watermark;
  if (draft !== undefined) body.draft = draft;
  return body;
}

/**
 * 创建视频生成任务
 * POST /v1/videos
 *
 * 图生视频格式（已实测确认，2026-08）：
 *   content: [ { type: "image_url", image_url: { url: "https://..." } } ]
 * 平台要求媒体必须为 HTTP/HTTPS URL（Base64 / data URL 不支持，请求体限 1MB）。
 */
export async function createNewTokenTask(
  opts: NewTokenCreateOptions,
  accountId = 'primary',
): Promise<{ id?: string; taskId?: string; task_id?: string; status?: string }> {
  const account = getNewTokenAccount(accountId);
  if (!account) throw new NewTokenError(`NewToken API 分组不存在：${accountId}`, 400, 'ACCOUNT_NOT_FOUND');
  return request<{ id?: string; taskId?: string; task_id?: string; status?: string }>('/videos', {
    method: 'POST',
    body: JSON.stringify(buildNewTokenRequestBody(opts)),
  }, account.baseUrl, account.apiKey);
}

/** 创建按 Token 计费的官方 Seedance 任务。 */
export async function createNewTokenOfficialTask(
  opts: NewTokenCreateOptions,
  accountId = 'primary',
): Promise<{ id?: string; taskId?: string; task_id?: string; status?: string }> {
  const account = getNewTokenAccount(accountId);
  if (!account) throw new NewTokenError(`NewToken API 分组不存在：${accountId}`, 400, 'ACCOUNT_NOT_FOUND');
  return request<{ id?: string; taskId?: string; task_id?: string; status?: string }>(
    '/api/v3/contents/generations/tasks',
    { method: 'POST', body: JSON.stringify(buildNewTokenOfficialRequestBody(opts)) },
    account.origin,
    account.apiKey,
  );
}

export interface NewTokenTaskResult {
  id: string;
  task_id?: string;
  status: string;
  progress?: number;
  video_url?: string | null;
  url?: string | null;
  image_url?: string | null;
  images?: Array<{ url?: string }> | null;
  output?: Array<{ type?: string; url?: string }>;
  result?: { video_url?: string | null; url?: string | null } | null;
  metadata?: { result_urls?: string[] } | null;
  error?: { message?: string; code?: string } | null;
  created_at?: string | number;
  usage?: { total_tokens?: number } | null;
}

export interface NewTokenOfficialTaskResult {
  id: string;
  status: string;
  content?: { video_url?: string | null } | null;
  error?: { message?: string; code?: string } | null;
  created_at?: string | number;
  updated_at?: string | number;
  usage?: { total_tokens?: number } | null;
}

/**
 * 查询任务状态
 * GET /v1/videos/{task_id}
 */
export async function getNewTokenTask(taskId: string, accountId = 'primary'): Promise<NewTokenTaskResult> {
  const account = getNewTokenAccount(accountId);
  if (!account) throw new NewTokenError(`NewToken API 分组不存在：${accountId}`, 400, 'ACCOUNT_NOT_FOUND');
  return request<NewTokenTaskResult>(`/videos/${encodeURIComponent(taskId)}`, undefined, account.baseUrl, account.apiKey);
}

/** 查询按 Token 计费的官方 Seedance 任务。 */
export async function getNewTokenOfficialTask(taskId: string, accountId = 'primary'): Promise<NewTokenOfficialTaskResult> {
  const account = getNewTokenAccount(accountId);
  if (!account) throw new NewTokenError(`NewToken API 分组不存在：${accountId}`, 400, 'ACCOUNT_NOT_FOUND');
  return request<NewTokenOfficialTaskResult>(
    `/api/v3/contents/generations/tasks/${encodeURIComponent(taskId)}`,
    undefined,
    account.origin,
    account.apiKey,
  );
}

/* ========== 生图（通用模型广场：GPT Image / NanoBlana） ========== */

export function buildNewTokenImageSyncBody(opts: {
  model: string;
  prompt: string;
  n?: number;
  size?: string;
  quality?: 'auto' | 'low' | 'medium' | 'high';
  imageUrls?: string[];
}): Record<string, unknown> {
  // Seedream 5.0 Pro uses its own synchronous schema: `image`, not `images`.
  // Resolution is fixed by the model suffix and the server forces URL output.
  if (opts.model.startsWith('dola-seedream-5-0-pro-')) {
    return {
      model: opts.model,
      prompt: opts.prompt,
      ...(opts.imageUrls?.length ? { image: opts.imageUrls } : {}),
      output_format: 'png',
      watermark: false,
    };
  }
  const body: Record<string, unknown> = {
    model: opts.model,
    prompt: opts.prompt,
    n: opts.n ?? 1,
    response_format: 'url',
  };
  if (opts.size) body.size = opts.size;
  if (opts.quality) body.quality = opts.quality;
  if (opts.imageUrls?.length) body.images = opts.imageUrls;
  return body;
}

export function buildNewTokenImageAsyncBody(opts: {
  model: string;
  prompt: string;
  imageUrls?: string[];
  aspectRatio?: string;
  resolution?: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = { model: opts.model, prompt: opts.prompt, seconds: '4' };
  if (opts.imageUrls?.length) body.images = opts.imageUrls;
  if (opts.aspectRatio) body.aspect_ratio = opts.aspectRatio;
  if (opts.resolution) body.resolution = opts.resolution;
  return body;
}

/**
 * 同步生图：POST /v1/images/generations
 * 平台返回 OpenAI Images 风格 { data: [{ url | b64_json }] }，字段可能随渠道微调。
 */
export async function createNewTokenImageSync(
  opts: {
    model: string;
    prompt: string;
    n?: number;
    size?: string;
    quality?: 'auto' | 'low' | 'medium' | 'high';
    imageUrls?: string[];
  },
  accountId = 'primary',
): Promise<Record<string, unknown>> {
  const account = getNewTokenAccount(accountId);
  if (!account) throw new NewTokenError(`NewToken API 分组不存在：${accountId}`, 400, 'ACCOUNT_NOT_FOUND');
  const body = buildNewTokenImageSyncBody(opts);
  return request<Record<string, unknown>>('/images/generations', {
    method: 'POST',
    body: JSON.stringify(body),
  }, account.baseUrl, account.apiKey, 10 * 60_000);
}

/** 异步生图：POST /v1/videos（与视频共用任务协议），返回任务 ID 后轮询。 */
export async function createNewTokenImageAsync(
  opts: {
    model: string;
    prompt: string;
    imageUrls?: string[];
    aspectRatio?: string;
    resolution?: string;
  },
  accountId = 'primary',
): Promise<{ id?: string; taskId?: string; task_id?: string; status?: string }> {
  const account = getNewTokenAccount(accountId);
  if (!account) throw new NewTokenError(`NewToken API 分组不存在：${accountId}`, 400, 'ACCOUNT_NOT_FOUND');
  const body = buildNewTokenImageAsyncBody(opts);
  return request<{ id?: string; taskId?: string; task_id?: string; status?: string }>('/videos', {
    method: 'POST',
    body: JSON.stringify(body),
  }, account.baseUrl, account.apiKey);
}

/** 查询异步生图任务（复用 /v1/videos 查询；结果 URL 在路由层归一化）。 */
export async function getNewTokenImageTask(taskId: string, accountId = 'primary'): Promise<NewTokenTaskResult> {
  return getNewTokenTask(taskId, accountId);
}
