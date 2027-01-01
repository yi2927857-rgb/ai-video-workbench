import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { NEWTOKEN_IMAGE_MODELS, findNewTokenImageModel, imageReferenceLimit } from '../config/newtoken-image-models.ts';
import {
  NewTokenError,
  createNewTokenImageAsync,
  createNewTokenImageSync,
  getNewTokenImageTask,
  getNewTokenAccount,
  listNewTokenAccounts,
  listNewTokenModelIds,
} from '../services/newtoken-client.ts';
import { attachTaskId, getBalance, recordExpense, recordUnpricedTask, refundFailedTask, WalletError } from '../services/billing-store.ts';
import { validateImageDataUrl } from '../services/image-upload.ts';
import { isTosConfigured, uploadToTos } from '../services/tos-upload.ts';
import { queueImageArchive } from '../services/image-archive.ts';
import { getImageTask, listImageTasks, upsertImageTask } from '../services/image-task-store.ts';
import { imageTaskResponse } from '../services/image-task-recovery.ts';
import { generationSubmissionStatus, linkGenerationSubmissionTask, markGenerationSubmissionUncertain, persistGenerationReferences } from '../middleware/generation-submission.ts';
import { checkGenerationBillingGuard } from '../services/generation-billing-guard.ts';

export const imageRouter = Router();

const IMAGE_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4'] as const;
const IMAGE_RESOLUTIONS = ['1k', '2k', '4k'] as const;
const CHANNEL_COOLDOWN_MS = 10 * 60_000;
const imageChannelCooldowns = new Map<string, number>();

function channelCooldownKey(accountId: string, modelId: string): string {
  return `${accountId}:${modelId}`;
}

function isChannelCooling(accountId: string, modelId: string): boolean {
  const until = imageChannelCooldowns.get(channelCooldownKey(accountId, modelId)) || 0;
  if (until > Date.now()) return true;
  imageChannelCooldowns.delete(channelCooldownKey(accountId, modelId));
  return false;
}

function markChannelCooling(accountId: string, modelId: string): void {
  imageChannelCooldowns.set(channelCooldownKey(accountId, modelId), Date.now() + CHANNEL_COOLDOWN_MS);
}

function modelCapabilities(model: (typeof NEWTOKEN_IMAGE_MODELS)[number]) {
  const isSeedream = model.familyId === 'seedream-5-pro';
  const isFixed4k = model.platformModel.includes('-4k') || model.size === '4k';
  const isFixedGptAsync = model.protocol === 'async' && model.familyId === 'gpt-image-2' && !!model.size;
  const resolutions = isSeedream
    ? [model.size as string]
    : isFixed4k
    ? ['4k']
    : isFixedGptAsync
      ? [model.size as string]
      : model.protocol === 'async' && model.familyId.startsWith('nana-banana')
        ? ['1k', '2k']
        : [...IMAGE_RESOLUTIONS];
  return {
    maxReferenceImages: imageReferenceLimit(model),
    ratios: isSeedream ? ['auto'] : [...IMAGE_RATIOS],
    resolutions,
    qualityOptions: model.protocol === 'sync' && model.familyId.startsWith('gpt-image')
      ? ['auto', 'low', 'medium', 'high']
      : ['auto'],
  };
}

function gptSyncSize(ratio: string, resolution: string): string {
  const sizes: Record<string, Record<string, string>> = {
    '1:1': { '1k': '1024x1024', '2k': '2048x2048', '4k': '3072x3072' },
    '16:9': { '1k': '1536x864', '2k': '2560x1440', '4k': '3840x2160' },
    '9:16': { '1k': '864x1536', '2k': '1440x2560', '4k': '2160x3840' },
    '4:3': { '1k': '1280x960', '2k': '1600x1200', '4k': '2560x1920' },
    '3:4': { '1k': '960x1280', '2k': '1200x1600', '4k': '1920x2560' },
  };
  return sizes[ratio]?.[resolution] || '1024x1024';
}

function fail(res: Response, status: number, message: string, extra?: Record<string, unknown>) {
  res.status(status).json({ error: message, ...extra });
}

