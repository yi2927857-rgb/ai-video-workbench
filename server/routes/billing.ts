import { Router, type Request, type Response } from 'express';
import { getBillingSummary } from '../services/billing-store.ts';

export const billingRouter = Router();

/** GET /api/billing —— 本地任务消耗记录摘要 */
billingRouter.get('/', (_req: Request, res: Response) => {
  try {
    res.json({
      ...getBillingSummary(res.locals.scope),
      user: res.locals.user,
    });
  } catch (error) {
    console.error('[billing] read failed:', error);
    res.status(500).json({ error: '读取消耗记录失败' });
  }
});
