import { Router, type Request, type Response } from 'express';
import { findModel, resolveModelString, publicModels, validateDuration } from '../config/video-models.ts';
import { createGenerationTask, getGenerationTask, ArkError } from '../services/ark-client.ts';
import { NEWTOKEN_MODELS, findNewTokenModel, type NewTokenModelConfig } from '../config/newtoken-models.ts';
import { observedTokenPrice } from '../services/newtoken-price-evidence.ts';
import {
  createNewTokenOfficialTask,
  createNewTokenTask,
  getNewTokenOfficialTask,
  getNewTokenTask,
  getNewTokenAccount,
  listNewTokenAccounts,
  newTokenResolutions,
  newTokenMaxReferenceVideos,
  newTokenSeedanceGroupRatio,
  newTokenHappywanGroupRatio,
  listNewTokenModelIds,
  NewTokenError,
} from '../services/newtoken-client.ts';
import { validateImageDataUrl, validateAudioDataUrl, validateVideoDataUrl } from '../services/image-upload.ts';
import { invalidVideoReferenceRatio } from '../services/image-ratio.ts';
import { uploadToTos, isTosConfigured } from '../services/tos-upload.ts';
import { normalizePromptRefs, extractPersonRefs } from '../services/prompt-refs.ts';
import {
  attachTaskId,
  getBalance,
  recordExpense,
  recordRefund,
  recordUnpricedTask,
  refundFailedTask,
  getExpenseByTaskId,
  getBillingSummary,
  type BillingTransaction,
  WalletError,
} from '../services/billing-store.ts';
import { settleNewTokenTaskUsage } from '../services/newtoken-task-billing.ts';
import { checkGenerationBillingGuard } from '../services/generation-billing-guard.ts';
import { generationSubmissionStatus, linkGenerationSubmissionTask, markGenerationSubmissionUncertain, persistGenerationReferences } from '../middleware/generation-submission.ts';
import { getReadyArchiveByTask, queueVideoArchive, updateVideoArchiveMetadata } from '../services/video-archive.ts';
import {
  clearTaskHistory,
  deleteTaskHistory,
  getTaskHistory,
  importTaskHistory,
  listTaskHistory,
  upsertTaskHistory,
  type StoredTaskHistoryEntry,
  type StoredTaskStatus,
} from '../services/task-history-store.ts';

export const videoRouter = Router();

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ error: message });
}

/** 平台标识（前端展示/路由用） */
type Provider = 'ark' | 'newtoken';

/** 判断模型属于哪个平台（NewToken 模型 id 以 nt- 开头） */
function modelProvider(id: string): Provider {
  return id.startsWith('nt-') ? 'newtoken' : 'ark';
}

/** 前端用 model id 的最后一段绑定具体 NewToken 分组；主分组保持旧 id 兼容历史草稿。 */
function parseNewTokenModelSelection(id: string): { baseModelId: string; accountId: string } {
  const separator = id.lastIndexOf('@');
  if (separator <= 0) return { baseModelId: id, accountId: 'primary' };
  return {
    baseModelId: id.slice(0, separator),
    accountId: id.slice(separator + 1) || 'primary',
  };
}

function scopedNewTokenTaskId(prefix: 'nt' | 'nto', accountId: string, upstreamId: string): string {
  return accountId === 'primary' ? `${prefix}:${upstreamId}` : `${prefix}:${accountId}:${upstreamId}`;
}

function parseScopedNewTokenTaskId(rawId: string, prefix: 'nt:' | 'nto:'): { accountId: string; upstreamId: string } {
  const rest = rawId.slice(prefix.length);
  const separator = rest.indexOf(':');
  if (separator < 0) return { accountId: 'primary', upstreamId: rest };
  return {
    accountId: rest.slice(0, separator) || 'primary',
    upstreamId: rest.slice(separator + 1),
  };
}