function ambiguousProviderResult(error: unknown): boolean {
  if (error instanceof NewTokenError) return error.code === 'NETWORK_ERROR' || !error.status || error.status >= 500;
  return true;
}

function fallbackModelId(model: (typeof NEWTOKEN_IMAGE_MODELS)[number], accountId: string): string | undefined {
  const sibling = NEWTOKEN_IMAGE_MODELS.find((candidate) => {
    if (candidate.familyId !== model.familyId || candidate.protocol === model.protocol) return false;
    if (model.protocol === 'async') {
      if (model.familyId === 'gpt-image-2') return candidate.platformModel === 'gpt-image-2';
      return candidate.platformModel === `${model.platformModel}_sync`;
    }
    if (model.platformModel.endsWith('_sync')) {
      return candidate.platformModel === model.platformModel.slice(0, -'_sync'.length);
    }
    return false;
  });
  if (!sibling || isChannelCooling(accountId, sibling.id)) return undefined;
  return accountId === 'primary' ? sibling.id : `${sibling.id}@${accountId}`;
}

/** 前端选中 ID 形如 "baseId" 或 "baseId@api7"，后者绑定具体账号分组。 */
function parseModelSelection(id: string): { baseId: string; accountId: string } {
  const separator = id.lastIndexOf('@');
  if (separator <= 0) return { baseId: id, accountId: 'primary' };
  return { baseId: id.slice(0, separator), accountId: id.slice(separator + 1) || 'primary' };
}

// 2026-11-11: all four API 7 sync Nano Banana variants returned 503 in live tests.
// Keep the configuration for later recovery; never apply this to other accounts.
function temporarilyUnavailable(accountId: string, model: (typeof NEWTOKEN_IMAGE_MODELS)[number]): boolean {
  return accountId === 'api7' && model.protocol === 'sync' && ['nana-banana-2', 'nana-banana-pro'].includes(model.familyId);
}

function scopedTaskId(accountId: string, upstreamId: string): string {
  return accountId === 'primary' ? `img:${upstreamId}` : `img:${accountId}:${upstreamId}`;
}

function parseScopedTaskId(rawId: string): { accountId: string; upstreamId: string } {
  const rest = rawId.startsWith('img:') ? rawId.slice(4) : rawId;
  const separator = rest.indexOf(':');
  if (separator < 0) return { accountId: 'primary', upstreamId: rest };
  return { accountId: rest.slice(0, separator) || 'primary', upstreamId: rest.slice(separator + 1) };
}

/** 从同步生图响应里归一化出图片 URL（支持 data URL / 公网 URL / b64_json）。 */
function extractImageUrl(body: Record<string, unknown>): string | undefined {
  const data = body.data;
  if (Array.isArray(data)) {
    for (const item of data) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const url = o.url ?? o.image_url;
      if (typeof url === 'string' && url) return url;
      const b64 = o.b64_json;
      if (typeof b64 === 'string' && b64) return `data:image/png;base64,${b64}`;
    }
  }
  const direct = body.url ?? body.image_url;
  if (typeof direct === 'string' && direct) return direct;
  const images = body.images;
  if (Array.isArray(images) && typeof images[0] === 'object' && images[0]) {
    const u = (images[0] as Record<string, unknown>).url;
    if (typeof u === 'string' && u) return u;
  }
  return undefined;
}

