import { Router, type Request } from 'express';
import { requireAdmin } from '../middleware/auth.ts';
import { archiveFilePath, getVideoArchive } from '../services/video-archive.ts';
import { enhancements, mediaKitKey, saveMediaKitKey, validateEnhancement } from '../services/video-enhancement.ts';
import { isTosConfigured } from '../services/tos-upload.ts';
import { getVideoToolSource, videoToolSourceFile } from '../services/video-tools.ts';
import { ENHANCEMENT_RATES, type EnhancementResolution, type EnhancementTier } from '../../src/types/enhancement.ts';
import { getBalance, WalletError } from '../services/billing-store.ts';
import { generationCooldown } from '../middleware/generation-rate-limit.ts';

export const enhancementRouter = Router();
function localSetup(req: Request) {
  const address = req.socket.remoteAddress || '';
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address) && ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname);
}
enhancementRouter.use((req, res, next) => {
  if (req.method !== 'GET' && req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.get('host')) return res.status(403).json({ error: '请从工作台页面操作' }); }
    catch { return res.status(403).json({ error: '来源无效' }); }
  }
  next();
});
enhancementRouter.get('/settings', (req, res) => {
  try { res.json({ configured: !!mediaKitKey(), canSubmit: true, canConfigure: !!res.locals.user?.isAdmin && localSetup(req), walletBalance: res.locals.user?.isAdmin ? undefined : getBalance(res.locals.user.id), tosConfigured: isTosConfigured(), rates: ENHANCEMENT_RATES }); }
  catch (error) { res.status(500).json({ error: (error as Error).message }); }
});
enhancementRouter.post('/settings', requireAdmin, (req, res) => {
  if (!localSetup(req) || req.get('X-Workbench-Setup') !== '1') return res.status(403).json({ error: '专用 Key 只能在本机管理员页面配置' });
  try { saveMediaKitKey(req.body?.apiKey); res.json({ configured: true }); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); }
});
function source(owner: string, id: unknown) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) throw new Error('请选择成片库中的本地视频');
  const archive = getVideoArchive(owner, id);
  if (!archive) {
    const imported = getVideoToolSource(owner, id);
    if (imported) return { id: imported.id, taskId: imported.taskId, file: videoToolSourceFile(owner, id), label: imported.label };
  }
  if (!archive || archive.status !== 'ready') throw new Error('视频尚未在本机保存完成');
  return { id: archive.id, taskId: archive.taskId, file: archiveFilePath(owner, archive), label: archive.modelLabel || archive.fileName };
}
enhancementRouter.post('/quote', async (req, res) => {
  try {
    validateEnhancement(req.body?.tier, req.body?.resolution);
    res.json(await enhancements.quote(source(res.locals.user.id, req.body?.sourceArchiveId), req.body.tier as EnhancementTier, req.body.resolution as EnhancementResolution));
  } catch (error) { res.status(400).json({ error: (error as Error).message }); }
});
enhancementRouter.get('/jobs', (_req, res) => {
  try { res.json({ jobs: enhancements.list(res.locals.user.id) }); }
  catch (error) { res.status(500).json({ error: (error as Error).message }); }
});
enhancementRouter.post('/jobs', generationCooldown, async (req, res) => {
  try {
    if (!isTosConfigured()) throw new Error('本机 TOS 输入素材存储未配置');
    validateEnhancement(req.body?.tier, req.body?.resolution);
    res.status(202).json({ job: await enhancements.submit(res.locals.user.id, source(res.locals.user.id, req.body?.sourceArchiveId), req.body.tier, req.body.resolution, Number(req.body?.maxCny), res.locals.user.isAdmin ? undefined : res.locals.user.id) });
  } catch (error) { res.status(error instanceof WalletError ? error.status : 400).json({ error: (error as Error).message }); }
});
enhancementRouter.get('/jobs/:id/file', (req, res) => {
  try {
    const job = enhancements.get(res.locals.user.id, req.params.id);
    if (!job || !job.localUrl) return res.status(404).json({ error: '增强成片尚未保存完成' });
    res.sendFile(enhancements.output(res.locals.user.id, job.id));
  } catch { res.status(500).json({ error: '读取增强成片失败' }); }
});
enhancementRouter.post('/jobs/:id/refresh', async (req, res) => {
  try {
    const owner = res.locals.user.id;
    if (!enhancements.get(owner, req.params.id)) return res.status(404).json({ error: '增强任务不存在' });
    await enhancements.refresh(owner, req.params.id, req.body?.retryArchive === true);
    res.json({ job: enhancements.get(owner, req.params.id) });
  } catch (error) { res.status(400).json({ error: (error as Error).message }); }
});
