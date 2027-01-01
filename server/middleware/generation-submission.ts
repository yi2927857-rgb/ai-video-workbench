import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  getGenerationSubmission,
  hashGenerationRequest,
  reserveGenerationSubmission,
  safeSubmissionResponse,
  updateGenerationSubmission,
  saveGenerationReferenceSnapshots,
  type GenerationKind,
  type GenerationSubmissionSummary,
  type GenerationSubmission,
} from '../services/generation-submission-store.ts';

import { buildReferenceManifest } from '../services/reference-manifest.ts';
import { captureReferenceSnapshots } from '../services/reference-snapshots.ts';
const STALE_PROCESSING_MS = 3 * 60_000;
const IMAGE_STALE_PROCESSING_MS = 15 * 60_000;

function ownerId(res: Response): string {
  return String(res.locals.user?.id || 'owner');
}

function requestSummary(body: Record<string, unknown>): GenerationSubmissionSummary {
  const parameters = body.parameters && typeof body.parameters === 'object' && !Array.isArray(body.parameters)
    ? body.parameters as Record<string, unknown>
    : {};
  const safeParameters = Object.fromEntries(Object.entries(parameters)
    .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
    .map(([key, value]) => [key.slice(0, 80), value as string | number | boolean]));
  const refs = (value: unknown) => Array.isArray(value) ? value.length : 0;
  const summary: GenerationSubmissionSummary = {
    references: buildReferenceManifest(body),
    referenceCounts: {
      images: refs(body.images),
      audios: refs(body.audios),
      videos: refs(body.videos),
    },
  };
  for (const key of ['model', 'mode', 'prompt', 'projectId', 'projectName', 'nodeId', 'ratio', 'resolution', 'quality'] as const) {
    const value = body[key];
    if (typeof value === 'string' && value.trim()) summary[key] = value.slice(0, key === 'prompt' ? 20_000 : 500);
  }
  if (Object.keys(safeParameters).length) summary.parameters = safeParameters;
  return summary;
}

function pending(res: Response, submission: GenerationSubmission, message?: string): void {
  res.status(202).json({
    submissionId: submission.submissionId,
    submissionPending: true,
    status: submission.state,
    taskId: submission.taskId,
    summary: submission.summary,
    message: message || (typeof submission.responseBody?.message === 'string' ? submission.responseBody.message : undefined) || (submission.state === 'uncertain'
      ? '上游已收到提交但结果暂时无法确认。请先查 NewToken/方舟任务记录，不要再次提交。'
      : '同一生成请求正在处理中；工作台正在查询原提交，不会再次调用上游。'),
  });
}

/**
 * Persist a submission before any awaited work. A repeated browser POST with the
 * same ID either replays the known response or waits for the original; it never
 * reaches the paid provider call twice.
 */