/** GET /api/image/models —— 生图模型列表（按账号分组目录核对可用性，保持配置的性价比排序） */
imageRouter.get('/models', async (_req: Request, res: Response) => {
  const accounts = listNewTokenAccounts();
  const models: Array<Record<string, unknown>> = [];
  const accountErrors: Array<{ accountId: string; accountLabel: string; error: string }> = [];
  const isAdmin = !!res.locals.user?.isAdmin;
  for (const account of accounts) {
    let ids: Set<string>;
    try {
      ids = new Set(await listNewTokenModelIds(account.id));
    } catch (error) {
      accountErrors.push({
        accountId: account.id,
        accountLabel: account.label,
        error: error instanceof Error ? error.message : '模型目录读取失败',
      });
      continue; // 目录失败不等于模型可用，不能把整组未知配置混入下拉框。
    }
    for (const m of NEWTOKEN_IMAGE_MODELS) {
      if (temporarilyUnavailable(account.id, m)) continue;
      const available = ids.has(m.platformModel) ? 'available' : 'unavailable';
      if (available === 'unavailable') continue; // 该分组不暴露此生图模型，不展示
      const localId = account.id === 'primary' ? m.id : `${m.id}@${account.id}`;
      const billingReady = m.priceCnyPerImage !== undefined && m.priceCnyPerImage > 0;
      const cooling = isChannelCooling(account.id, m.id);
      models.push({
        id: localId,
        label: m.label,
        desc: m.familyId.startsWith('gpt-image') ? m.desc + ' · 工作台最多16张参考图，上游数量限制未公布' : m.desc,
        familyId: m.familyId,
        familyLabel: m.familyLabel,
        channelLabel: m.channelLabel,
        protocol: m.protocol,
        group: m.group,
        groupRatio: m.groupRatio,
        pricePointsPerImage: m.pricePointsPerImage,
        priceCnyPerImage: m.priceCnyPerImage,
        priceCnyPerExtraReference: m.priceCnyPerExtraReference,
        size: m.size,
        priceNote: m.priceNote,
        ...modelCapabilities(m),
        accountId: account.id,
        accountLabel: account.label,
        accountAvailability: available,
        billingReady,
        configured: available === 'available' && !cooling && (isAdmin || billingReady),
        disabledReason: cooling
          ? '该通道刚刚返回 503，已暂停 10 分钟以防重复扣费'
          : (!billingReady && !isAdmin ? '平台价格尚未确认，普通用户暂不可用' : undefined),
      });
    }
  }
  res.json({ models, accountErrors });
});

