import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { requireAdmin } from '../middleware/auth.ts';
import { mediaKitKey } from '../services/video-enhancement.ts';

export const audioGenerationRouter = Router();
audioGenerationRouter.use(requireAdmin);
const root = path.resolve('data/audio-generation');
const api = 'https://mediakit.cn-beijing.volces.com/api/v1';
type Job = { id: string; owner: string; prompt: string; status: string; createdAt: string; upstreamId?: string; error?: string };
const ownerDir = (owner: string) => path.join(root, createHash('sha256').update(owner).digest('hex'));
const file = (owner: string, id: string) => path.join(ownerDir(owner), `${id}.json`);
function read(owner: string, id: string): Job | undefined {
  if (!/^[a-f0-9-]{36}$/.test(id)) return undefined;
  try { const job = JSON.parse(fs.readFileSync(file(owner, id), 'utf8')) as Job; return job.owner === owner ? job : undefined; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; }
}
function write(job: Job) {
  fs.mkdirSync(ownerDir(job.owner), { recursive: true });
  const target = file(job.owner, job.id), temp = `${target}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(job), { mode: 0o600 });
  fs.renameSync(temp, target);
}
function view(job: Job) {
  const { owner: _owner, ...result } = job;
  return { ...result, audioUrl: job.status === 'completed' ? `/api/audio-generation/jobs/${job.id}/file` : undefined };
}
audioGenerationRouter.use((req, res, next) => {
  if (req.method !== 'GET' && req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.get('host')) return res.status(403).json({ error: '请从工作台页面操作' }); }
    catch { return res.status(403).json({ error: '请求来源无效' }); }
  }
  next();
});
audioGenerationRouter.get('/jobs', (_req, res) => {
  try {
    const owner = String(res.locals.user.id), dir = ownerDir(owner);
    const jobs = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).map(name => read(owner, name.slice(0, -5))).filter((job): job is Job => !!job).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(view) : [];
    res.json({ configured: !!mediaKitKey(), jobs });
  } catch { res.status(500).json({ error: '音频任务记录读取失败' }); }
});
audioGenerationRouter.post('/jobs', async (req, res) => {
  const owner = String(res.locals.user.id), id = String(req.body?.id || ''), prompt = String(req.body?.prompt || '').trim();
  if (!/^[a-f0-9-]{36}$/.test(id) || !prompt || prompt.length > 3000) return res.status(400).json({ error: '请输入不超过3000字的音频描述' });
  const existing = read(owner, id);
  if (existing) return res.json({ job: view(existing) });
  const key = mediaKitKey();
  if (!key) return res.status(400).json({ error: '尚未配置 MediaKit API Key' });
  const job: Job = { id, owner, prompt, status: 'submitting', createdAt: new Date().toISOString() };
  write(job);
  try {
    const response = await fetch(`${api}/tools/call-maas-proxy`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ api: 'doubao.audio_generation', maas_params: { model: 'seed-audio-1.0', text_prompt: prompt, audio_config: { format: 'mp3', sample_rate: 48000 } } }), signal: AbortSignal.timeout(60000), redirect: 'error' });
    const body = await response.json() as { success?: boolean; task_id?: string; error?: { code?: string; message?: string } };
    if (!response.ok || body.success === false) { job.status = response.status >= 500 ? 'uncertain' : 'failed'; job.error = `上游返回 HTTP ${response.status}：${String(body.error?.message || body.error?.code || '请检查模型开通及授权').slice(0, 200)}`; }
    else if (typeof body.task_id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(body.task_id)) { job.upstreamId = body.task_id; job.status = 'processing'; }
    else { job.status = 'uncertain'; job.error = '上游没有返回任务编号，请先核对火山任务及账单。'; }
  } catch { job.status = 'uncertain'; job.error = '提交后连接中断，无法确定上游是否已受理，请先核对火山任务及账单。'; }
  write(job);
  res.json({ job: view(job) });
});
audioGenerationRouter.post('/jobs/:id/refresh', async (req, res) => {
  const job = read(String(res.locals.user.id), req.params.id);
  if (!job) return res.status(404).json({ error: '任务不存在' });
  if (!job.upstreamId || job.status !== 'processing') return res.json({ job: view(job) });
  try {
    const response = await fetch(`${api}/tasks/${encodeURIComponent(job.upstreamId)}`, { headers: { Authorization: `Bearer ${mediaKitKey()}` }, signal: AbortSignal.timeout(60000), redirect: 'error' });
    const body = await response.json() as { status?: string; result?: { maas_result?: { audio?: string } }; error?: { message?: string } };
    if (!response.ok) return res.status(502).json({ error: '查询上游任务失败，可稍后再次查询' });
    if (body.status === 'failed') { job.status = 'failed'; job.error = String(body.error?.message || '上游音频生成失败').slice(0, 200); }
    if (body.status === 'completed') {
      const audio = body.result?.maas_result?.audio;
      if (typeof audio !== 'string' || !/^[a-zA-Z0-9+/=\r\n]+$/.test(audio) || audio.length > 100_000_000) { job.status = 'uncertain'; job.error = '上游任务已完成，但未返回可保存的音频数据'; }
      else { const bytes = Buffer.from(audio, 'base64'); if (!bytes.length) throw new Error('empty'); fs.writeFileSync(path.join(ownerDir(job.owner), `${job.id}.mp3`), bytes, { mode: 0o600 }); job.status = 'completed'; }
    }
    write(job);
    res.json({ job: view(job) });
  } catch { res.status(502).json({ error: '查询或保存音频失败，可稍后再次查询' }); }
});
audioGenerationRouter.get('/jobs/:id/file', (req, res) => {
  const job = read(String(res.locals.user.id), req.params.id);
  if (!job || job.status !== 'completed') return res.status(404).json({ error: '音频尚未保存' });
  res.type('audio/mpeg').sendFile(path.join(ownerDir(job.owner), `${job.id}.mp3`));
});