function roundPoints(value: number): number {
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

/** 本地账本统一按 1 积分 = ¥1 估算；真实平台账单仍以上游为准。 */
function estimateNewTokenPoints(model: NewTokenModelConfig, duration: number, resolution?: string): number | undefined {
  if (model.pricePointsPerSecond !== undefined) return roundPoints(model.pricePointsPerSecond * duration);
  const pricePerMillion = (resolution ? model.priceCnyPerMillionTokensByResolution?.[resolution] : undefined)
    ?? model.priceCnyPerMillionTokens;
  const tokensPerSecond = (resolution ? model.estimatedTokensPerSecondByResolution?.[resolution] : undefined)
    ?? model.estimatedTokensPerSecond;
  if (model.billingMode === 'per-million-tokens'
    && pricePerMillion !== undefined
    && tokensPerSecond !== undefined) {
    return roundPoints(pricePerMillion * tokensPerSecond * duration / 1_000_000);
  }
  if (model.priceCnyPerSecond !== undefined) return roundPoints(model.priceCnyPerSecond * duration);
  if (model.estimatedCostCny30s !== undefined) return roundPoints(model.estimatedCostCny30s * duration / 30);
  return undefined;
}

const TOKEN_RATE_BY_RESOLUTION: Record<string, number> = {
  '480p': 9_360,
  '720p': 21_600,
  '1080p': 48_600,
  '4k': 194_400,
};

const SEEDANCE_OFFICIAL_PRICE_BY_MODEL: Record<string, { noVideo: Record<string, number>; withVideo: Record<string, number> }> = {
  'doubao-seedance-2-0-260128': { noVideo: { '480p': 46, '720p': 46, '1080p': 51, '4k': 26 }, withVideo: { '480p': 28, '720p': 28, '1080p': 31, '4k': 16 } },
  'doubao-seedance-2-0-fast-260128': { noVideo: { '480p': 37, '720p': 37 }, withVideo: { '480p': 22, '720p': 22 } },
  'doubao-seedance-2-0-mini-260615': { noVideo: { '480p': 23, '720p': 23 }, withVideo: { '480p': 14, '720p': 14 } },
  'doubao-seedance-2-5-260628': { noVideo: { '480p': 70, '720p': 70, '1080p': 77, '4k': 31 }, withVideo: { '480p': 42, '720p': 42, '1080p': 46, '4k': 19 } },
  'doubao-seedance-2-5-flash-261115': { noVideo: { '480p': 46, '720p': 46, '1080p': 51 }, withVideo: { '480p': 28, '720p': 28, '1080p': 31 } },
  'doubao-seedance-2-6-261215': { noVideo: { '720p': 70, '1080p': 77, '4k': 31 }, withVideo: { '720p': 42, '1080p': 46, '4k': 19 } },
  'doubao-seedance-2-6-flash-261215': { noVideo: { '480p': 31, '720p': 28, '1080p': 25 }, withVideo: { '480p': 19, '720p': 17, '1080p': 15 } },
};

function discountedResolutionRates(rates: Record<string, number>, ratio: number): Record<string, number> {
  return Object.fromEntries(Object.entries(rates).map(([resolution, price]) => [resolution, roundPoints(price * ratio)]));
}

function pricedNewTokenModel(model: NewTokenModelConfig, accountId: string, accountLabel: string, referenceVideo = false, resolution?: string): {
  model: NewTokenModelConfig;
  evidence: ReturnType<typeof observedTokenPrice>;
} {
  const evidence = observedTokenPrice(accountLabel, model.platformModel);
  if (model.platformModel === 'happywan' && model.priceCnyPerMillionTokensByResolution) {
    const configuredRatio = newTokenHappywanGroupRatio(accountId);
    if (configuredRatio === undefined) {
      return {
        model: {
          ...model,
          priceCnyPerMillionTokens: undefined,
          priceCnyPerMillionTokensByResolution: undefined,
          estimatedTokensPerSecond: undefined,
          estimatedCostCny30s: undefined,
        },
        evidence,
      };
    }
    const ratio = configuredRatio;
    const prices = discountedResolutionRates(model.priceCnyPerMillionTokensByResolution, ratio);
    const selectedResolution = resolution || model.capabilities.resolutions[0] || '720p';
    const price = prices[selectedResolution];
    const density = model.estimatedTokensPerSecondByResolution?.[selectedResolution];
    return {
      model: {
        ...model,
        priceCnyPerMillionTokensByResolution: prices,
        priceCnyPerMillionTokens: price,
        estimatedTokensPerSecond: density,
        estimatedCostCny30s: price !== undefined && density !== undefined
          ? roundPoints(price * density * 30 / 1_000_000)
          : undefined,
      },
      evidence,
    };
  }

  const officialPrices = SEEDANCE_OFFICIAL_PRICE_BY_MODEL[model.platformModel];
  const groupRatio = newTokenSeedanceGroupRatio(accountId) ?? evidence?.groupRatio;
  if (officialPrices && groupRatio === undefined) {
    return {
      model: {
        ...model,
        priceCnyPerMillionTokens: undefined,
        priceCnyPerMillionTokensByResolution: undefined,
        priceCnyPerMillionTokensWithVideoRefByResolution: undefined,
        estimatedTokensPerSecond: undefined,
        estimatedCostCny30s: undefined,
      },
      evidence,
    };
  }
  if (officialPrices && groupRatio !== undefined) {
    const selectedResolution = resolution || model.capabilities.resolutions[0] || '720p';
    const noVideoPrices = discountedResolutionRates(officialPrices.noVideo, groupRatio);
    const withVideoPrices = discountedResolutionRates(officialPrices.withVideo, groupRatio);
    const activePrices = referenceVideo ? withVideoPrices : noVideoPrices;
    const price = activePrices[selectedResolution];
    const density = TOKEN_RATE_BY_RESOLUTION[selectedResolution];
    return {
      model: {
        ...model,
        priceCnyPerMillionTokensByResolution: noVideoPrices,
        priceCnyPerMillionTokensWithVideoRefByResolution: withVideoPrices,
        estimatedTokensPerSecondByResolution: TOKEN_RATE_BY_RESOLUTION,
        priceCnyPerMillionTokens: price,
        estimatedTokensPerSecond: density,
        estimatedCostCny30s: price !== undefined && density !== undefined
          ? roundPoints(price * density * 30 / 1_000_000)
          : undefined,
      },
      evidence,
    };
  }

  if (model.id !== 'nt-doubao-sd2.5-token' && model.id !== 'nt-doubao-sd2.5-flash-token') return { model, evidence };
  const price = evidence?.priceCnyPerMillionTokens
    ?? (model.id === 'nt-doubao-sd2.5-flash-token' ? referenceVideo ? 14 : 23 : model.priceCnyPerMillionTokens);
  if (price === undefined) return { model, evidence };
  return {
    model: {
      ...model,
      priceCnyPerMillionTokens: price,
      estimatedCostCny30s: model.estimatedTokensPerSecond === undefined
        ? undefined
        : roundPoints(price * model.estimatedTokensPerSecond * 30 / 1_000_000),
    },
    evidence,
  };
}

function estimateArkPoints(modelId: string, resolution: string, duration: number, fallback?: number): number | undefined {
  const resolutionPrices: Record<string, Record<string, number>> = {
    'seedance-2-5': { '480p': 0.673, '720p': 1.512 },
    'seedance-2-0': { '720p': 0.99, '1080p': 2.48 },
    'seedance-2-0-fast': { '480p': 0.37, '720p': 0.8 },
    'seedance-2-0-mini': { '480p': 0.23, '720p': 0.5 },
  };
  const perSecond = resolutionPrices[modelId]?.[resolution] ?? fallback;
  return perSecond === undefined ? undefined : roundPoints(perSecond * duration);
}

function refundReservation(transaction: BillingTransaction | undefined, modelId: string, modelLabel: string, scope?: string): void {
  if (!transaction) return;
  recordRefund(transaction.amount, {
    note: `任务提交失败，退回预扣积分：${modelLabel}`,
    taskId: transaction.taskId,
    modelId,
    modelLabel,
  }, scope);
}

/** 官方 Token 任务完成后，把平台 usage.total_tokens 折算成真实金额并校准本地预扣。 */
interface CreateTaskBody {
  submissionId?: string;
  model?: string;
  mode?: 'text2video' | 'image2video' | 'full-reference';
  prompt?: string;
  /** 参考图片 data URL 数组（按「图片N」编号顺序） */
  images?: string[];
  /** 参考音频数组（按「音频N」编号顺序；duration 由前端测得，服务端复核） */
  audios?: Array<{ dataUrl?: string; duration?: number }>;
  /** 参考视频 data URL 数组（按「视频N」编号顺序） */
  videos?: string[];
  /** 已认证（Active）的 AI 虚拟人物资产（按「人物N」顺序，含官方 Asset ID） */
  persons?: Array<{ displayName?: string; assetId?: string }>;
  parameters?: {
    ratio?: string;
    resolution?: string;
    duration?: number;
    generateAudio?: boolean;
    watermark?: boolean;
  };
  /** 本机项目上下文，仅用于历史/归档，不会发送到上游平台。 */
  projectId?: string;
  projectName?: string;
  nodeId?: string;
}

function taskOwner(res: Response): string {
  return String(res.locals.user?.id || 'owner');
}

function ambiguousProviderResult(error: unknown): boolean {
  if (error instanceof NewTokenError) return error.code === 'NETWORK_ERROR' || !error.status || error.status >= 500;
  if (error instanceof ArkError) return !error.status || error.status >= 500;
  // A transport-level exception after entering the provider call has no reliable
  // signal that the remote POST was not accepted.
  return true;
}

function archiveMetadata(entry: StoredTaskHistoryEntry | undefined, billing?: BillingTransaction) {
  return {
    modelId: entry?.modelId || billing?.modelId,
    modelLabel: entry?.modelLabel || billing?.modelLabel,
    prompt: entry?.prompt,
    projectId: entry?.projectId,
    projectName: entry?.projectName,
    nodeId: entry?.nodeId,
    durationSeconds: entry?.durationSeconds || billing?.durationSeconds,
    ratio: entry?.ratio,
    resolution: entry?.resolution,
    estimatedPoints: entry?.estimatedPoints ?? billing?.estimatedAmount ?? billing?.amount,
    actualPoints: entry?.actualPoints ?? billing?.actualAmount,
    coverUrl: entry?.coverUrl,
  };
}

function recordTaskProgress(
  res: Response,
  taskId: string,
  status: StoredTaskStatus,
  patch: Partial<StoredTaskHistoryEntry> = {},
): StoredTaskHistoryEntry {
  const owner = taskOwner(res);
  const scope = res.locals.scope as string | undefined;
  const previous = getTaskHistory(owner, taskId);
  const billing = getExpenseByTaskId(taskId, scope);
  return upsertTaskHistory(owner, {
    modelId: previous?.modelId || billing?.modelId,
    modelLabel: previous?.modelLabel || billing?.modelLabel || '未知模型',
    mode: previous?.mode || 'text2video',
    prompt: previous?.prompt || '（历史任务，原提示词未保存）',
    status,
    createdAt: previous?.createdAt || (billing?.createdAt ? new Date(billing.createdAt).getTime() : Date.now()),
    estimatedPoints: previous?.estimatedPoints ?? billing?.estimatedAmount ?? billing?.amount,
    actualPoints: billing?.actualAmount ?? previous?.actualPoints,
    ...patch,
    taskId,
    updatedAt: Date.now(),
  });
}

function publicTaskHistory(entry: StoredTaskHistoryEntry): Omit<StoredTaskHistoryEntry, 'ownerId' | 'billingScope' | 'recoveryEnabled' | 'nextPollAt' | 'pollErrors' | 'checkedAt'> {
  const { ownerId: _ownerId, billingScope: _billingScope, recoveryEnabled: _recoveryEnabled, nextPollAt: _nextPollAt, pollErrors: _pollErrors, checkedAt: _checkedAt, ...visible } = entry;
  return visible;
}

/** GET /api/video/models —— 模型配置列表（含配置状态与能力限制，供前端渲染与校验） */
videoRouter.get('/models', async (_req: Request, res: Response) => {
  const arkModels = publicModels().map((m) => ({ ...m, provider: 'ark' as Provider }));
  const configuredAccounts = listNewTokenAccounts();
  // 即使尚未配置 Key，也保留静态模型清单；没有可验证的分组就标为 unknown，不能提交。
  const accounts = configuredAccounts.length > 0
    ? configuredAccounts
    : [{ id: 'primary', label: '未配置 API', apiKey: '', baseUrl: '', origin: '' }];
  const catalogs = await Promise.all(accounts.map(async (account) => {
    if (!account.apiKey) return { account, ids: null as Set<string> | null };
    try {
      return { account, ids: new Set(await listNewTokenModelIds(account.id)) };
    } catch (error) {
      console.warn(`[video] cannot refresh NewToken catalog for ${account.id}:`, error instanceof Error ? error.message : error);
      if (error instanceof NewTokenError && (error.status === 401 || error.status === 403)) {
        // An authorization error is not proof that a model is absent. Keep the
        // account's catalog state unknown so the picker does not label it as
        // definitively unavailable; it remains non-submittable either way.
        return { account, ids: null as Set<string> | null };
      }
      return { account, ids: null as Set<string> | null };
    }
  }));
  const ntModels = catalogs.flatMap(({ account, ids }) => NEWTOKEN_MODELS.map((m) => {
    const localId = account.id === 'primary' ? m.id : `${m.id}@${account.id}`;
    const capabilities = {
      ...m.capabilities,
      resolutions: newTokenResolutions(account.id, m.platformModel, m.capabilities.resolutions),
      maxReferenceVideos: newTokenMaxReferenceVideos(account.id, m.capabilities.maxReferenceVideos ?? 0),
    };
    const { model: priced, evidence } = pricedNewTokenModel(m, account.id, account.label, false, capabilities.resolutions[0]);
    const accountAvailability = ids === null
      ? 'unknown'
      : ids.has(m.platformModel) ? 'available' : 'unavailable';
    const hasObservedUsagePrice = m.id === 'nt-doubao-sd2.5-token' || m.id === 'nt-doubao-sd2.5-flash-token';
    const hasGroupPrice = !!priced.priceCnyPerMillionTokensByResolution;
    const isHappywan = m.platformModel === 'happywan';
    return {
      id: localId,
      label: m.label,
      desc: hasObservedUsagePrice
        ? evidence
          ? `官方任务协议 · 最近账单 ${evidence.groupRatio} 倍率 · ¥${priced.priceCnyPerMillionTokens}/百万 Token · 历史用量估算30秒约 ¥${priced.estimatedCostCny30s}`
          : m.id === 'nt-doubao-sd2.5-flash-token'
            ? '官方任务协议 · 按广场最低 5 折参考价估算；当前密钥分组未核实，按实际 Token 结算'
            : '官方任务协议 · 当前密钥分组价格未知；下方数字仅为旧配置估算'
        : m.desc,
      modelId: m.platformModel,
      endpointId: null,
      verified: m.verified,
      // 每个 Key/分组独立以 /v1/models 为准；旧模型仍显示，但 unavailable/unknown 不可提交。
      configured: !!account.apiKey && accountAvailability === 'available',
      accountAvailability,
      accountId: account.id,
      accountLabel: account.label,
      familyId: m.familyId,
      familyLabel: m.familyLabel,
      channelLabel: `${hasObservedUsagePrice
        ? evidence ? `官方任务 · 账单 ${evidence.groupRatio} 倍率` : '官方任务 · 倍率待核'
        : m.channelLabel} · ${account.label}`,
      successRate: m.successRate,
      localTestStatus: m.localTestStatus,
      apiProtocol: m.apiProtocol || 'videos',
      pricePointsPerSecond: m.pricePointsPerSecond,
      priceCnyPerSecond: m.priceCnyPerSecond,
      billingMode: m.billingMode,
      priceCnyPerMillionTokens: priced.priceCnyPerMillionTokens,
      priceCnyPerMillionTokensByResolution: priced.priceCnyPerMillionTokensByResolution,
      priceCnyPerMillionTokensWithVideoRefByResolution: priced.priceCnyPerMillionTokensWithVideoRefByResolution,
      priceConfidence: hasObservedUsagePrice
        ? evidence ? (evidence.stale ? 'stale' : 'observed') : 'unverified'
        : (hasGroupPrice && (!isHappywan || newTokenHappywanGroupRatio(account.id) !== undefined))
          ? 'group-estimate'
          : m.billingMode === 'per-million-tokens' && m.apiProtocol === 'official-tasks' && !newTokenSeedanceGroupRatio(account.id)
            ? 'unverified'
          : undefined,
      estimatedTokensPerSecond: m.estimatedTokensPerSecond,
      estimatedTokensPerSecondByResolution: priced.estimatedTokensPerSecondByResolution,
      estimatedCostCny30s: priced.estimatedCostCny30s,
      priceNote: isHappywan
        ? `${m.priceNote} 当前账号折扣倍率 ${newTokenHappywanGroupRatio(account.id) ?? '未配置'}；渠道时长、比例及参考素材数量尚未从账号模型详情核实。`
        : hasGroupPrice
        ? `按官方分辨率 Token 档价 × ${newTokenSeedanceGroupRatio(account.id) ?? evidence?.groupRatio}x 分组倍率估算，清晰度变化会改变费用；实际按 usage.total_tokens 结算。4K Token 密度按 3840×2160、24FPS 推算，未做付费生成验证。`
        : m.apiProtocol === 'official-tasks' && m.platformModel.startsWith('doubao-seedance-') && !newTokenSeedanceGroupRatio(account.id) && !evidence
        ? '该密钥的模型目录可用，但分组折扣尚未核实；不显示其他密钥的旧估价，实际费用需以该组账单确认。'
        : evidence
        ? `该密钥 ${evidence.group} 分组在 ${new Date(evidence.observedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} 的真实账单倍率 ${evidence.groupRatio}；按同一组历史 Token 用量估算，非本次保证价${evidence.stale ? '（账单已超过 7 天）' : ''}。成功率 ${m.successRate}% 为 2026-09-02 历史值，最终费用以上游账单为准。`
        : hasObservedUsagePrice
          ? `${account.label} 尚无可核实的近期账单；¥${m.priceCnyPerMillionTokens}/百万 Token 为旧配置估算，当前倍率及实际费用未知，勿当作已核价。`
          : account.id === 'primary'
        ? (m.priceNote || `模型广场参考价；成功率 ${m.successRate}%（2026-09-02）`)
        : `${m.priceNote || `模型广场参考价；成功率 ${m.successRate}%（2026-09-02）`}；${account.label} 的实时分组价需以平台账单为准`,
      capabilities,
      provider: 'newtoken' as Provider,
    };
  }));
  res.json({ models: [...arkModels, ...ntModels] });
});

/** 服务端永久任务历史；首次读取时从账本补回旧任务 ID。 */
videoRouter.get('/history', (_req: Request, res: Response) => {
  const owner = taskOwner(res);
  const scope = res.locals.scope as string | undefined;
  const summary = getBillingSummary(scope);
  // Adopt pre-existing in-flight history into server-side recovery once its owner is known.
  for (const entry of listTaskHistory(owner)) {
    if (!entry.recoveryEnabled && (entry.status === 'queued' || entry.status === 'running')) {
      upsertTaskHistory(owner, {
        ...entry,
        ownerId: owner,
        billingScope: scope ?? null,
        recoveryEnabled: true,
        nextPollAt: 0,
      });
    }
  }
  for (const entry of listTaskHistory(owner)) {
    if (entry.taskId.startsWith('img:')) deleteTaskHistory(owner, entry.taskId);
  }
  const byTask = new Map(summary.transactions
    .filter((item) => item.taskId && !item.taskId.startsWith('img:'))
    .map((item) => [item.taskId as string, item]));
  for (const [taskId, transaction] of byTask) {
    if (getTaskHistory(owner, taskId)) continue;
    const archived = getReadyArchiveByTask(owner, taskId);
    const failed = summary.transactions.some((item) => item.taskId === taskId && item.type === 'refund');
    upsertTaskHistory(owner, {
      taskId,
      modelId: transaction.modelId,
      modelLabel: transaction.modelLabel || '未知模型',
      mode: 'text2video',
      prompt: '（从本地账本恢复，原提示词未保存）',
      status: archived ? 'succeeded' : failed ? 'failed' : 'unknown',
      videoUrl: archived ? `/api/media/archive/${archived.id}/file` : undefined,
      createdAt: new Date(transaction.createdAt).getTime(),
      updatedAt: Date.now(),
      durationSeconds: transaction.durationSeconds,
      estimatedPoints: transaction.estimatedAmount ?? transaction.amount,
      actualPoints: transaction.actualAmount,
    });
  }
  const history = listTaskHistory(owner).map((entry) => {
    const archived = getReadyArchiveByTask(owner, entry.taskId);
    return archived ? { ...entry, status: 'succeeded' as const, videoUrl: `/api/media/archive/${archived.id}/file` } : entry;
  }).map(publicTaskHistory);
  res.json({ history });
});

/** 把旧浏览器 localStorage 历史幂等迁移到服务端。 */
videoRouter.post('/history/import', (req: Request, res: Response) => {
  const owner = taskOwner(res);
  const scope = res.locals.scope as string | undefined;
  const incoming = Array.isArray(req.body?.history) ? req.body.history : [];
  const imported = importTaskHistory(owner, incoming);
  for (const entry of imported) {
    if (!entry.recoveryEnabled && (entry.status === 'queued' || entry.status === 'running')) {
      upsertTaskHistory(owner, { ...entry, ownerId: owner, billingScope: scope ?? null, recoveryEnabled: true, nextPollAt: 0 });
    }
  }
  const history = listTaskHistory(owner);
  for (const entry of history) updateVideoArchiveMetadata(owner, entry.taskId, archiveMetadata(entry));
  res.json({ history: history.map(publicTaskHistory) });
});

videoRouter.put('/history/:taskId', (req: Request, res: Response) => {
  const owner = taskOwner(res);
  const taskId = req.params.taskId;
  const status = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'].includes(String(req.body?.status))
    ? req.body.status as StoredTaskStatus
    : (getTaskHistory(owner, taskId)?.status || 'unknown');
  const entry = recordTaskProgress(res, taskId, status, req.body || {});
  updateVideoArchiveMetadata(owner, taskId, archiveMetadata(entry, getExpenseByTaskId(taskId, res.locals.scope)));
  res.json({ entry: publicTaskHistory(entry) });
});

videoRouter.delete('/history', (_req: Request, res: Response) => {
  clearTaskHistory(taskOwner(res));
  res.json({ ok: true });
});

/** GET /api/video/submissions/:id —— 查询一个提交编号的持久化结果，不会调用上游。 */
videoRouter.get('/submissions/:id', (req: Request, res: Response) => {
  const submission = generationSubmissionStatus(taskOwner(res), 'video', req.params.id);
  if (!submission) return fail(res, 404, '未找到该生成提交记录');
  if (submission.state === 'created') {
    return res.json({ submissionId: submission.submissionId, status: 'created', summary: submission.summary, result: submission.responseBody });
  }
  if (submission.state === 'rejected') {
    return res.json({ submissionId: submission.submissionId, status: 'rejected', summary: submission.summary, error: submission.responseBody?.error || '提交未成功' });
  }
  return res.status(202).json({
    submissionId: submission.submissionId,
    status: submission.state,
    summary: submission.summary,
    taskId: submission.taskId,
    message: submission.state === 'uncertain'
      ? (submission.responseBody?.message || '上游提交结果无法确认。请先到平台任务记录核对，不要再次提交。')
      : '原始提交仍在处理中；这里只查询状态，不会创建新任务。',
  });
});

/** POST /api/video/tasks —— 创建视频生成任务（文生视频 / 图生视频 / 全能参考 共用；支持 火山方舟 / NewToken 两个平台） */
videoRouter.post('/tasks', async (req: Request, res: Response) => {
  const imageRatioError = invalidVideoReferenceRatio(req.body?.images);
  if (imageRatioError) return fail(res, 400, imageRatioError);
  try {
    const body = (req.body || {}) as CreateTaskBody;
    const scope = res.locals.scope as string | undefined;
    const submissionBillingId = `submission:video:${body.submissionId || 'legacy'}`;

    const provider = modelProvider(body.model || '');

    // ---- NewToken 平台：独立的分支（模型配置、参数校验、请求格式均不同） ----
    if (provider === 'newtoken') {
      const selection = parseNewTokenModelSelection(body.model || '');
      const ntModel = findNewTokenModel(selection.baseModelId);
      if (!ntModel) return fail(res, 400, `未知模型：${body.model}`);
      const account = getNewTokenAccount(selection.accountId);
      if (!account) return fail(res, 400, `中转 API 通道不存在：${selection.accountId}`);
      const modelLabel = `${ntModel.label} · ${account.label}`;

      // Recheck the account catalog before uploads, local billing reservations,
      // and task creation. This is read-only and prevents stale UI state from
      // reaching an unavailable (and potentially billable) upstream channel.
      let accountModelIds: string[];
      try {
        accountModelIds = await listNewTokenModelIds(selection.accountId, { requireFresh: true });
      } catch (error) {
        if (error instanceof NewTokenError && (error.status === 401 || error.status === 403)) {
          return fail(res, 403, `NewToken「${account.label}」密钥无权访问该分组或已失效，已阻止提交；请在平台检查分组权限`);
        }
        return fail(res, 503, `暂时无法核对 NewToken「${account.label}」的可用模型，为避免误扣费已停止提交，请稍后重试`);
      }
      if (!accountModelIds.includes(ntModel.platformModel)) {
        return fail(
          res,
          400,
          `当前 NewToken「${account.label}」未开放模型 ${ntModel.platformModel}，已阻止提交以避免失败或误扣费`,
        );
      }

      const prompt = (body.prompt || '').trim();
      if (!prompt) return fail(res, 400, '提示词不能为空');

      const mode: 'text2video' | 'image2video' | 'full-reference' =
        body.mode === 'image2video' || body.mode === 'full-reference' ? body.mode : 'text2video';
      const rawImages = Array.isArray(body.images) ? body.images : [];
      const rawAudios = Array.isArray(body.audios) ? body.audios : [];
      const rawVideos = Array.isArray(body.videos) ? body.videos : [];
      const rawPersons = Array.isArray(body.persons) ? body.persons : [];
      const caps = {
        ...ntModel.capabilities,
        resolutions: newTokenResolutions(selection.accountId, ntModel.platformModel, ntModel.capabilities.resolutions),
        maxReferenceVideos: newTokenMaxReferenceVideos(selection.accountId, ntModel.capabilities.maxReferenceVideos ?? 0),
      };
      const params = body.parameters || {};
      const ratio = params.ratio || caps.ratios[0], resolution = params.resolution || caps.resolutions[0];
      const duration = params.duration === undefined || params.duration === null ? caps.duration.min : Number(params.duration);
      const durationErr = validateDuration(caps, duration);
      if (durationErr) return fail(res, 400, `${ntModel.label} ${durationErr}`);
      if (!caps.ratios.includes(ratio)) return fail(res, 400, `模型 ${modelLabel} 不支持比例 ${ratio}`);
      if (!caps.resolutions.includes(resolution)) return fail(res, 400, `模型 ${modelLabel} 不支持分辨率 ${resolution}`);
      const { model: pricedModel, evidence: priceEvidence } = pricedNewTokenModel(ntModel, selection.accountId, account.label, rawVideos.length > 0, resolution);
      const missingResolutionPrice = ntModel.apiProtocol === 'official-tasks'
        && ntModel.platformModel.startsWith('doubao-seedance-')
        && resolution !== '720p'
        && pricedModel.priceCnyPerMillionTokensByResolution?.[resolution] === undefined;
      const estimatedPoints = missingResolutionPrice ? undefined : estimateNewTokenPoints(pricedModel, duration, resolution);
      const beforeUpload = checkGenerationBillingGuard({ isAdmin: !!res.locals.user?.isAdmin, scope, estimatedCost: estimatedPoints, balance: scope ? getBalance(scope) : undefined, itemLabel: '该视频模型' });
      if (!beforeUpload.allowed) return fail(res, beforeUpload.status, beforeUpload.message);

      if (rawAudios.length > 0 && ntModel.apiProtocol !== 'official-tasks') {
        return fail(res, 400, '当前 NewToken 精选渠道尚未接入参考音频，请先移除音频');
      }
      if (rawPersons.length > 0) {
        return fail(res, 400, '当前 NewToken 精选渠道尚未接入 AI 人物资产，请先移除人物');
      }
      if (rawImages.length > caps.maxReferenceImages) {
        return fail(
          res,
          400,
          `${modelLabel} 的「${ntModel.channelLabel}」最多支持 ${caps.maxReferenceImages} 张参考图片（当前 ${rawImages.length} 张）`,
        );
      }
      const maxReferenceVideos = caps.maxReferenceVideos ?? 0;
      if (rawVideos.length > maxReferenceVideos) {
        return fail(
          res,
          400,
          `${modelLabel} 的「${ntModel.channelLabel}」最多支持 ${maxReferenceVideos} 个参考视频（当前 ${rawVideos.length} 个）`,
        );
      }
      for (const raw of rawVideos) {
        if (typeof raw !== 'string') return fail(res, 400, '参考视频数据格式不正确');
        const validated = validateVideoDataUrl(raw);
        if (!validated.ok) return fail(res, 400, validated.error);
      }
      const validatedAudios: Array<{ dataUrl: string; duration?: number }> = [];
      let totalAudioDuration = 0;
      for (const raw of rawAudios) {
        if (!raw || typeof raw.dataUrl !== 'string') return fail(res, 400, '参考音频数据格式不正确');
        const validated = validateAudioDataUrl(raw.dataUrl);
        if (!validated.ok) return fail(res, 400, validated.error);
        const parsedDuration = Number(raw.duration);
        const audioDuration = Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : undefined;
        if (audioDuration !== undefined && audioDuration < caps.minReferenceAudioDuration) {
          return fail(res, 400, `${modelLabel} 单段参考音频最短 ${caps.minReferenceAudioDuration} 秒（当前 ${audioDuration.toFixed(1)} 秒）`);
        }
        if (audioDuration !== undefined && caps.maxReferenceAudioDuration > 0 && audioDuration > caps.maxReferenceAudioDuration) {
          return fail(res, 400, `${modelLabel} 单段参考音频最长 ${caps.maxReferenceAudioDuration} 秒（当前 ${audioDuration.toFixed(1)} 秒）`);
        }
        if (audioDuration !== undefined) totalAudioDuration += audioDuration;
        validatedAudios.push({ dataUrl: validated.dataUrl, duration: audioDuration });
      }
      if (validatedAudios.length > caps.maxReferenceAudios) {
        return fail(res, 400, `${modelLabel} 最多支持 ${caps.maxReferenceAudios} 段参考音频（当前 ${validatedAudios.length} 段）`);
      }
      if (caps.maxTotalReferenceAudioDuration > 0 && totalAudioDuration > caps.maxTotalReferenceAudioDuration) {
        return fail(res, 400, `参考音频总时长已超过模型限制（${totalAudioDuration.toFixed(1)}s > ${caps.maxTotalReferenceAudioDuration}s）`);
      }
      if (mode === 'text2video' && (rawImages.length > 0 || rawAudios.length > 0 || rawVideos.length > 0)) {
        return fail(res, 400, '文生视频模式不能携带参考图片、音频或视频，请切换到图生视频或全能参考');
      }
      if (mode === 'image2video' && rawImages.length === 0) {
        return fail(res, 400, '图生视频模式至少需要一张参考图片');
      }
      if (mode === 'image2video' && (rawAudios.length > 0 || rawVideos.length > 0)) {
        return fail(res, 400, '图生视频模式不支持参考音频或视频，请切换到全能参考');
      }
      if (mode === 'full-reference' && rawImages.length === 0 && rawVideos.length === 0) {
        return fail(res, 400, '全能参考模式请至少添加一张参考图片或一个参考视频');
      }

      if (!await persistGenerationReferences(req, res)) return;

      // ---- NewToken 参考图片：平台要求 HTTP/HTTPS URL（请求体限 1MB，不支持 Base64）。
      // 先把浏览器上传的 data URL 上传到 TOS 私有桶，拿临时签名 URL 再传给平台。
      const imageUrls: string[] = [];
      if (rawImages.length > 0) {
        if (!isTosConfigured()) {
          return fail(
            res,
            400,
            'NewToken 平台图生视频需要先把图片上传到 TOS（不支持 Base64），请在 .env 中配置 VOLC_ACCESS_KEY / VOLC_SECRET_KEY / TOS_BUCKET / TOS_REGION',
          );
        }
        for (const raw of rawImages) {
          if (typeof raw !== 'string') return fail(res, 400, '参考图片数据格式不正确');
          const v = validateImageDataUrl(raw);
          if (!v.ok) return fail(res, 400, v.error);
          const mime = /^data:(image\/[a-z0-9.+-]+);/.exec(v.dataUrl)?.[1] || 'image/png';
          const buffer = Buffer.from(v.dataUrl.split(',')[1] || '', 'base64');
          const upload = await uploadToTos(buffer, mime, `newtoken-ref-${Date.now()}.png`, 'video-refs');
          if (!upload.ok) return fail(res, 400, upload.error);
          imageUrls.push(upload.url);
        }
      }
      const audioUrls: string[] = [];
      if (validatedAudios.length > 0) {
        if (!isTosConfigured()) {
          return fail(res, 400, 'NewToken 平台参考音频需要先上传到 TOS，请在 .env 中配置 VOLC_ACCESS_KEY / VOLC_SECRET_KEY / TOS_BUCKET / TOS_REGION');
        }
        for (const audio of validatedAudios) {
          const mime = /^data:(audio\/[a-z0-9.+-]+);/.exec(audio.dataUrl)?.[1] || 'audio/mpeg';
          const extension = mime.includes('wav') ? 'wav' : 'mp3';
          const buffer = Buffer.from(audio.dataUrl.split(',')[1] || '', 'base64');
          const upload = await uploadToTos(buffer, mime, `newtoken-ref-audio-${Date.now()}.${extension}`, 'video-audio-refs');
          if (!upload.ok) return fail(res, 400, upload.error);
          audioUrls.push(upload.url);
        }
      }
      const videoUrls: string[] = [];
      if (rawVideos.length > 0) {
        if (!isTosConfigured()) {
          return fail(res, 400, 'NewToken 平台参考视频需要先上传到 TOS，请在 .env 中配置 VOLC_ACCESS_KEY / VOLC_SECRET_KEY / TOS_BUCKET / TOS_REGION');
        }
        for (const raw of rawVideos) {
          const validated = validateVideoDataUrl(raw);
          if (!validated.ok) return fail(res, 400, validated.error);
          const mime = /^data:(video\/[a-z0-9.+-]+);/i.exec(validated.dataUrl)?.[1] || 'video/mp4';
          const extension = mime.includes('quicktime') ? 'mov' : mime.includes('webm') ? 'webm' : 'mp4';
          const buffer = Buffer.from(validated.dataUrl.split(',')[1] || '', 'base64');
          const upload = await uploadToTos(buffer, mime, `newtoken-ref-video-${Date.now()}.${extension}`, 'video-refs');
          if (!upload.ok) return fail(res, 400, upload.error);
          videoUrls.push(upload.url);
        }
      }

      const billingGuard = checkGenerationBillingGuard({
        isAdmin: !!res.locals.user?.isAdmin,
        scope,
        estimatedCost: estimatedPoints,
        balance: scope ? getBalance(scope) : undefined,
        itemLabel: '该视频模型',
      });
      if (!billingGuard.allowed) return fail(res, billingGuard.status, billingGuard.message);
      let billingTransaction: BillingTransaction | undefined;
      if (estimatedPoints !== undefined && estimatedPoints > 0) {
        billingTransaction = recordExpense(estimatedPoints, {
          note: `视频生成预扣：${modelLabel} · ${duration}秒 · ${resolution}${priceEvidence ? ` · 账单参考倍率 ${priceEvidence.groupRatio}` : ''}`,
          taskId: submissionBillingId,
          modelId: ntModel.id,
          modelLabel,
          estimatedAmount: estimatedPoints,
          estimatedPricePerMillionTokens: pricedModel.billingMode === 'per-million-tokens'
            ? pricedModel.priceCnyPerMillionTokens : undefined,
          durationSeconds: duration,
          billingSource: 'local-estimate',
        }, scope);
      }

      const createTask = ntModel.apiProtocol === 'official-tasks' ? createNewTokenOfficialTask : createNewTokenTask;
      let task;
      try {
        task = await createTask({
          model: ntModel.platformModel,
          prompt,
          imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
          audioUrls: audioUrls.length > 0 ? audioUrls : undefined,
          videoUrls: videoUrls.length > 0 ? videoUrls : undefined,
          imageInput: ntModel.imageInput,
          parameters: {
            ratio,
            resolution,
            duration,
            generateAudio: caps.audio ? params.generateAudio !== false : undefined,
            watermark: params.watermark === true,
          },
        }, selection.accountId);
        res.locals.providerSubmissionAccepted = true;
      } catch (error) {
        if (ambiguousProviderResult(error)) {
          if (!billingTransaction) recordUnpricedTask({
            note: `视频提交结果待核实，价格未知：${modelLabel}`,
            taskId: submissionBillingId,
            modelId: ntModel.id,
            modelLabel,
          }, scope);
          const message = '上游创建请求已发出但未收到可确认结果。预扣暂不退回，工作台不会自动重发；请先核对 NewToken 任务记录。';
          markGenerationSubmissionUncertain(res, message);
          return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
        }
        refundReservation(billingTransaction, ntModel.id, modelLabel, scope);
        throw error;
      }

      const taskId = task.taskId || task.task_id || task.id;
      if (!taskId) {
        if (!billingTransaction) recordUnpricedTask({
          note: `视频提交结果待核实，价格未知：${modelLabel}`,
          taskId: submissionBillingId,
          modelId: ntModel.id,
          modelLabel,
        }, scope);
        const message = 'NewToken 已响应但未返回任务 ID，无法判断是否已创建。预扣暂不退回，也不会自动重发；请先核对平台任务记录。';
        markGenerationSubmissionUncertain(res, message);
        return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
      }
      const taskPrefix: 'nt' | 'nto' = ntModel.apiProtocol === 'official-tasks' ? 'nto' : 'nt';
      const fullTaskId = scopedNewTokenTaskId(taskPrefix, selection.accountId, taskId);
      linkGenerationSubmissionTask(res, fullTaskId);
      if (billingTransaction) attachTaskId(billingTransaction.id, fullTaskId, scope);
      else recordUnpricedTask({
        note: `视频任务已提交；该渠道价格未知，未自动扣费：${modelLabel}`,
        taskId: fullTaskId,
        modelId: ntModel.id,
        modelLabel,
      }, scope);
      upsertTaskHistory(taskOwner(res), {
        ownerId: taskOwner(res),
        billingScope: scope ?? null,
        recoveryEnabled: true,
        nextPollAt: 0,
        taskId: fullTaskId,
        modelId: ntModel.id,
        modelLabel,
        mode,
        prompt,
        status: 'queued',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        projectId: body.projectId,
        projectName: body.projectName,
        nodeId: body.nodeId,
        ratio,
        resolution,
        durationSeconds: duration,
        estimatedPoints: billingTransaction?.amount ?? estimatedPoints,
      });
      return res.json({
        taskId: fullTaskId,
        status: task.status || 'queued',
        provider: 'newtoken',
        chargedPoints: billingTransaction?.amount ?? null,
      });
    }

    // ---- 火山方舟：原有逻辑 ----
    const cfg = findModel(body.model || '');
    if (!cfg) return fail(res, 400, `未知模型：${body.model}`);

    const prompt = (body.prompt || '').trim();
    if (!prompt) return fail(res, 400, '提示词不能为空');
    // 注：火山方舟官方文档未规定 content.text 字符上限，故不做人为长度限制；
    // 若官方后续明确上限，再按官方值校验。

    const mode: 'text2video' | 'image2video' | 'full-reference' =
      body.mode === 'image2video' || body.mode === 'full-reference' ? body.mode : 'text2video';

    // ---- 参考图片校验 ----
    const rawImages = Array.isArray(body.images) ? body.images : [];
    const rawVideos = Array.isArray(body.videos) ? body.videos : [];
    const images: string[] = [];
    for (const raw of rawImages) {
      if (typeof raw !== 'string') return fail(res, 400, '参考图片数据格式不正确');
      const v = validateImageDataUrl(raw);
      if (!v.ok) return fail(res, 400, v.error);
      images.push(v.dataUrl);
    }
    if (images.length > cfg.capabilities.maxReferenceImages) {
      return fail(res, 400, `${cfg.label} 最多支持 ${cfg.capabilities.maxReferenceImages} 张参考图片（当前 ${images.length} 张）`);
    }
    const videos: string[] = [];
    for (const raw of rawVideos) {
      if (typeof raw !== 'string') return fail(res, 400, '参考视频数据格式不正确');
      const v = validateVideoDataUrl(raw);
      if (!v.ok) return fail(res, 400, v.error);
      videos.push(v.dataUrl);
    }
    if (videos.length > (cfg.capabilities.maxReferenceVideos ?? 0)) {
      return fail(res, 400, `${cfg.label} 最多支持 ${cfg.capabilities.maxReferenceVideos ?? 0} 个参考视频（当前 ${videos.length} 个）`);
    }

    // ---- 参考音频校验 ----
    const rawAudios = Array.isArray(body.audios) ? body.audios : [];
    const audios: Array<{ dataUrl: string; duration?: number }> = [];
    let totalAudioDuration = 0;
    for (const raw of rawAudios) {
      if (!raw || typeof raw.dataUrl !== 'string') return fail(res, 400, '参考音频数据格式不正确');
      const v = validateAudioDataUrl(raw.dataUrl);
      if (!v.ok) return fail(res, 400, v.error);
      const duration = Number(raw.duration);
      const dur = Number.isFinite(duration) && duration > 0 ? duration : undefined;
      if (dur !== undefined && dur < cfg.capabilities.minReferenceAudioDuration) {
        return fail(
          res,
          400,
          `${cfg.label} 单段参考音频最短 ${cfg.capabilities.minReferenceAudioDuration} 秒（当前 ${dur.toFixed(1)} 秒）`,
        );
      }
      if (dur !== undefined && dur > cfg.capabilities.maxReferenceAudioDuration) {
        return fail(
          res,
          400,
          `${cfg.label} 单段参考音频最长 ${cfg.capabilities.maxReferenceAudioDuration} 秒（当前 ${dur.toFixed(1)} 秒）`,
        );
      }
      if (dur !== undefined) totalAudioDuration += dur;
      audios.push({ dataUrl: v.dataUrl, duration: dur });
    }
    if (audios.length > cfg.capabilities.maxReferenceAudios) {
      return fail(res, 400, `${cfg.label} 最多支持 ${cfg.capabilities.maxReferenceAudios} 段参考音频（当前 ${audios.length} 段）`);
    }
    if (totalAudioDuration > cfg.capabilities.maxTotalReferenceAudioDuration) {
      return fail(
        res,
        400,
        `参考音频总时长已超过模型限制（${totalAudioDuration.toFixed(1)}s > ${cfg.capabilities.maxTotalReferenceAudioDuration}s）`,
      );
    }

    // ---- AI 虚拟人物资产校验 ----
    const rawPersons = Array.isArray(body.persons) ? body.persons : [];
    const persons: Array<{ displayName: string; assetId: string }> = [];
    for (const p of rawPersons) {
      if (!p || typeof p.assetId !== 'string' || !p.assetId.trim()) {
        return fail(res, 400, '人物资产数据不正确（缺少 Asset ID）');
      }
      persons.push({ displayName: (p.displayName || '').trim(), assetId: p.assetId.trim() });
    }
    if (persons.length > cfg.capabilities.maxReferenceImages) {
      return fail(res, 400, `人物资产数量超出限制（最多 ${cfg.capabilities.maxReferenceImages} 个）`);
    }
    // Prompt 引用的「人物N」必须存在于本次请求携带的 Active 人物资产中
    for (const n of extractPersonRefs(prompt, persons.length)) {
      if (!persons[n - 1]?.assetId) {
        return fail(
          res,
          400,
          `提示词引用了未认证或不可用的人物「人物${n}」，请先在 AI 人物库确认该人物已认证（Active）`,
        );
      }
    }

    // ---- 模式约束 ----
    if (mode === 'text2video' && (images.length > 0 || audios.length > 0 || videos.length > 0 || persons.length > 0)) {
      return fail(res, 400, '文生视频模式不能携带参考图片、音频、视频或人物资产，请切换到图生视频或全能参考');
    }
    if (mode === 'image2video') {
      if (audios.length > 0 || videos.length > 0) return fail(res, 400, '图生视频模式不支持参考音频或视频，请切换到全能参考');
      if (images.length === 0) return fail(res, 400, '图生视频模式至少需要一张参考图片');
    }
    if (mode === 'full-reference' && images.length === 0 && videos.length === 0) {
      // 官方限制：不支持「纯文本+音频」「纯音频」输入
      return fail(res, 400, '官方不支持纯文本+音频输入，全能参考模式请至少添加一张参考图片或一个参考视频');
    }

    // ---- 生成参数 ----
    const params = body.parameters || {};
    const caps = cfg.capabilities;
    const ratio = params.ratio || caps.ratios[0];
    const resolution = params.resolution || caps.resolutions[0];
    // 视频时长：缺省取模型允许的最短时长；否则必须为 min~max 之间的整数
    const rawDuration = params.duration;
    const duration =
      rawDuration === undefined || rawDuration === null ? caps.duration.min : Number(rawDuration);
    const durationErr = validateDuration(caps, duration);
    if (durationErr) {
      return fail(res, 400, `${cfg.label} ${durationErr}`);
    }

    if (!caps.ratios.includes(ratio)) {
      return fail(res, 400, `模型 ${cfg.label} 不支持比例 ${ratio}，可用：${caps.ratios.join(' / ')}`);
    }
    if (!caps.resolutions.includes(resolution)) {
      return fail(res, 400, `模型 ${cfg.label} 不支持分辨率 ${resolution}，可用：${caps.resolutions.join(' / ')}`);
    }

    const modelString = resolveModelString(cfg);
    if (!modelString) {
      return fail(
        res,
        400,
        `模型「${cfg.label}」尚未配置：请先在 server/config/video-models.ts 中填入 Model ID 或接入点 ID`,
      );
    }

    // UI 中使用 @人物N / @图片N / @音频N 便于编辑；发给火山方舟前统一规范化：
    // 人物按官方 asset_id 引用加入 content（并占用图片序号位），其余引用相应平移
    const personRefs = extractPersonRefs(prompt, persons.length);
    const contentPersons = personRefs.map((n) => ({ assetId: persons[n - 1].assetId }));
    const finalPrompt = normalizePromptRefs(prompt, images.length, audios.length, persons);

    const estimatedPoints = estimateArkPoints(cfg.id, resolution, duration, cfg.priceCnyPerSecond);
    const billingGuard = checkGenerationBillingGuard({
      isAdmin: !!res.locals.user?.isAdmin,
      scope,
      estimatedCost: estimatedPoints,
      balance: scope ? getBalance(scope) : undefined,
      itemLabel: '该视频模型',
    });
    if (!billingGuard.allowed) return fail(res, billingGuard.status, billingGuard.message);
    if (!await persistGenerationReferences(req, res)) return;
    // Snapshot IO yields; recheck immediately before synchronous precharge.
    const afterSnapshot = checkGenerationBillingGuard({ isAdmin: !!res.locals.user?.isAdmin, scope, estimatedCost: estimatedPoints, balance: scope ? getBalance(scope) : undefined, itemLabel: '该视频模型' });
    if (!afterSnapshot.allowed) return fail(res, afterSnapshot.status, afterSnapshot.message);
    let billingTransaction: BillingTransaction | undefined;
    if (estimatedPoints !== undefined && estimatedPoints > 0) {
      billingTransaction = recordExpense(estimatedPoints, {
        note: `视频生成预扣：${cfg.label} · ${duration}秒 · ${resolution}`,
        taskId: submissionBillingId,
        modelId: cfg.id,
        modelLabel: cfg.label,
        estimatedAmount: estimatedPoints,
        durationSeconds: duration,
        billingSource: 'local-estimate',
      }, scope);
    }

    let task;
    try {
      task = await createGenerationTask(cfg, {
        prompt: finalPrompt,
        images,
        videos,
        audios,
        persons: contentPersons,
        parameters: {
          ratio,
          resolution,
          duration,
          // 官方字段 generate_audio（输出视频是否带声音）；与参考音频（输入素材）相互独立
          generateAudio: caps.audio ? params.generateAudio !== false : undefined,
          // 不传时也默认关闭，避免旧前端或外部调用意外保留水印。
          watermark: params.watermark === true,
        },
      });
      res.locals.providerSubmissionAccepted = true;
    } catch (error) {
      if (ambiguousProviderResult(error)) {
        if (!billingTransaction) recordUnpricedTask({
          note: `视频提交结果待核实，价格未知：${cfg.label}`,
          taskId: submissionBillingId,
          modelId: cfg.id,
          modelLabel: cfg.label,
        }, scope);
        const message = '方舟创建请求已发出但未收到可确认结果。预扣暂不退回，工作台不会自动重发；请先核对方舟任务记录。';
        markGenerationSubmissionUncertain(res, message);
        return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
      }
      refundReservation(billingTransaction, cfg.id, cfg.label, scope);
      throw error;
    }

    if (!task?.id) {
      if (!billingTransaction) recordUnpricedTask({
        note: `视频提交结果待核实，价格未知：${cfg.label}`,
        taskId: submissionBillingId,
        modelId: cfg.id,
        modelLabel: cfg.label,
      }, scope);
      const message = '方舟已响应但未返回任务 ID，无法判断是否已创建。预扣暂不退回，也不会自动重发；请先核对方舟任务记录。';
      markGenerationSubmissionUncertain(res, message);
      return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
    }

    linkGenerationSubmissionTask(res, task.id);
    if (billingTransaction) attachTaskId(billingTransaction.id, task.id, scope);
    else recordUnpricedTask({
      note: `视频任务已提交；该模型价格未知，未自动扣费：${cfg.label}`,
      taskId: task.id,
      modelId: cfg.id,
      modelLabel: cfg.label,
    }, scope);
    upsertTaskHistory(taskOwner(res), {
      ownerId: taskOwner(res),
      billingScope: scope ?? null,
      recoveryEnabled: true,
      nextPollAt: 0,
      taskId: task.id,
      modelId: cfg.id,
      modelLabel: cfg.label,
      mode,
      prompt,
      status: 'queued',
      requestId: task.requestId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      projectId: body.projectId,
      projectName: body.projectName,
      nodeId: body.nodeId,
      ratio,
      resolution,
      durationSeconds: duration,
      estimatedPoints: billingTransaction?.amount ?? estimatedPoints,
    });
    res.json({
      taskId: task.id,
      status: 'queued',
      requestId: task.requestId,
      chargedPoints: billingTransaction?.amount ?? null,
    });
  } catch (err) {
    if (err instanceof WalletError) return fail(res, err.status, err.message);
    if (err instanceof ArkError) {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 400;
      return fail(res, status, err.message);
    }
    if (err instanceof NewTokenError) {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 502;
      return fail(res, status, err.message);
    }
    console.error('[video] create task failed:', err);
    fail(res, 500, '服务器内部错误，请查看控制台日志');
  }
});

/** GET /api/video/tasks/:id —— 查询任务状态（火山方舟 / NewToken 共用） */
videoRouter.get('/tasks/:id', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const scope = res.locals.scope as string | undefined;
    if (rawId.startsWith('nto:')) {
      const { accountId, upstreamId } = parseScopedNewTokenTaskId(rawId, 'nto:');
      const raw = await getNewTokenOfficialTask(upstreamId, accountId);
      const statusMap: Record<string, string> = {
        queued: 'queued',
        processing: 'running',
        in_progress: 'running',
        succeeded: 'succeeded',
        completed: 'succeeded',
        complete: 'succeeded',
        failed: 'failed',
        cancelled: 'cancelled',
      };
      const videoUrl = raw.content?.video_url || undefined;
      const normalizedStatus = statusMap[raw.status] || raw.status || 'unknown';
      if (normalizedStatus === 'failed' || normalizedStatus === 'cancelled') refundFailedTask(rawId, scope);
      if (normalizedStatus === 'succeeded' && raw.usage?.total_tokens) settleNewTokenTaskUsage(rawId, raw.usage.total_tokens, scope);
      const archiveOwner = String(res.locals.user?.id || 'owner');
      const billing = getExpenseByTaskId(rawId, scope);
      const stored = recordTaskProgress(res, rawId, normalizedStatus as StoredTaskStatus, {
        videoUrl,
        error: raw.error?.message,
        actualPoints: billing?.actualAmount,
      });
      if (normalizedStatus === 'succeeded' && videoUrl) queueVideoArchive(archiveOwner, rawId, videoUrl, archiveMetadata(stored, billing));
      const archived = getReadyArchiveByTask(archiveOwner, rawId);
      res.json({
        id: rawId,
        status: normalizedStatus,
        provider: 'newtoken',
        content: videoUrl ? { videoUrl, localVideoUrl: archived ? `/api/media/archive/${archived.id}/file` : undefined } : undefined,
        error: raw.error ? { code: raw.error.code, message: raw.error.message || '任务失败，请重试' } : undefined,
        createdAt: raw.created_at,
        updatedAt: raw.updated_at,
        usage: raw.usage,
        billing: billing ? {
          estimatedPoints: billing.estimatedAmount ?? billing.amount,
          actualPoints: billing.actualAmount,
          settledAt: billing.settledAt,
        } : undefined,
      });
      return;
    }
    // 本地统一给 NewToken 任务加 nt: 前缀；兼容此前 task_ 开头的历史任务。
    if (rawId.startsWith('nt:') || rawId.startsWith('task_')) {
      const { accountId, upstreamId } = rawId.startsWith('nt:')
        ? parseScopedNewTokenTaskId(rawId, 'nt:')
        : { accountId: 'primary', upstreamId: rawId };
      const raw = await getNewTokenTask(upstreamId, accountId);
      const statusMap: Record<string, string> = {
        queued: 'queued',
        in_progress: 'running',
        processing: 'running',
        succeeded: 'succeeded',
        completed: 'succeeded',
        failed: 'failed',
        cancelled: 'cancelled',
        expired: 'failed',
      };
      const videoUrl =
        raw.video_url ||
        raw.url ||
        raw.output?.find((item) => item?.type === 'video' && item.url)?.url ||
        raw.result?.video_url ||
        raw.result?.url ||
        raw.metadata?.result_urls?.[0] ||
        undefined;
      const normalizedStatus = statusMap[raw.status] || raw.status || 'unknown';
      if (normalizedStatus === 'failed' || normalizedStatus === 'cancelled') refundFailedTask(rawId, scope);
      const archiveOwner = String(res.locals.user?.id || 'owner');
      const billing = getExpenseByTaskId(rawId, scope);
      const stored = recordTaskProgress(res, rawId, normalizedStatus as StoredTaskStatus, {
        videoUrl,
        error: raw.error?.message,
        actualPoints: billing?.actualAmount,
      });
      if (normalizedStatus === 'succeeded' && videoUrl) queueVideoArchive(archiveOwner, rawId, videoUrl, archiveMetadata(stored, billing));
      const archived = getReadyArchiveByTask(archiveOwner, rawId);
      res.json({
        id: rawId,
        status: normalizedStatus,
        provider: 'newtoken',
        content: videoUrl ? { videoUrl, localVideoUrl: archived ? `/api/media/archive/${archived.id}/file` : undefined } : undefined,
        error: raw.error ? { message: raw.error.message || '任务失败，请重试' } : undefined,
        createdAt: raw.created_at,
        usage: raw.usage,
      });
      return;
    }

    const raw = await getGenerationTask(rawId);
    if (raw.status === 'failed' || raw.status === 'cancelled') refundFailedTask(rawId, scope);
    const remoteVideoUrl = raw.content?.video_url_hd || raw.content?.video_url;
    const archiveOwner = String(res.locals.user?.id || 'owner');
    const billing = getExpenseByTaskId(rawId, scope);
    const stored = recordTaskProgress(res, rawId, (raw.status || 'unknown') as StoredTaskStatus, {
      requestId: raw.requestId,
      videoUrl: remoteVideoUrl,
      coverUrl: raw.content?.cover_url,
      error: raw.error?.message,
      actualPoints: billing?.actualAmount,
    });
    if (raw.status === 'succeeded' && remoteVideoUrl) queueVideoArchive(archiveOwner, rawId, remoteVideoUrl, archiveMetadata(stored, billing));
    const archived = getReadyArchiveByTask(archiveOwner, rawId);
    res.json({
      id: raw.id,
      status: raw.status || 'unknown',
      requestId: raw.requestId,
      provider: 'ark',
      content: raw.content
        ? {
            videoUrl: raw.content.video_url,
            videoUrlHd: raw.content.video_url_hd,
            localVideoUrl: archived ? `/api/media/archive/${archived.id}/file` : undefined,
            coverUrl: raw.content.cover_url,
          }
        : undefined,
      error: raw.error || undefined,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
    });
  } catch (err) {
    if (err instanceof ArkError || err instanceof NewTokenError) {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 502;
      return fail(res, status, err.message);
    }
    console.error('[video] get task failed:', err);
    fail(res, 500, '服务器内部错误，请查看控制台日志');
  }
});
