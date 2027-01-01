import { Router } from 'express';
import { localDepth } from '../services/local-depth.ts';
import type { DepthPreset } from '../../src/types/depth.ts';

export function createDepthRouter(service = localDepth) {
const depthRouter = Router();
depthRouter.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.get('host')) return res.status(403).json({ error: '请从工作台页面操作本机任务' }); }
    catch { return res.status(403).json({ error: '请求来源无效' }); }
  }
  next();
});
depthRouter.get('/settings', (_req, res) => res.json({ ...service.settings(), canSubmit: !!res.locals.user }));
depthRouter.get('/jobs', (req, res) => {
  try { res.json({ jobs: service.list(res.locals.user.id, typeof req.query.sourceId === 'string' ? req.query.sourceId : undefined) }); }
  catch (error) { res.status(500).json({ error: (error as Error).message }); }
});
depthRouter.post('/jobs', (req, res) => {
  try {
    if (typeof req.body?.sourceId !== 'string' || !/^[a-f0-9]{24}$/.test(req.body.sourceId)) throw new Error('请选择已保存的本机视频');
    res.status(202).json({ job: service.submit(res.locals.user.id, req.body.sourceId, req.body.preset as DepthPreset) });
  } catch (error) { res.status(409).json({ error: (error as Error).message }); }
});
for (const action of ['retry', 'cancel'] as const) depthRouter.post(`/jobs/:id/${action}`, (req, res) => {
  try { res.json({ job: service[action](res.locals.user.id, req.params.id) }); }
  catch (error) { res.status(409).json({ error: (error as Error).message }); }
});
for (const type of ['file', 'raw'] as const) depthRouter.get(`/jobs/:id/${type}`, (req, res) => {
  try { const file = service.output(res.locals.user.id, req.params.id, type === 'raw'); if (type === 'raw') return res.download(file, `relative-depth-${req.params.id}.npz`); res.type('video/mp4').sendFile(file); }
  catch { res.status(404).json({ error: '深度结果尚未就绪或不属于此账号' }); }
});
return depthRouter;
}
export const depthRouter = createDepthRouter();
