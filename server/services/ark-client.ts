import type { VideoModelConfig } from '../config/video-models.ts';
import { resolveModelString } from '../config/video-models.ts';
import { getEffectiveArkConfig } from './api-settings.ts';

/**
 * 火山方舟 Seedance API 客户端。
 *
 * 请求格式以火山方舟官方 cURL 示例为最高优先级（2026-06 Seedance 2.0/2.5 原生协议）：
 *   POST https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks
 *   {
 *     "model": "<Model ID 或接入点 ID>",
 *     "content": [
 *       { "type": "text", "text": "..." },
 *       { "type": "image_url", "image_url": { "url": "..." } }        // role 可选
 *     ],
 *     "ratio": "16:9",
 *     "duration": 5,
 *     "resolution": "720p",        // 官方顶层可选字段
 *     "generate_audio": true,      // 官方音频开关（旧版 clip_audio_enabled 已弃用）
 *     "watermark": true
 *   }
 *
 * 注意：这些字段全部位于请求体顶层，不使用嵌套的 "parameters" 对象。
 */

/** 火山方舟 API 基地址支持在界面「API 设置」或 .env 中动态配置 */

const REQUEST_TIMEOUT_MS = 60_000;

/** 火山方舟官方：整个请求体（含 Base64 素材）≤64MB */
export const ARK_REQUEST_LIMIT_BYTES = 64 * 1024 * 1024;
/** 本地安全阈值：略低于官方限制，避免刚好卡边界 */
export const ARK_REQUEST_SAFE_BYTES = 60 * 1024 * 1024;

export class ArkError extends Error {
  status?: number;
  code?: string;
  /** 原始错误响应体（用于敏感内容索引映射、Request ID 提取等） */
  raw?: Record<string, unknown> | null;
  /** 火山方舟 Request ID（技术支持定位用） */
  requestId?: string;

  constructor(
    message: string,
    status?: number,
    code?: string,
    raw?: Record<string, unknown> | null,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ArkError';
    this.status = status;
    this.code = code;
    this.raw = raw ?? null;
    this.requestId = requestId;
  }
}

/** 从方舟响应中提取 Request ID（兼容 ResponseMetadata.RequestId / error.request_id / request_id / RequestId） */
function extractRequestId(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const o = body as {
    ResponseMetadata?: { RequestId?: unknown };
    error?: { request_id?: unknown; RequestId?: unknown };
    request_id?: unknown;
    RequestId?: unknown;
  };
  const v =
    o.ResponseMetadata?.RequestId ?? o.error?.request_id ?? o.error?.RequestId ?? o.request_id ?? o.RequestId;
  return typeof v === 'string' && v ? v : '';
}

/* ========== 方舟错误码 → 中文提示（含 content 索引 → 图片N/音频N 映射） ========== */

/** 是否属于输入素材敏感内容拦截类错误（如 InputImageSensitiveContentDetected.PrivacyInformation） */
function isSensitiveContentError(err: ArkError): boolean {
  return /sensitive.?content|real person|真人|privacy/i.test(`${err.code ?? ''} ${err.message ?? ''}`);
}

/** 从错误原始响应中提取被拦截的 content 索引（兼容消息文本与结构化字段两种形态） */
function extractContentIndices(err: ArkError): number[] {
  const out = new Set<number>();
  const pushNum = (v: unknown) => {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0) out.add(n);
  };

  // 递归遍历整个错误对象：对象带 index/content_index/position 字段时取号；
  // 字符串匹配 content[N]；数字直接取。深度与超大字符串做保护，避免误扫 base64。
  const walk = (node: unknown, depth = 0) => {
    if (node === null || node === undefined || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      const o = node as Record<string, unknown>;
      for (const key of ['index', 'content_index', 'position', 'idx']) {
        const v = o[key];
        if (v !== undefined) {
          pushNum(v);
          break;
        }
      }
      for (const v of Object.values(o)) walk(v, depth + 1);
      return;
    }
    if (typeof node === 'number') {
      pushNum(node);
      return;
    }
    if (typeof node === 'string') {
      if (/^\d+$/.test(node)) {
        pushNum(node);
        return;
      }
      if (node.length < 20000) {
        const re = /content\[(\d+)\]/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(node))) pushNum(m[1]);
      }
    }
  };

  walk(err.raw);
  // 消息文本兜底：content[N]
  const re = /content\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(err.message ?? ''))) pushNum(m[1]);

  return [...out].sort((a, b) => a - b);
}

