import type { NextFunction, Request, Response } from 'express';

const COOLDOWN_MS = 10_000;
const lastSubmission = new Map<string, number>();
const MAX_ADMIN_IMAGE_SUBMISSIONS = 3;
let activeAdminImageSubmissions = 0;

/** 同一登录账号的所有视频/图片入口共用 10 秒提交冷却，防止双击造成重复扣费。 */
function cooldown(req: Request, res: Response, next: NextFunction, channel = '', videoNodeKey?: string): void {
  if (req.method !== 'POST') {
    next();
    return;
  }

  const userId = String(res.locals.user?.id || req.socket.remoteAddress || 'anonymous');
  const key = videoNodeKey ? JSON.stringify(['video-node', userId, videoNodeKey]) : channel ? userId + ':image:' + channel : userId;
  const now = Date.now();
  const previous = lastSubmission.get(key) || 0;
  const remainingMs = COOLDOWN_MS - (now - previous);
  if (remainingMs > 0) {
    res.setHeader('Retry-After', String(Math.ceil(remainingMs / 1000)));
    res.status(429).json({
      error: `请等待 ${Math.ceil(remainingMs / 1000)} 秒后再提交，已阻止重复请求以避免重复扣费`,
      retryAfterMs: remainingMs,
    });
    return;
  }

  for (const [id, at] of lastSubmission) {
    if (now - at >= COOLDOWN_MS) lastSubmission.delete(id);
  }
  lastSubmission.set(key, now);
  next();
}

export function generationCooldown(req: Request, res: Response, next: NextFunction): void {
  cooldown(req, res, next);
}

/** 画布视频任务按用户、项目和节点独立冷却；无有效节点的旧入口保持原有账号级限制。 */
export function videoGenerationCooldown(req: Request, res: Response, next: NextFunction): void {
  const project = req.body?.projectId;
  const node = req.body?.nodeId;
  if (req.method === 'POST' && req.path === '/tasks'
    && typeof project === 'string' && project.length > 0 && project.length <= 200
    && typeof node === 'string' && node.length > 0 && node.length <= 200) {
    cooldown(req, res, next, '', JSON.stringify([project, node]));
    return;
  }
  generationCooldown(req, res, next);
}

/** 管理员可以同时提交不同生图渠道。同一渠道仍保留防误触冷却。 */
export function adminImageConcurrency(req: Request, res: Response, next: NextFunction): void {
  const channel = req.body?.model;
  if (req.method !== 'POST' || req.path !== '/generate' || typeof channel !== 'string' || !channel || channel.length > 120) {
    generationCooldown(req, res, next);
    return;
  }
  if (activeAdminImageSubmissions >= MAX_ADMIN_IMAGE_SUBMISSIONS) {
    res.status(429).json({ error: '已有 3 个生图提交正在处理，请等其中一个返回后再提交' });
    return;
  }
  cooldown(req, res, () => {
    activeAdminImageSubmissions++;
    const release = () => {
      res.off('finish', release);
      res.off('close', release);
      activeAdminImageSubmissions--;
    };
    res.once('finish', release);
    res.once('close', release);
    next();
  }, channel);
}