export function generationSubmissionGuard(kind: GenerationKind) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'POST' || !['/tasks', '/generate'].includes(req.path)) {
      next();
      return;
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body as Record<string, unknown>
      : {};
    const suppliedId = typeof body.submissionId === 'string' ? body.submissionId : '';
    const submissionId = suppliedId || randomUUID();
    if (!/^[a-zA-Z0-9_-]{8,100}$/.test(submissionId)) {
      res.status(400).json({ error: '生成提交编号格式无效', submissionFinal: true });
      return;
    }
    body.submissionId = submissionId;
    req.body = body;

    const owner = ownerId(res);
    const requestHash = hashGenerationRequest(body);
    let existing: GenerationSubmission | undefined;
    try {
      existing = getGenerationSubmission(owner, kind, submissionId);
    } catch (error) {
      console.error('[generation-submission] cannot read submission store:', error);
      res.status(503).json({ error: '本机提交记录暂时不可读，为避免重复扣费已停止生成', submissionFinal: false });
      return;
    }

    if (existing) {
      if (existing.requestHash !== requestHash) {
        res.status(409).json({ error: '提交编号已用于不同的生成内容；请刷新后重新提交', submissionFinal: true });
        return;
      }
      if (existing.state === 'created' || existing.state === 'rejected') {
        const status = existing.responseStatus || (existing.state === 'created' ? 200 : 400);
        const response = {
          ...(existing.responseBody || {}),
          submissionId,
          ...(existing.state === 'rejected' ? { submissionFinal: true } : {}),
        };
        res.status(status).json(response);
        return;
      }
      if (existing.state === 'processing' && Date.now() - existing.updatedAt > (kind === 'image' ? IMAGE_STALE_PROCESSING_MS : STALE_PROCESSING_MS)) {
        existing = updateGenerationSubmission(owner, kind, submissionId, { state: 'uncertain' }) || existing;
      }
      pending(res, existing);
      return;
    }

    try {
      const reserved = reserveGenerationSubmission({ ownerId: owner, kind, submissionId, requestHash, summary: requestSummary(body) });
      // reserve is synchronous, but preserve correctness if this later moves to
      // a multi-process store and a competing request wins the race.
      if (!reserved.created) {
        if (reserved.submission.requestHash !== requestHash) {
          res.status(409).json({ error: '提交编号已用于不同的生成内容；请刷新后重新提交', submissionFinal: true });
          return;
        }
        pending(res, reserved.submission);
        return;
      }
      res.locals.generationSubmission = reserved.submission;
    } catch (error) {
      console.error('[generation-submission] cannot persist submission:', error);
      res.status(503).json({ error: '本机无法保存提交记录，为避免重复扣费已停止生成', submissionFinal: false });
      return;
    }

    const originalJson = res.json.bind(res);
    res.json = ((value?: unknown) => {
      const submission = res.locals.generationSubmission as GenerationSubmission | undefined;
      if (submission) {
        const status = res.statusCode;
        const response = safeSubmissionResponse(kind, value);
        response.submissionId = submission.submissionId;
        if (status >= 400) {
          if (res.locals.providerSubmissionAccepted === true) {
            const uncertainResponse = {
              submissionId: submission.submissionId,
              submissionPending: true,
              status: 'uncertain',
              message: '上游已接受请求，但本机未能完整保存结果。请先核对平台任务记录，不要再次提交。',
            };
            updateGenerationSubmission(owner, kind, submission.submissionId, {
              state: 'uncertain', responseStatus: 202, responseBody: uncertainResponse,
            });
            res.statusCode = 202;
            return originalJson(uncertainResponse);
          }
          response.submissionFinal = true;
          updateGenerationSubmission(owner, kind, submission.submissionId, {
            state: 'rejected', responseStatus: status, responseBody: response,
          });
        } else if (status >= 200 && status < 300 && status !== 202
          && (typeof response.taskId === 'string' || typeof response.id === 'string')) {
          updateGenerationSubmission(owner, kind, submission.submissionId, {
            state: 'created', responseStatus: status, responseBody: response,
          });
        }
        return originalJson(response);
      }
      return originalJson(value);
    }) as Response['json'];

    next();
  };
}

/** Called after model/credit validation, before uploads, precharge or provider
 * submission. The ID guard already claimed this request, so retries cannot copy
 * or submit twice. Snapshot failure is a known local rejection, never a retry. */
export async function persistGenerationReferences(req: Request, res: Response): Promise<boolean> {
  const submission = res.locals.generationSubmission as GenerationSubmission | undefined;
  try {
    if (!submission?.summary) throw new Error('Submission reservation missing');
    const references = await captureReferenceSnapshots(submission.ownerId, req.body, submission.summary.references || []);
    res.locals.generationSubmission = saveGenerationReferenceSnapshots(submission.ownerId, submission.kind, submission.submissionId, submission.requestHash, references);
    return true;
  } catch {
    // Never log the body, a signed URL, or filesystem paths with user input.
    const response = { error: '本机参考素材备份失败，未提交上游、未预扣费用。请检查磁盘空间或素材记录后重新提交。', code: 'REFERENCE_SNAPSHOT_FAILED' };
    try { res.status(503).json(response); }
    catch {
      // The same full/damaged disk may also prevent the response wrapper from
      // updating the reservation. Keep its processing claim, never call next.
      res.status(503).type('application/json').end(JSON.stringify({ ...response, submissionId: submission?.submissionId, submissionFinal: false }));
    }
    return false;
  }
}

export function markGenerationSubmissionUncertain(res: Response, message: string): void {
  const submission = res.locals.generationSubmission as GenerationSubmission | undefined;
  if (!submission) return;
  updateGenerationSubmission(submission.ownerId, submission.kind, submission.submissionId, {
    state: 'uncertain', responseStatus: 202,
    responseBody: { submissionId: submission.submissionId, submissionPending: true, status: 'uncertain', message },
  });
}

export function linkGenerationSubmissionTask(res: Response, taskId: string): void {
  const submission = res.locals.generationSubmission as GenerationSubmission | undefined;
  if (!submission || !taskId) return;
  updateGenerationSubmission(submission.ownerId, submission.kind, submission.submissionId, { taskId });
}

export function generationSubmissionStatus(owner: string, kind: GenerationKind, id: string): GenerationSubmission | undefined {
  let submission = getGenerationSubmission(owner, kind, id);
  if (submission?.state === 'processing' && Date.now() - submission.updatedAt > (kind === 'image' ? IMAGE_STALE_PROCESSING_MS : STALE_PROCESSING_MS)) {
    submission = updateGenerationSubmission(owner, kind, id, { state: 'uncertain' }) || submission;
  }
  return submission;
}
