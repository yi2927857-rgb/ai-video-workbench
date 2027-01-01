import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Transform, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { enhancementEstimate, type EnhancementJob, type EnhancementTier, type EnhancementResolution } from '../../src/types/enhancement.ts';
import { uploadToTos } from './tos-upload.ts';
import { reserveScopedExpense, refundFailedTask, settleTaskUsage } from './billing-store.ts';

const ROOT = path.resolve('data/video-enhancements');
const CONFIG = path.resolve('data/private/mediakit.json');
const API = 'https://mediakit.cn-beijing.volces.com/api/v1';
const MAX_INPUT = 200 * 1024 * 1024;
const MAX_OUTPUT = 2 * 1024 * 1024 * 1024;
interface PrivateJob extends EnhancementJob { owner: string; sourceUrl?: string; remoteUrl?: string; billingScope?: string; }
export interface EnhancementSource { id: string; taskId: string; file: string; label: string; }
export interface VideoMetadata { duration: number; width: number; height: number; }

export function mediaKitKey(): string {
  try { return String(JSON.parse(fs.readFileSync(CONFIG, 'utf8')).apiKey || '').trim(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('MediaKit 配置文件损坏，请重新保存专用 Key'); }
  return process.env.VOLC_MEDIAKIT_API_KEY?.trim() || '';
}
export function saveMediaKitKey(value: unknown): void {
  if (typeof value !== 'string' || value.length < 16 || value.length > 4096 || /\s/.test(value)) throw new Error('API Key 格式不正确');
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  const temp = `${CONFIG}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ apiKey: value }), { mode: 0o600 });
  fs.renameSync(temp, CONFIG);
}
export async function probeVideo(file: string): Promise<VideoMetadata> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { windowsHide: true });
    let output = '';
    const timer = setTimeout(() => { proc.kill(); reject(new Error('读取视频信息超时')); }, 15000);
    proc.stdout.on('data', chunk => { output += String(chunk); if (output.length > 20000) proc.kill(); });
    proc.on('error', () => { clearTimeout(timer); reject(new Error('无法运行 ffprobe，请检查本机 FFmpeg')); });
    proc.on('close', code => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw new Error();
        const data = JSON.parse(output);
        const duration = Number(data.format?.duration), width = Number(data.streams?.[0]?.width), height = Number(data.streams?.[0]?.height);
        if (![duration, width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error();
        resolve({ duration, width, height });
      } catch { reject(new Error('无法确认视频时长与尺寸，未提交增强')); }
    });
  });
}
function hash(value: string) { return createHash('sha256').update(value).digest('hex').slice(0, 32); }
function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : '处理暂时中断').replace(/https?:\/\/[^\s]+/g, '[视频地址]').replace(/Bearer\s+\S+/gi, 'Bearer [隐藏]').slice(0, 260);
}
export function validateEnhancement(tier: unknown, resolution: unknown): asserts tier is EnhancementTier {
  if (!['fast', 'generative'].includes(String(tier)) || !['720p', '1080p', '2k', '4k'].includes(String(resolution))) throw new Error('请选择有效的增强模型与分辨率');
}
function checkDimensions(meta: VideoMetadata, tier: EnhancementTier) {
  const short = Math.min(meta.width, meta.height), long = Math.max(meta.width, meta.height);
  if (short < 360 || short > (tier === 'generative' ? 1080 : 1440) || long > (tier === 'generative' ? 1920 : 2560)) throw new Error('输入尺寸超出所选模型范围：短边至少 360px；大模型最高 1080p，极速版最高 2K');
  if (meta.duration > 600) throw new Error('本工作台暂限单条 10 分钟以内的视频');
}
// Only provider-returned HTTPS URLs reach this function; reject private destinations and redirects.
async function publicResultUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw new Error('上游返回不支持的成片地址');
  const hosts = await lookup(url.hostname, { all: true });
  if (!hosts.length || hosts.some(({ address }) => {
    if (isIP(address) === 6) return !/^2[0-9a-f]{3}:/i.test(address);
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  })) throw new Error('上游成片地址不允许访问');
}

interface Dependencies {
  root?: string;
  key?: () => string;
  request?: typeof fetch;
  probe?: (file: string) => Promise<VideoMetadata>;
  upload?: (file: string) => Promise<string>;
  validateResult?: (url: string) => Promise<void>;
}
export function createEnhancementService(deps: Dependencies = {}) {
  const root = deps.root || ROOT, key = deps.key || mediaKitKey, request = deps.request || fetch;
  const active = new Set<string>();
  const pollTimes = new Map<string, number>();
  function directory(owner: string) { return path.join(root, hash(owner)); }
  function file(owner: string, id: string) { return path.join(directory(owner), `${id}.json`); }
  function read(owner: string, id: string): PrivateJob | undefined {
    if (!/^[a-f0-9]{32}$/.test(id)) return undefined;
    try { const data = JSON.parse(fs.readFileSync(file(owner, id), 'utf8')); if (data.owner !== owner || data.id !== id) throw new Error(); return data; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw new Error('增强任务记录损坏，已停止更新以保护原记录'); }
  }
  function write(job: PrivateJob) {
    fs.mkdirSync(directory(job.owner), { recursive: true });
    job.updatedAt = new Date().toISOString();
    const target = file(job.owner, job.id), temp = `${target}.${randomUUID()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(job, null, 2), { mode: 0o600 }); fs.renameSync(temp, target);
  }
  function patch(owner: string, id: string, changes: Partial<PrivateJob>) { const job = read(owner, id); if (!job) throw new Error('任务不存在'); Object.assign(job, changes); write(job); return job; }
  function locked(owner: string, id: string): boolean {
    const lock = `${file(owner, id)}.lock`;
    try {
      const holder = JSON.parse(fs.readFileSync(lock, 'utf8')) as { pid: number };
      try { process.kill(holder.pid, 0); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return true; }
      fs.rmSync(lock, { force: true }); return false;
    } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  }
  function claim(owner: string, id: string): (() => void) | undefined {
    if (locked(owner, id)) return undefined;
    const lock = `${file(owner, id)}.lock`, nonce = randomUUID();
    try { fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, nonce }), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined; throw error; }
    return () => { try { if (JSON.parse(fs.readFileSync(lock, 'utf8')).nonce === nonce) fs.rmSync(lock); } catch { /* Preserve another process's lock. */ } };
  }
  function output(owner: string, id: string) { return path.join(directory(owner), `${id}.mp4`); }
  function publicJob(job: PrivateJob): EnhancementJob {
    if (job.billingScope) {
      const taskId = `enhancement:${job.id}`;
      if (job.status === 'failed') refundFailedTask(taskId, job.billingScope);
      else if (job.status === 'completed' && job.calculatedCny !== undefined) settleTaskUsage(taskId, job.calculatedCny, { note: '火山超分按返回时长推算校准（非最终出账）', billingSource: 'mediakit-calculated' }, job.billingScope);
    }
    const { owner: _owner, remoteUrl: _url, sourceUrl: _source, billingScope: _scope, ...result } = job;
    if (result.archiveStatus === 'ready') {
      if (fs.existsSync(output(job.owner, job.id))) result.localUrl = `/api/enhancement/jobs/${job.id}/file`;
      else { result.archiveStatus = 'failed'; result.error = '本机增强成片已缺失，可重试保存原结果'; }
    }
    return result;
  }
  async function api(endpoint: string, payload?: object) {
    const credential = key(); if (!credential) throw new Error('请先配置火山 AI MediaKit 专用 API Key');
    const response = await request(`${API}${endpoint}`, { method: payload ? 'POST' : 'GET', headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' }, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(60000), redirect: 'error' });
    const body = await response.json().catch(() => null) as { success?: boolean; task_id?: string; status?: string; result?: { video_url?: string; duration?: number; resolution?: string; fps?: number }; error?: { code?: string } } | null;
    if (!response.ok || !body || body.success === false) throw new Error(`火山 MediaKit 请求未成功（HTTP ${response.status}${body?.error?.code ? ` · ${String(body.error.code).replace(/[^a-zA-Z0-9_-]/g, '')}` : ''}）`);
    return body;
  }
  async function archive(job: PrivateJob) {
    if (!job.remoteUrl) return;
    patch(job.owner, job.id, { archiveStatus: 'saving', error: undefined });
    const target = output(job.owner, job.id), temp = `${target}.part`;
    try {
      await (deps.validateResult || publicResultUrl)(job.remoteUrl);
      const response = await request(job.remoteUrl, { redirect: 'error', signal: AbortSignal.timeout(600000) });
      if (!response.ok || !response.body) throw new Error('增强成片下载失败');
      if (Number(response.headers.get('content-length') || 0) > MAX_OUTPUT) throw new Error('成片超过 2GB');
      let count = 0;
      await pipeline(Readable.fromWeb(response.body as never), new Transform({ transform(chunk, _encoding, callback) { count += chunk.length; callback(count > MAX_OUTPUT ? new Error('成片超过 2GB') : null, chunk); } }), fs.createWriteStream(temp));
      if (count === 0) throw new Error('上游返回空文件');
      const actualMeta = await (deps.probe || probeVideo)(temp);
      const targetShort = { '720p': 720, '1080p': 1080, '2k': 1440, '4k': 2160 }[job.resolution];
      if (Math.abs(Math.min(actualMeta.width, actualMeta.height) - targetShort) > 16) throw new Error('增强结果尺寸与目标不一致，未标记验收成功');
      await fsp.rename(temp, target);
      patch(job.owner, job.id, { archiveStatus: 'ready', error: undefined });
    } catch (error) { await fsp.rm(temp, { force: true }).catch(() => undefined); patch(job.owner, job.id, { archiveStatus: 'failed', error: safeError(error) }); }
  }
  async function prepare(owner: string, id: string, source: EnhancementSource, inherited?: () => void) {
    const release = inherited || claim(owner, id); if (!release) return;
    active.add(id);
    let phase: 'upload' | 'submit' = 'upload';
    try {
      const sourceUrl = deps.upload ? await deps.upload(source.file) : await (async () => {
        const data = await fsp.readFile(source.file);
        const result = await uploadToTos(data, 'video/mp4', `enhance-${id}.mp4`, 'video-enhancement-inputs');
        if (!result.ok) throw new Error(result.error); return result.url;
      })();
      const job = patch(owner, id, { sourceUrl, status: 'submitting' });
      phase = 'submit';
      const body = await api(`/tools/enhance-video-${job.tier === 'fast' ? 'fast' : 'generative'}`, { video_url: sourceUrl, resolution: job.resolution, fps: 30, bitrate_level: 'medium', client_token: id });
      if (!body.task_id) throw new Error('上游没有返回任务编号');
      patch(owner, id, { status: 'processing', providerTaskId: body.task_id, error: undefined });
    } catch (error) { patch(owner, id, { status: phase === 'submit' ? 'unknown' : 'failed', error: `${safeError(error)}${phase === 'submit' ? '；提交结果待确认，请勿重复提交' : ''}` }); }
    finally { active.delete(id); release(); const saved = read(owner, id); if (saved) publicJob(saved); }
  }
  async function quote(source: EnhancementSource, tier: EnhancementTier, resolution: EnhancementResolution) {
    validateEnhancement(tier, resolution);
    const stat = await fsp.stat(source.file);
    if (!stat.isFile() || stat.size > MAX_INPUT) throw new Error('视频不存在或超过当前 200MB 输入限制');
    const meta = await (deps.probe || probeVideo)(source.file); checkDimensions(meta, tier);
    return { ...meta, estimatedCny: enhancementEstimate(tier, resolution, meta.duration), tier, resolution, fps: 30 };
  }
  async function submit(owner: string, source: EnhancementSource, tier: EnhancementTier, resolution: EnhancementResolution, maxCny: number, billingScope?: string) {
    if (!key()) throw new Error('请先配置火山 AI MediaKit 专用 API Key');
    const id = hash(JSON.stringify([owner, source.id, tier, resolution, 30]));
    const existing = read(owner, id); if (existing) return publicJob(existing);
    const q = await quote(source, tier, resolution);
    if (!Number.isFinite(maxCny) || maxCny < q.estimatedCny || maxCny > 500) throw new Error('费用确认已变化，请重新获取估价');
    // Recheck after ffprobe: concurrent callers must not enqueue a second paid POST.
    const racing = read(owner, id); if (racing) return publicJob(racing);
    const now = new Date().toISOString();
    const job: PrivateJob = { owner, id, sourceArchiveId: source.id, sourceTaskId: source.taskId, sourceLabel: source.label, tier, resolution, fps: 30, duration: q.duration, estimatedCny: q.estimatedCny, status: 'preparing', archiveStatus: 'none', createdAt: now, updatedAt: now, billingScope, walletCharged: !!billingScope };
    // Atomic first writer wins even during a compatibility-host handover.
    fs.mkdirSync(directory(owner), { recursive: true });
    const release = claim(owner, id);
    if (!release) { const winner = read(owner, id); if (winner) return publicJob(winner); throw new Error('同一超分任务正在创建，请稍后查看原任务'); }
    let reserved = false;
    try {
      const winner = read(owner, id); if (winner) { release(); return publicJob(winner); }
      if (billingScope) {
        if (billingScope !== owner) throw new Error('超分额度归属不匹配');
        reserveScopedExpense(q.estimatedCny, { note: `高清超分预扣：${source.label} · ${resolution}`, taskId: `enhancement:${id}`, modelId: `mediakit-${tier}-${resolution}`, modelLabel: `火山超分 ${tier} ${resolution}`, estimatedAmount: q.estimatedCny, durationSeconds: q.duration, billingSource: 'local-estimate' }, billingScope);
        reserved = true;
      }
      fs.writeFileSync(file(owner, id), JSON.stringify(job, null, 2), { flag: 'wx', mode: 0o600 });
    } catch (error) { release(); if (reserved && !fs.existsSync(file(owner, id))) refundFailedTask(`enhancement:${id}`, billingScope); throw error; }
    void prepare(owner, id, source, release).catch(() => {}); return publicJob(job);
  }
  async function refresh(owner: string, id: string, retryArchive = false) {
    let job = read(owner, id); if (!job || active.has(id)) return;
    if (retryArchive && job.status === 'completed' && (job.archiveStatus === 'failed' || !fs.existsSync(output(owner, id)))) {
      const release = claim(owner, id); if (!release) return;
      active.add(id); try { await archive(job); } finally { active.delete(id); release(); } return;
    }
    if (!job.providerTaskId || job.status === 'completed' && job.archiveStatus !== 'saving' || job.status === 'failed') return;
    if (Date.now() - (pollTimes.get(id) || 0) < 12000) return;
    const release = claim(owner, id); if (!release) return;
    job = read(owner, id)!;
    if (job.status === 'completed' && job.archiveStatus === 'ready' || job.status === 'failed') { release(); return; }
    if (!job.providerTaskId) { release(); return; }
    active.add(id); pollTimes.set(id, Date.now());
    try {
      const body = await api(`/tasks/${encodeURIComponent(job.providerTaskId)}`);
      if (body.status === 'completed') {
        if (!body.result?.video_url) throw new Error('任务完成但暂未返回成片地址');
        const actualSeconds = Number(body.result.duration);
        const actualResolution = body.result.resolution;
        const actualFps = Number(body.result.fps);
        const sameSpec = actualResolution === job.resolution && Number.isFinite(actualFps) && actualFps <= 30;
        const done = patch(owner, id, { status: 'completed', remoteUrl: body.result.video_url, calculatedCny: sameSpec && actualSeconds > 0 ? enhancementEstimate(job.tier, job.resolution, actualSeconds) : undefined, error: undefined });
        await archive(done);
      } else if (body.status === 'failed' || body.status === 'cancelled') patch(owner, id, { status: 'failed', error: '火山 MediaKit 已明确报告任务失败，请到控制台核对详情' });
      else patch(owner, id, { status: 'processing', error: undefined });
    } catch (error) { patch(owner, id, { error: `${safeError(error)}；将继续查询原任务` }); }
    finally { active.delete(id); release(); const saved = read(owner, id); if (saved) publicJob(saved); }
  }
  function list(owner: string): EnhancementJob[] {
    if (!fs.existsSync(directory(owner))) return [];
    return fs.readdirSync(directory(owner)).filter(n => /^[a-f0-9]{32}\.json$/.test(n)).map(n => read(owner, n.slice(0, -5))!).filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicJob);
  }
  function startRecovery() {
    async function tick() {
      if (!key() || !fs.existsSync(root)) return;
      for (const dir of fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory())) {
        for (const filename of fs.readdirSync(path.join(root, dir.name)).filter(n => /^[a-f0-9]{32}\.json$/.test(n))) {
          try {
            const item = JSON.parse(fs.readFileSync(path.join(root, dir.name, filename), 'utf8')) as PrivateJob;
            if (hash(item.owner) !== dir.name) continue;
            if ((item.status === 'preparing' || item.status === 'submitting') && !active.has(item.id) && !locked(item.owner, item.id)) patch(item.owner, item.id, { status: 'unknown', error: '提交期间服务重启，结果待确认；不会自动重发' });
            else await refresh(item.owner, item.id);
            const saved = read(item.owner, item.id); if (saved?.billingScope && ['failed', 'completed'].includes(saved.status)) publicJob(saved);
          } catch { /* Preserve damaged records; listing reports the error. */ }
        }
      }
    }
    void tick(); const timer = setInterval(() => void tick().catch(() => undefined), 15000); timer.unref(); return () => clearInterval(timer);
  }
  return { quote, submit, list, refresh, output, startRecovery, get: (owner: string, id: string) => { const job = read(owner, id); return job ? publicJob(job) : undefined; } };
}
export const enhancements = createEnhancementService();
