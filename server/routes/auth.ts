import { Router, type Request, type Response } from 'express';
import { LOCAL_USER } from '../middleware/auth.ts';

export const authRouter = Router();

/** GET /api/auth/me —— 单机个人模式，直接返回本地创作者身份 */
authRouter.get('/me', (_req: Request, res: Response) => {
  res.json({ user: { ...LOCAL_USER } });
});

authRouter.post('/login', (_req: Request, res: Response) => {
  res.json({ user: { ...LOCAL_USER } });
});

authRouter.post('/logout', (_req: Request, res: Response) => {
  res.json({ ok: true });
});