/** POST /api/image/generate —— 生成一张图（同步直接返回；异步返回任务 ID 由前端轮询） */
imageRouter.post('/generate', async (req: Request, res: Response) => {
  let selectedModel: (typeof NEWTOKEN_IMAGE_MODELS)[number] | undefined;
  let selectedAccountId = 'primary';
  try {
    const body = (req.body || {}) as {
      submissionId?: string;
      model?: string;
      prompt?: string;
      images?: unknown[];
      ratio?: string;
      resolution?: string;
      quality?: 'auto' | 'low' | 'medium' | 'high';
      projectId?: string;
      projectName?: string;
      nodeId?: string;
    };
    const prompt = (body.prompt || '').trim();
    const submissionBillingId = `submission:image:${body.submissionId || 'legacy'}`;
    if (!prompt) return fail(res, 400, '提示词不能为空');
    if (!body.model) return fail(res, 400, '缺少生图模型');

    const selection = parseModelSelection(body.model);
    const model = findNewTokenImageModel(selection.baseId);
    if (!model) return fail(res, 400, `未知生图模型：${body.model}`);
    if (temporarilyUnavailable(selection.accountId, model)) return fail(res, 503, '该 Nano Banana 通道实测返回平台 503，已暂时下架；请等待平台恢复。不会提交生成任务。');
    selectedModel = model;
    selectedAccountId = selection.accountId;
    const account = getNewTokenAccount(selection.accountId);
    if (!account) return fail(res, 400, `NewToken API 分组不存在：${selection.accountId}`);

    if (isChannelCooling(selection.accountId, model.id)) {
      const suggestedModelId = fallbackModelId(model, selection.accountId);
      return fail(
        res,
        503,
        suggestedModelId
          ? '当前通道刚刚返回 503，仍在 10 分钟保护期；工作台已切换备用通道，请再次点击生成。'
          : '该模型的同步与异步通道当前都处于 NewToken 维护保护期，请等待平台恢复后再试。工作台不会继续提交，以免重复扣费。',
        { code: 'IMAGE_CHANNEL_COOLDOWN', ...(suggestedModelId ? { fallbackModelId: suggestedModelId } : {}) },
      );
    }

    const scope = res.locals.scope as string | undefined;
    const isAdmin = !!res.locals.user?.isAdmin;
    if (scope && !isAdmin && (model.priceCnyPerImage === undefined || model.priceCnyPerImage <= 0)) {
      return fail(res, 409, '该生图渠道尚未确认单张价格，普通用户暂不可用；请由管理员核价后再开放');
    }

    // 提交前复核该分组的模型目录，避免误扣费
    const accountModelIds = await listNewTokenModelIds(selection.accountId, { requireFresh: true });
    if (!accountModelIds.includes(model.platformModel)) {
      return fail(res, 400, `当前 NewToken「${account.label}」未开放生图模型 ${model.platformModel}，已阻止提交以避免失败或误扣费`);
    }

    const capabilities = modelCapabilities(model);
    const ratio = body.ratio || capabilities.ratios[0] || '1:1';
    const resolution = String(body.resolution || capabilities.resolutions[0] || '1k').trim().toLowerCase();
    const quality = body.quality || 'auto';
    if (!capabilities.ratios.includes(ratio as (typeof IMAGE_RATIOS)[number])) {
      return fail(res, 400, `该生图模型不支持比例 ${ratio}，可用：${capabilities.ratios.join(' / ')}`);
    }
    if (!capabilities.resolutions.includes(resolution)) {
      return fail(res, 400, `该生图模型不支持清晰度 ${resolution}，可用：${capabilities.resolutions.join(' / ')}`);
    }
    if (!capabilities.qualityOptions.includes(quality)) {
      return fail(res, 400, `该生图模型不支持质量档 ${quality}`);
    }

    const rawImages = Array.isArray(body.images) ? body.images : [];
    if (rawImages.length > capabilities.maxReferenceImages) {
      return fail(res, 400, `参考图片最多 ${capabilities.maxReferenceImages} 张`);
    }
    const estimatedPrice = model.priceCnyPerImage === undefined
      ? undefined
      : model.priceCnyPerImage + Math.max(0, rawImages.length - 1) * (model.priceCnyPerExtraReference || 0);
    const beforeUpload = checkGenerationBillingGuard({ isAdmin, scope, estimatedCost: estimatedPrice, balance: scope ? getBalance(scope) : undefined, itemLabel: '该生图模型' });
    if (!beforeUpload.allowed) return fail(res, beforeUpload.status, beforeUpload.message);
    if (!await persistGenerationReferences(req, res)) return;
    const imageUrls: string[] = [];
    if (rawImages.length > 0) {
      if (!isTosConfigured()) {
        return fail(res, 400, '参考图需要先上传到 TOS，请在 .env 配置 TOS 后再使用图生图/高清重绘');
      }
      for (let index = 0; index < rawImages.length; index += 1) {
        if (typeof rawImages[index] !== 'string') return fail(res, 400, `参考图片${index + 1}数据格式不正确`);
        const validated = validateImageDataUrl(rawImages[index] as string);
        if (!validated.ok) return fail(res, 400, `参考图片${index + 1}：${validated.error}`);
        const mime = /^data:(image\/[a-z0-9.+-]+);/i.exec(validated.dataUrl)?.[1] || 'image/png';
        const extension = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
        const buffer = Buffer.from(validated.dataUrl.split(',')[1] || '', 'base64');
        const upload = await uploadToTos(buffer, mime, `image-reference-${index + 1}.${extension}`, 'image-refs');
        if (!upload.ok) return fail(res, 400, upload.error);
        imageUrls.push(upload.url);
      }
    }

    const modelLabel = `${model.label} · ${model.channelLabel}`;
    // Recheck after potentially slow reference uploads; keep this check directly
    // adjacent to the synchronous precharge so concurrent requests cannot both
    // pass using the same old balance.
    const billingGuard = checkGenerationBillingGuard({
      isAdmin,
      scope,
      estimatedCost: estimatedPrice,
      balance: scope ? getBalance(scope) : undefined,
      itemLabel: '该生图模型',
    });
    if (!billingGuard.allowed) return fail(res, billingGuard.status, billingGuard.message);
    const note = `生图 · ${modelLabel} · 1 张${rawImages.length ? ` · ${rawImages.length} 张参考图` : ''}`;
    const billingTransaction = estimatedPrice !== undefined && estimatedPrice > 0
      ? recordExpense(estimatedPrice, {
        note: `${note}（提交预扣）`,
        taskId: submissionBillingId,
        modelId: model.id,
        modelLabel,
        estimatedAmount: estimatedPrice,
        billingSource: 'local-estimate',
      }, scope)
      : undefined;
    if (model.protocol === 'sync') {
      const size = model.familyId.startsWith('gpt-image')
        ? gptSyncSize(ratio, resolution)
        : resolution;
      let raw: Record<string, unknown>;
      try {
        raw = await createNewTokenImageSync({
          model: model.platformModel,
          prompt,
          n: 1,
          size,
          quality: model.familyId.startsWith('gpt-image') ? quality : undefined,
          imageUrls,
        }, selection.accountId);
        res.locals.providerSubmissionAccepted = true;
      } catch (error) {
        if (ambiguousProviderResult(error)) {
          const reason = error instanceof NewTokenError && error.status === 503 && error.code !== 'NETWORK_ERROR'
            ? 'NewToken 同步生图通道返回 503，平台提示维护或扩容；没有收到图片或可查询的任务编号。'
            : error instanceof NewTokenError && error.code === 'NETWORK_ERROR'
              ? '连接中断或超时，没有收到图片或可查询的任务编号。'
              : '上游返回异常，没有收到图片或可查询的任务编号。';
          const message = `${reason}是否计费尚未确认，请核对平台消费记录；不会自动重发。`;
          if (!billingTransaction) recordUnpricedTask({ note: `${note}（提交结果待核实）`, taskId: submissionBillingId, modelId: model.id, modelLabel }, scope);
          markGenerationSubmissionUncertain(res, message);
          return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
        }
        refundFailedTask(submissionBillingId, scope);
        throw error;
      }
      const imageUrl = extractImageUrl(raw);
      if (!imageUrl) {
        // A success-shaped response without an image is not proof that no charge occurred.
        if (!billingTransaction) recordUnpricedTask({ note: `${note}（响应未含图片，提交结果待核实）`, taskId: submissionBillingId, modelId: model.id, modelLabel }, scope);
        const message = 'NewToken 已响应但未返回图片，无法判断是否已生成或计费。请先核对平台任务记录，不要再次提交。';
        markGenerationSubmissionUncertain(res, message);
        return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
      }
      const taskId = `img:sync:${randomUUID()}`;
      linkGenerationSubmissionTask(res, taskId);
      if (billingTransaction) attachTaskId(billingTransaction.id, taskId, scope);
      else recordUnpricedTask({ note: `${note}（价格未知）`, taskId, modelId: model.id, modelLabel }, scope);
      const ownerId = String(res.locals.user?.id || 'owner');
      const archive = queueImageArchive(ownerId, taskId, imageUrl, {
        modelId: model.id,
        modelLabel,
        prompt,
        projectId: body.projectId,
        projectName: body.projectName,
        nodeId: body.nodeId,
        ratio,
        resolution,
        estimatedPoints: estimatedPrice,
      });
      const now = new Date().toISOString();
      const stored = upsertImageTask(ownerId, {
        taskId,
        ownerId,
        status: 'succeeded',
        billingScope: scope,
        modelId: model.id,
        modelLabel,
        accountId: selection.accountId,
        prompt,
        ratio,
        resolution,
        quality,
        referenceCount: rawImages.length,
        projectId: body.projectId,
        projectName: body.projectName,
        nodeId: body.nodeId,
        createdAt: now,
        updatedAt: now,
        // 同步通道可能直接返回 data URL。图片字节只放入图库文件，避免把 base64
        // 再复制进任务 JSON；首屏响应仍返回该 URL 供即时预览。
        remoteUrl: imageUrl.startsWith('data:') ? undefined : imageUrl,
        localUrl: `/api/media/image-archive/${archive.id}/file`,
        archiveId: archive.id,
        estimatedPoints: estimatedPrice,
      });
      const response = imageTaskResponse(stored);
      return res.json({ ...response, imageUrl: imageUrl.startsWith('data:') ? imageUrl : response.imageUrl });
    }

    // async：POST /v1/videos 任务
    let task: Awaited<ReturnType<typeof createNewTokenImageAsync>>;
    try {
      task = await createNewTokenImageAsync({
        model: model.platformModel,
        prompt,
        imageUrls,
        aspectRatio: ratio,
        resolution,
      }, selection.accountId);
      res.locals.providerSubmissionAccepted = true;
    } catch (error) {
      if (ambiguousProviderResult(error)) {
        const message = 'NewToken 生图任务请求已发出但未收到可确认结果，不会自动重发。请先核对平台任务与消费记录。';
        if (!billingTransaction) recordUnpricedTask({ note: `${note}（提交结果待核实）`, taskId: submissionBillingId, modelId: model.id, modelLabel }, scope);
        markGenerationSubmissionUncertain(res, message);
        return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
      }
      refundFailedTask(submissionBillingId, scope);
      throw error;
    }
    const upstreamId = task.taskId || task.task_id || task.id;
    if (!upstreamId) {
      const message = 'NewToken 已响应但未返回生图任务 ID，无法判断是否已创建或计费。请先核对平台任务记录，不要再次提交。';
      if (!billingTransaction) recordUnpricedTask({ note: `${note}（未返回任务 ID，待核实）`, taskId: submissionBillingId, modelId: model.id, modelLabel }, scope);
      markGenerationSubmissionUncertain(res, message);
      return res.status(202).json({ submissionPending: true, status: 'uncertain', message });
    }
    const fullTaskId = scopedTaskId(selection.accountId, upstreamId);
    linkGenerationSubmissionTask(res, fullTaskId);
    if (billingTransaction) attachTaskId(billingTransaction.id, fullTaskId, scope);
    else recordUnpricedTask({ note: `${note}（价格未知）`, taskId: fullTaskId, modelId: model.id, modelLabel }, scope);
    const now = new Date().toISOString();
    upsertImageTask(String(res.locals.user?.id || 'owner'), {
      taskId: fullTaskId,
      ownerId: String(res.locals.user?.id || 'owner'),
      status: 'queued',
      billingScope: scope,
      modelId: model.id,
      modelLabel,
      accountId: selection.accountId,
      prompt,
      ratio,
      resolution,
      quality,
      referenceCount: rawImages.length,
      projectId: body.projectId,
      projectName: body.projectName,
      nodeId: body.nodeId,
      createdAt: now,
      updatedAt: now,
      nextPollAt: 0,
      estimatedPoints: estimatedPrice,
    });
    return res.json({ taskId: fullTaskId, status: 'queued', model: model.id, modelLabel });
  } catch (err) {
    if (err instanceof WalletError) return fail(res, err.status, err.message);
    if (err instanceof NewTokenError) {
      if (err.status === 503 && selectedModel) {
        markChannelCooling(selectedAccountId, selectedModel.id);
        const suggestedModelId = fallbackModelId(selectedModel, selectedAccountId);
        if (suggestedModelId) {
          return fail(
            res,
            503,
            `NewToken 当前${selectedModel.protocol === 'async' ? '异步' : '同步'}生图通道正在扩容，工作台已切换到同系列${selectedModel.protocol === 'async' ? '同步' : '异步'}备用通道。没有自动重发任务，不会因此重复扣费；请再次点击生成。`,
            { code: 'IMAGE_CHANNEL_DEGRADED', fallbackModelId: suggestedModelId },
          );
        }
        return fail(
          res,
          503,
          '该模型的同步与异步通道当前都返回 NewToken 503。工作台已暂停该模型 10 分钟，不再继续提交，以免重复扣费。',
          { code: 'IMAGE_ALL_CHANNELS_DEGRADED' },
        );
      }
      return fail(res, err.status && err.status >= 400 && err.status < 600 ? err.status : 502, err.message);
    }
    console.error('[image] generate failed:', err);
    return fail(res, 500, '服务器内部错误，请查看控制台日志');
  }
});

