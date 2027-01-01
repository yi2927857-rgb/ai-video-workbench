import { Router, type Request, type Response } from 'express';
import { filterTaskCenter, readTaskCenter } from '../services/task-center.ts';
import { readReferenceSnapshot } from '../services/reference-snapshots.ts';
import type { TaskCenterDetail, TaskCenterFilters } from '../../src/types/tasks.ts';

type TaskLoader = (ownerId: string, scope?: string) => TaskCenterDetail[];

/** This router only reads local records. It never submits or polls a provider. */
export function createTaskCenterRouter(load: TaskLoader = readTaskCenter) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', (req: Request, res: Response) => {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    if (!['all', 'video', 'image'].includes(kind) || !['all', 'active', 'uncertain', 'succeeded', 'failed'].includes(status)) {
      return res.status(400).json({ error: '任务筛选条件不正确' });
    }
    const number = (key: string): number | undefined => {
      const value = req.query[key];
      return typeof value === 'string' && value.trim() ? Number(value) : undefined;
    };
    const from = number('from');
    const to = number('to');
    const page = number('page');
    const pageSize = number('pageSize');
    if ([from, to, page, pageSize].some((value) => value !== undefined && !Number.isFinite(value)) || (from !== undefined && to !== undefined && from > to)) {
      return res.status(400).json({ error: '任务日期或分页参数不正确' });
    }
    const filters: TaskCenterFilters = {
      kind: kind as TaskCenterFilters['kind'], status: status as TaskCenterFilters['status'], from, to, page, pageSize,
      query: typeof req.query.query === 'string' ? req.query.query.slice(0, 300) : undefined,
      projectId: typeof req.query.projectId === 'string' ? req.query.projectId.slice(0, 200) : undefined,
    };
    try {
      return res.json(filterTaskCenter(load(String(res.locals.user.id), res.locals.scope), filters));
    } catch (error) {
      console.error('[task-center] list failed:', error);
      return res.status(500).json({ error: '本机任务记录读取失败，请检查数据文件；原记录未被改动' });
    }
  });
  router.get('/:id', (req: Request, res: Response) => {
    try {
      const detail = load(String(res.locals.user.id), res.locals.scope).find((row) => row.id === req.params.id);
      if (!detail) return res.status(404).json({ error: '该任务不存在或不属于当前账号' });
      return res.json({ task: detail });
    } catch (error) {
      console.error('[task-center] detail failed:', error);
      return res.status(500).json({ error: '任务详情读取失败，请稍后重试' });
    }
  });
  router.get('/:id/references/:kind/:index', async (req: Request, res: Response) => {
    if (!['image', 'audio', 'video'].includes(req.params.kind) || !/^[1-9][0-9]{0,3}$/.test(req.params.index)) {
      return res.status(400).json({ error: '参考素材编号不正确' });
    }
    try {
      const owner = String(res.locals.user.id);
      const detail = load(owner, res.locals.scope).find((row) => row.id === req.params.id);
      const reference = detail?.submission?.references?.find((row) => row.kind === req.params.kind && row.index === Number(req.params.index));
      if (!reference || reference.snapshot?.status !== 'ready') return res.status(404).json({ error: '该参考素材没有独立备份，或不属于当前账号' });
      const bytes = await readReferenceSnapshot(owner, reference);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      return res.attachment(reference.name).type(reference.mime!).send(bytes);
    } catch {
      return res.status(503).json({ error: '参考素材备份缺失或未通过校验，原任务记录未改动；请检查本机备份' });
    }
  });
  return router;
}

export const tasksRouter = createTaskCenterRouter();
