import type { NextFunction, Request, Response } from 'express';

export const SESSION_COOKIE = 'wb_session';

export const LOCAL_USER = {
  id: 'local',
  name: '本地创作者',
  isAdmin: true,
} as const;

/**
 * 单机个人模式中间件：开箱即用，无需邀请码登录。
 */
export function requireUser(_req: Request, res: Response, next: NextFunction): void {
  res.locals.user = { ...LOCAL_USER };
  res.locals.scope = undefined;
  next();
}

export function requireAdmin(_req: Request, res: Response, next: NextFunction): void {
  if (!res.locals.user?.isAdmin) {
    res.status(403).json({ error: '需要管理员权限' });
    return;
  }
  next();
}