/** content 索引 → 人类可读名称：0=提示词，1..N=图片N，N+1..=音频N */
function contentIndexToName(i: number, imageCount: number, audioCount: number): string {
  if (i === 0) return '提示词';
  if (i >= 1 && i <= imageCount) return `图片${i}`;
  const audioIdx = i - imageCount;
  if (audioIdx >= 1 && audioIdx <= audioCount) return `音频${audioIdx}`;
  return `content[${i}]`;
}

/**
 * 把敏感内容拦截错误格式化成中文提示（供 UI 直接展示）。
 * 例如：
 *   参考图片可能包含真人或隐私信息，Seedance 已拒绝本次请求。
 *   疑似有问题的素材：图片1、图片4、图片5、图片6。
 *   请更换这些素材后重新生成。
 *   Request ID：0217870749453934...
 *   （原始错误码：InputImageSensitiveContentDetected.PrivacyInformation）
 */
export function formatSensitiveTaskError(err: ArkError, imageCount: number, audioCount: number): string {
  const indices = extractContentIndices(err);
  const names = [...new Set(indices.map((i) => contentIndexToName(i, imageCount, audioCount)))];
  const hasImage = names.some((n) => n.startsWith('图片'));
  const lines: string[] = [
    hasImage
      ? '参考图片可能包含真人或隐私信息，Seedance 已拒绝本次请求。'
      : '参考素材可能包含敏感内容，Seedance 已拒绝本次请求。',
  ];
  if (names.length > 0) {
    lines.push(`疑似有问题的素材：${names.join('、')}。`);
  }
  lines.push('请更换这些素材后重新生成。');
  const reqId = extractRequestId(err.raw);
  if (reqId) lines.push(`Request ID：${reqId}`);
  if (err.code) lines.push(`（原始错误码：${err.code}）`);
  return lines.join('\n');
}

/* ========== 请求结构类型（与官方格式一一对应） ========== */

/** content 素材项的角色（官方枚举）：参考图/参考视频/参考音频/首帧/尾帧 */
export type ArkContentRole =
  | 'reference_image'
  | 'reference_video'
  | 'reference_audio'
  | 'first_frame'
  | 'last_frame';

/** content 数组中的元素：text / image_url / video_url / audio_url（role 可选） */
export type ArkContentItem =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string }; role?: ArkContentRole }
  | { type: 'video_url'; video_url: { url: string }; role?: ArkContentRole }
  | { type: 'audio_url'; audio_url: { url: string }; role?: ArkContentRole };

/** 多参考素材，按同类素材顺序发送。 */
export interface ArkReferences {
  images?: Array<{ url: string; role?: 'reference_image' | 'first_frame' | 'last_frame' }>;
  videos?: Array<{ url: string; role?: 'reference_video' }>;
  audios?: Array<{ url: string; role?: 'reference_audio' }>;
}