/** GET /api/image/submissions/:id —— 查询一个提交编号的持久化结果，不会调用上游。 */
imageRouter.get('/submissions/:id', (req: Request, res: Response) => {
  const ownerId = String(res.locals.user?.id || 'owner');
  const submission = generationSubmissionStatus(ownerId, 'image', req.params.id);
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

/** GET /api/image/history —— 生成任务元数据；仅返回当前账号自己的任务。 */
imageRouter.get('/history', (_req: Request, res: Response) => {
  const ownerId = String(res.locals.user?.id || 'owner');
  const tasks = listImageTasks(ownerId).map((task) => imageTaskResponse(task));
  res.json({ history: tasks });
});

/** GET /api/image/tasks/:id —— 轮询异步生图任务；失败时幂等退回本地预扣积分 */
imageRouter.get('/tasks/:id', async (req: Request, res: Response) => {
  try {
    const ownerId = String(res.locals.user?.id || 'owner');
    const stored = getImageTask(ownerId, req.params.id);
    if (stored) return res.json(imageTaskResponse(stored));
    const scope = res.locals.scope as string | undefined;
    const { accountId, upstreamId } = parseScopedTaskId(req.params.id);
    const raw = await getNewTokenImageTask(upstreamId, accountId);
    const statusMap: Record<string, string> = {
      queued: 'queued',
      in_progress: 'running',
      processing: 'running',
      succeeded: 'succeeded',
      completed: 'succeeded',
      complete: 'succeeded',
      success: 'succeeded',
      failed: 'failed',
      cancelled: 'cancelled',
      canceled: 'cancelled',
      expired: 'failed',
    };
    const status = statusMap[raw.status] || raw.status || 'unknown';
    const imageUrl =
      raw.video_url ||
      raw.url ||
      raw.image_url ||
      raw.output?.find((item) => item?.url)?.url ||
      raw.result?.url ||
      raw.result?.video_url ||
      (Array.isArray(raw.images) && typeof raw.images[0] === 'object' ? (raw.images[0] as { url?: string }).url : undefined) ||
      raw.metadata?.result_urls?.[0] ||
      undefined;

    if (status === 'failed' || status === 'cancelled') {
      try {
        refundFailedTask(req.params.id, scope);
      } catch {
        /* 退款失败不阻断查询结果返回 */
      }
    }
    const account = getNewTokenAccount(accountId);
    const task = upsertImageTask(ownerId, {
      taskId: req.params.id,
      ownerId,
      status: (status === 'completed' || status === 'complete' || status === 'success' ? 'succeeded' : status === 'processing' || status === 'in_progress' ? 'running' : status === 'canceled' ? 'cancelled' : status) as 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown',
      billingScope: scope,
      modelId: 'unknown',
      modelLabel: account?.label || '历史生图任务',
      accountId,
      prompt: '（旧任务，原提示词未保存）',
      ratio: '',
      resolution: '',
      quality: 'auto',
      referenceCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      nextPollAt: 0,
      remoteUrl: imageUrl,
      error: raw.error?.message,
    });
    if (task.status === 'succeeded' && imageUrl) {
      const archive = queueImageArchive(ownerId, req.params.id, imageUrl, { modelId: task.modelId, modelLabel: task.modelLabel, prompt: task.prompt });
      task.archiveId = archive.id;
      task.localUrl = `/api/media/image-archive/${archive.id}/file`;
      upsertImageTask(ownerId, task);
    }
    return res.json(imageTaskResponse(task));
  } catch (err) {
    if (err instanceof NewTokenError) {
      return fail(res, err.status && err.status >= 400 && err.status < 600 ? err.status : 502, err.message);
    }
    console.error('[image] get task failed:', err);
    return fail(res, 500, '服务器内部错误，请查看控制台日志');
  }
});