export interface CreateTaskOptions {
  /** 提示词（文生视频必填） */
  prompt: string;
  /**
   * 参考图片（data URL，按「图片N」编号顺序排列；每张一个 content item，
   * role = reference_image，顺序与编号一一对应，不得随机排序）
   */
  images?: string[];
  /**
   * 参考音频（data URL + 时长，按「音频N」编号顺序排列；每段一个 content item，
   * role = reference_audio）
   */
  audios?: Array<{ dataUrl: string; duration?: number }>;
  /** 参考视频（data URL，按「视频N」编号顺序排列） */
  videos?: string[];
  /**
   * 已认证（Active）的 AI 虚拟人物资产（按「人物N」顺序）。
   * 生成时以官方 asset_id 形式加入 content（asset://<AssetId>，role=reference_image），
   * 不得把人物原始图片当作普通 Base64 reference_image 发送。
   */
  persons?: Array<{ assetId: string }>;
  /** 官方顶层参数（仅发送已确认的字段，不猜测） */
  parameters: {
    ratio: string;
    duration: number;
    /** 输出分辨率（官方顶层可选字段：480p / 720p / 1080p 等） */
    resolution?: string;
    /** 是否生成原生音频（官方字段 generate_audio；模型不支持音频时不发送） */
    generateAudio?: boolean;
    /** 是否保留水印（默认 true） */
    watermark?: boolean;
  };
}

export interface ArkTaskContent {
  video_url?: string;
  video_url_hd?: string;
  cover_url?: string;
  frames?: unknown[];
}

export interface ArkTaskResult {
  id: string;
  status: string;
  content?: ArkTaskContent;
  error?: { code?: string; message?: string } | null;
  created_at?: string;
  updated_at?: string;
}

/* ========== 请求体构建（纯函数，便于本地校验结构） ========== */

function buildContent(opts: CreateTaskOptions): ArkContentItem[] {
  const items: ArkContentItem[] = [{ type: 'text', text: opts.prompt }];

  // AI 虚拟人物：官方 asset_id 形式（asset://<AssetId>），role=reference_image，放在普通图片之前
  for (const person of opts.persons ?? []) {
    items.push({
      type: 'image_url',
      image_url: { url: `asset://${person.assetId}` },
      role: 'reference_image',
    });
  }

  // 参考图片：每张一个 content item，role = reference_image，顺序与「图片N」编号一致
  for (const url of opts.images ?? []) {
    items.push({ type: 'image_url', image_url: { url }, role: 'reference_image' });
  }

  // 参考音频：每段一个 content item，role = reference_audio，顺序与「音频N」编号一致
  for (const audio of opts.audios ?? []) {
    items.push({ type: 'audio_url', audio_url: { url: audio.dataUrl }, role: 'reference_audio' });
  }

  // 参考视频：每段一个 content item，role = reference_video
  for (const url of opts.videos ?? []) {
    items.push({ type: 'video_url', video_url: { url }, role: 'reference_video' });
  }

  return items;
}

/**
 * 构建创建任务的请求体（官方原生格式：字段位于顶层）。
 * 导出为纯函数，便于不发起真实请求即可核对结构。
 */
export function buildGenerationRequestBody(
  cfg: VideoModelConfig,
  opts: CreateTaskOptions,
): Record<string, unknown> {
  const model = resolveModelString(cfg);
  if (!model) {
    throw new ArkError(
      `模型「${cfg.label}」尚未配置：请在 server/config/video-models.ts 中填入 Model ID 或接入点 ID`,
      400,
      'MODEL_NOT_CONFIGURED',
    );
  }

  const p = opts.parameters;
  const body: Record<string, unknown> = {
    model,
    content: buildContent(opts),
    ratio: p.ratio,
    duration: p.duration,
  };

  // 以下均为官方支持的顶层可选字段，未提供时省略（不发送未确认的字段）
  if (p.resolution) body.resolution = p.resolution;
  if (p.generateAudio !== undefined) body.generate_audio = p.generateAudio;
  if (p.watermark !== undefined) body.watermark = p.watermark;

  return body;
}

/* ========== HTTP 请求封装 ========== */

interface ArkErrorBody {
  error?: { code?: string; message?: string; request_id?: string };
  code?: string;
  message?: string;
  request_id?: string;
  [key: string]: unknown;
}

/** 统一请求封装：带超时、Bearer 认证、错误映射（中文提示）+ Request ID 透传与日志埋点 */
async function request<T>(path: string, init?: RequestInit): Promise<T & { requestId?: string }> {
  const { apiKey, baseUrl } = getEffectiveArkConfig();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(init?.headers || {}),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await res.text();
  let body: (ArkErrorBody & T) | null = null;
  try {
    body = text ? (JSON.parse(text) as ArkErrorBody & T) : null;
  } catch {
    body = null;
  }

  const requestId = extractRequestId(body);

  // 日志埋点：所有方舟响应都记录 Request ID（成功与失败），便于事后反查
  console.log(`[ark] ${init?.method ?? 'GET'} ${path} -> ${res.status} requestId=${requestId || '-'}`);

  if (res.status === 401) {
    const msg = `火山方舟 API Key 无效或缺失，请在右上角「API 设置」或 .env 中填写 ARK_API_KEY${requestId ? `（Request ID：${requestId}）` : ''}`;
    throw new ArkError(msg, res.status, 'UNAUTHORIZED', body, requestId);
  }

  if (!res.ok) {
    const code = body?.error?.code || body?.code;
    const msg = body?.error?.message || body?.message || res.statusText;
    if (code === 'ModelNotFoundError' || /model.*not.*found|model.*not.*exist/i.test(msg || '')) {
      throw new ArkError(
        `模型未找到：请检查 server/config/video-models.ts 中该模型的 modelId / endpointId 是否与方舟控制台「开通管理」一致${requestId ? `（Request ID：${requestId}）` : ''}`,
        res.status,
        code,
        body,
        requestId,
      );
    }
    throw new ArkError(
      `方舟 API 错误 [${res.status}]${code ? ` (${code})` : ''}: ${msg || '未知错误'}${requestId ? `（Request ID：${requestId}）` : ''}`,
      res.status,
      code,
      body,
      requestId,
    );
  }

  return { ...(body ?? {}), requestId } as T & { requestId?: string };
}

/**
 * 创建视频生成任务
 * POST /contents/generations/tasks
 */
export async function createGenerationTask(
  cfg: VideoModelConfig,
  opts: CreateTaskOptions,
): Promise<{ id: string; requestId?: string }> {
  const body = buildGenerationRequestBody(cfg, opts);

  // 64MB 预检：在真正调用火山方舟之前，计算最终请求体（JSON.stringify）的 UTF-8 字节大小。
  // 超过安全阈值（60MB）直接拒绝，避免 Base64 素材把请求撑爆后被方舟拒绝。
  const bodyBytes = new TextEncoder().encode(JSON.stringify(body)).length;
  if (bodyBytes >= ARK_REQUEST_SAFE_BYTES) {
    throw new ArkError(
      `当前参考素材总数据量过大（约 ${(bodyBytes / 1024 / 1024).toFixed(1)}MB），Seedance API 单次请求不能超过 64MB。请删除部分素材或压缩图片/音频。`,
      400,
      'REQUEST_TOO_LARGE',
    );
  }

  try {
    return await request<{ id: string }>('/contents/generations/tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    // 敏感内容拦截：把 content 索引翻译成「图片N / 音频N」并附 Request ID
    if (err instanceof ArkError && isSensitiveContentError(err)) {
      const imageCount = opts.images?.length ?? 0;
      const audioCount = opts.audios?.length ?? 0;
      throw new ArkError(
        formatSensitiveTaskError(err, imageCount, audioCount),
        err.status,
        err.code,
        err.raw,
        err.requestId,
      );
    }
    throw err;
  }
}

/**
 * 查询任务状态
 * GET /contents/generations/tasks/{task_id}
 */
export async function getGenerationTask(
  taskId: string,
): Promise<ArkTaskResult & { requestId?: string }> {
  return request<ArkTaskResult>(`/contents/generations/tasks/${encodeURIComponent(taskId)}`);
}
