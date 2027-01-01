import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { getVideoToolSource, videoToolSourceFile, probeVideoToolFile } from './video-tools.ts';
import type { DepthJob, DepthPreset, DepthSettings } from '../../src/types/depth.ts';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL_HASH = '13379300b739e659f076a59d52e9801bd8d38c541a7e71f73bbca4dcfb013609';
const QUALITY_HASH = '7a799a7f95eb8d4c404c2ca8be3dc3276b350a417ddc4420db72ba850cc0e960';
function spec(preset: DepthPreset) { return preset === 'quality' ? { hash: QUALITY_HASH, maxSeconds: 60, fps: 24, edge: 1280, frames: 1440 } : { hash: MODEL_HASH, maxSeconds: 60, fps: 8, edge: 640, frames: 480 }; }
type FrameProgress = { processedFrames?: number; totalFrames?: number };
type Input = { id: string; label: string; duration: number; file: string };
interface PrivateJob extends DepthJob { controllerPid: number; workerPid?: number; }
interface Dependencies {
  root?: string; gpuRoot?: string; ready?: () => Omit<DepthSettings, 'canSubmit'>; input?: (owner: string, sourceId: string) => Input;
  runner?: (input: Input, folder: string, preset: DepthPreset, progress: (stage: string, value: number, frames?: FrameProgress) => void, signal: AbortSignal, started: (pid: number) => void) => Promise<NonNullable<DepthJob['result']>>;
  validate?: (file: string, result: NonNullable<DepthJob['result']>) => Promise<void>;
}
function alive(pid: number | undefined) { if (!Number.isInteger(pid) || !pid || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } }
function readiness(): Omit<DepthSettings, 'canSubmit'> {
  const base = { model: 'Video Depth Anything Small', maxSeconds: 60, sampleFps: 8, maxLongEdge: 640 };
  let smallReady = false, qualityReady = false, gpu: string | undefined;
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(APP, 'tools/depth-runtime/ready.json'), 'utf8'));
    const present = fs.existsSync(path.join(APP, 'tools/depth-runtime/Scripts/python.exe')) && fs.statSync(path.join(APP, 'tools/depth-models/video_depth_anything_vits.pth')).size === 116440756;
    smallReady = present && receipt.ready === true && receipt.modelSha256 === MODEL_HASH; gpu = typeof receipt.gpu === 'string' ? receipt.gpu : undefined;
  } catch { /* Each model is independently verified. */ }
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(APP, 'tools/depth-runtime/da3-ready.json'), 'utf8'));
    qualityReady = receipt.ready === true && receipt.modelSha256 === QUALITY_HASH && fs.statSync(path.join(APP, 'tools/depth-models/da3mono-large/model.safetensors')).size === 1336734448 && fs.existsSync(path.join(APP, 'tools/depth-runtime/Scripts/python.exe'));
    if (qualityReady && typeof receipt.gpu === 'string') gpu = receipt.gpu;
  } catch { /* Preserve Small if the optional Large checkpoint is unavailable. */ }
  return { ...base, ready: smallReady || qualityReady, gpu, presets: [
    { id: 'quality', label: '细节优先 · DA3 Mono Large', model: 'Depth Anything 3 Mono Large', ready: qualityReady, maxSeconds: 60, sampleFps: 24, maxLongEdge: 1280, inputSize: 504, temporalConditioning: false },
    { id: 'balanced', label: '时序均衡 · 原Small', model: base.model, ready: smallReady, maxSeconds: 60, sampleFps: 8, maxLongEdge: 640, inputSize: 294, temporalConditioning: true },
    { id: 'low-memory', label: '低显存 · 原Small', model: base.model, ready: smallReady, maxSeconds: 60, sampleFps: 8, maxLongEdge: 640, inputSize: 224, temporalConditioning: true },
  ], ...(!smallReady && !qualityReady ? { message: '本机深度模型尚未安装或未通过GPU自检；不会自动下载模型或调用云API' } : {}) };
}
async function runPython(input: Input, folder: string, preset: DepthPreset, progress: (stage: string, value: number, frames?: FrameProgress) => void, signal: AbortSignal, started: (pid: number) => void): Promise<NonNullable<DepthJob['result']>> {
  const env = { ...process.env, PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', OMP_NUM_THREADS: '2' };
  delete (env as NodeJS.ProcessEnv).PYTHONPATH;
  delete (env as NodeJS.ProcessEnv).PYTHONHOME;
  // The offline model process has no reason to receive any upstream credentials.
  for (const key of Object.keys(env)) if (/api.?key|secret|access.?key|token|password/i.test(key)) delete (env as NodeJS.ProcessEnv)[key];
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(APP, 'tools/depth-runtime/Scripts/python.exe'), ['-u', path.join(APP, 'scripts/depth-runner.py'), '--input', input.file, '--output-dir', folder, '--preset', preset], { cwd: APP, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffered = '', error = '本机深度处理未完成，原片保留', startupFailed = false;
    const stop = () => {
      if (child.exitCode !== null) return;
      if (process.platform === 'win32' && child.pid) spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else child.kill();
    };
    signal.addEventListener('abort', stop, { once: true });
    child.once('spawn', () => { try { if (child.pid) started(child.pid); } catch { startupFailed = true; stop(); } });
    if (signal.aborted) stop();
    child.stdout.on('data', chunk => {
      buffered = (buffered + chunk.toString()).slice(-20000);
      let newline: number;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, newline); buffered = buffered.slice(newline + 1);
        try {
          const value = JSON.parse(line);
          if (typeof value.stage === 'string' && Number.isFinite(value.progress)) progress(value.stage, value.progress, { processedFrames: value.processedFrames, totalFrames: value.totalFrames });
          if (value.error === 'gpu_out_of_memory') error = '显存不足。请关闭其他占用显存的应用，或选择低显存模式重新处理';
          else if (value.error === 'cuda_not_available') error = '本机CUDA暂不可用，未调用云端备用';
          else if (value.error === 'checkpoint_checksum_mismatch') error = '模型校验失败，已停止加载';
          else if (value.error === 'not_enough_free_disk_space') error = '磁盘可用空间不足，已停止处理并保留原片；请先腾出空间再试';
        } catch { /* Upstream optional-xformers notices are not protocol messages. */ }
      }
    });
    child.stderr.resume();
    child.on('error', () => { signal.removeEventListener('abort', stop); reject(new Error('无法启动独立深度环境，请检查本机安装')); });
    child.on('close', code => {
      signal.removeEventListener('abort', stop);
      if (startupFailed) { reject(new Error('未能保存GPU任务进程记录，已停止本次处理')); return; }
      if (signal.aborted) { reject(new Error('本机深度任务已取消或超时')); return; }
      if (code !== 0) { reject(new Error(error)); return; }
      try { resolve(JSON.parse(fs.readFileSync(path.join(folder, 'result.json'), 'utf8'))); } catch { reject(new Error('模型未生成完整验收记录')); }
    });
  });
}
export function createLocalDepthService(deps: Dependencies = {}) {
  const root = path.resolve(deps.root || 'data/depth-jobs');
  const gpuRoot = path.resolve(deps.gpuRoot || root);
  const ready = deps.ready || readiness;
  const active = new Map<string, AbortController>();
  const input = deps.input || ((owner, id) => { const source = getVideoToolSource(owner, id); if (!source) throw new Error('原视频不存在或不属于此账号'); return { id: source.id, label: source.label, duration: source.duration, file: videoToolSourceFile(owner, id) }; });
  function directory(owner: string) { return path.join(root, createHash('sha256').update(owner).digest('hex')); }
  function file(owner: string, id: string) { if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('深度任务编号无效'); return path.join(directory(owner), `${id}.json`); }
  function outputDir(owner: string, id: string) { file(owner, id); return path.join(directory(owner), id); }
  function read(owner: string, id: string): PrivateJob | undefined {
    try { const data = JSON.parse(fs.readFileSync(file(owner, id), 'utf8')); if (data.id !== id) throw new Error(); return data; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new Error('深度任务记录不可读取，未覆盖原文件'); }
  }
  function write(owner: string, data: PrivateJob) {
    fs.mkdirSync(directory(owner), { recursive: true }); const destination = file(owner, data.id), temporary = `${destination}.${randomUUID()}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(data)); fs.renameSync(temporary, destination);
  }
  function patch(owner: string, id: string, values: Partial<PrivateJob>) { const job = read(owner, id); if (!job) throw new Error('任务记录缺失'); const next = { ...job, ...values, updatedAt: new Date().toISOString() }; write(owner, next); return next; }
  function publicJob(owner: string, job: PrivateJob): DepthJob {
    const { controllerPid: _private, workerPid: _worker, ...result } = job;
    if (result.status === 'completed') {
      const folder = outputDir(owner, job.id);
      if (fs.existsSync(path.join(folder, 'depth.mp4')) && fs.existsSync(path.join(folder, 'depth.npz'))) { result.videoUrl = `/api/depth/jobs/${job.id}/file`; result.rawUrl = `/api/depth/jobs/${job.id}/raw`; }
      else result.error = '深度结果文件缺失，原视频仍保留';
    }
    return result;
  }
  function get(owner: string, id: string) {
    let job = read(owner, id); if (!job) return;
    if (['queued', 'running'].includes(job.status) && !active.has(id) && !alive(job.controllerPid) && !alive(job.workerPid)) job = patch(owner, id, { status: 'failed', stage: 'interrupted', error: '上次本机处理被关机或服务退出中断，可手动重试；不会自动占用GPU' });
    return publicJob(owner, job);
  }
  function claim(id: string) {
    fs.mkdirSync(gpuRoot, { recursive: true }); const lock = path.join(gpuRoot, '.gpu.lock');
    try { const saved = JSON.parse(fs.readFileSync(lock, 'utf8')); if (!Number.isInteger(saved.pid) || saved.pid <= 0 || typeof saved.token !== 'string') throw new Error('invalid lock'); if (alive(saved.pid) || alive(saved.workerPid)) throw new Error('GPU正在处理另一个本机深度任务，请完成或取消后再试'); fs.unlinkSync(lock); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { if ((error as Error).message.includes('GPU正在')) throw error; throw new Error('GPU任务锁不可读取，未覆盖原锁'); } }
    const lease: { pid: number; id: string; token: string; workerPid?: number } = { pid: process.pid, id, token: randomUUID() };
    fs.writeFileSync(lock, JSON.stringify(lease), { flag: 'wx' });
    return {
      started(pid: number) {
        if (JSON.parse(fs.readFileSync(lock, 'utf8')).token !== lease.token) throw new Error('GPU租约已变更');
        lease.workerPid = pid; fs.writeFileSync(lock, JSON.stringify(lease));
      },
      release() { try { if (JSON.parse(fs.readFileSync(lock, 'utf8')).token === lease.token) fs.unlinkSync(lock); } catch { /* Never remove a replacement lock. */ } },
    };
  }
  async function execute(owner: string, job: PrivateJob, source: Input, lease: ReturnType<typeof claim>) {
    const controller = new AbortController(); active.set(job.id, controller);
    const timeout = setTimeout(() => controller.abort(), 10 * 60000);
    try {
      const folder = outputDir(owner, job.id); fs.mkdirSync(folder, { recursive: true });
      patch(owner, job.id, { status: 'running', stage: 'loading' });
      const result = await (deps.runner || runPython)(source, folder, job.preset, (stage, progress, frames) => {
        if (controller.signal.aborted) return;
        const update: Partial<PrivateJob> = { stage: stage.slice(0, 40), progress: Math.min(98, Math.max(0, Math.round(progress))) };
        for (const key of ['processedFrames', 'totalFrames'] as const) if (Number.isInteger(frames?.[key]) && frames![key]! >= 0 && frames![key]! <= spec(job.preset).frames) update[key] = frames![key];
        patch(owner, job.id, update);
      }, controller.signal, pid => { lease.started(pid); patch(owner, job.id, { workerPid: pid }); });
      if (controller.signal.aborted) throw new Error('本机处理已取消或超时');
      const dimensions = [result.width, result.height], limits = spec(job.preset);
      if (result.modelSha256 !== limits.hash || !Number.isFinite(result.depthStd) || result.depthStd <= 0 || dimensions.some(value => !Number.isInteger(value) || value < 2 || value > limits.edge || value % 2 !== 0) || !Number.isFinite(result.fps) || result.fps <= 0 || result.fps > limits.fps || !Number.isInteger(result.frameCount) || result.frameCount < 1 || result.frameCount > limits.frames || !Number.isFinite(result.duration) || result.duration <= 0 || Math.abs(result.duration - source.duration) > 0.5 || Math.abs(result.frameCount / result.fps - result.duration) > 0.2) throw new Error('深度结果未通过参数校验');
      if (deps.validate) await deps.validate(path.join(folder, 'depth.mp4'), result);
      else { const meta = await probeVideoToolFile(path.join(folder, 'depth.mp4')); if (meta.width !== result.width || meta.height !== result.height || Math.abs(meta.duration - result.duration) > 0.2) throw new Error('深度视频尺寸或时长校验未通过'); }
      if (!fs.statSync(path.join(folder, 'depth.npz')).size) throw new Error('原始深度文件未保存');
      patch(owner, job.id, { status: 'completed', stage: 'completed', progress: 100, result, error: undefined });
    } catch (error) {
      patch(owner, job.id, { status: controller.signal.aborted ? 'cancelled' : 'failed', stage: 'stopped', error: error instanceof Error ? error.message : '本机深度处理未完成，原片保留' });
    } finally {
      // Only our worker scratch file, including after taskkill/OOM. Keep
      // original media, partial outputs and the durable task record intact.
      try { fs.rmSync(path.join(outputDir(owner, job.id), 'relative-depth.f16.tmp'), { force: true }); } catch { /* No recursive removal of job/user data. */ }
      clearTimeout(timeout); active.delete(job.id); lease.release();
    }
  }
  function submit(owner: string, sourceId: string, preset: DepthPreset) {
    if (!ready().ready) throw new Error('本机深度环境尚未通过自检，未提交任何云任务');
    if (!['quality', 'balanced', 'low-memory'].includes(preset)) throw new Error('请选择有效的本机深度模式');
    const config = ready(), option = config.presets?.find(item => item.id === preset);
    if ((config.presets && !option?.ready) || (!config.presets && preset === 'quality')) throw new Error('所选模型尚未通过独立GPU自检，原模型仍保留');
    const limits = spec(preset);
    const source = input(owner, sourceId); if (!Number.isFinite(source.duration) || source.duration <= 0 || source.duration > limits.maxSeconds) throw new Error(`当前模式最长${limits.maxSeconds}秒，请先截取所需片段`);
    const id = createHash('sha256').update(JSON.stringify([owner, sourceId, preset, limits.hash])).digest('hex').slice(0, 32);
    const existing = get(owner, id); if (existing) return existing;
    const lease = claim(id);
    try {
      const now = new Date().toISOString(); const job: PrivateJob = { id, sourceId, label: source.label, preset, status: 'queued', stage: 'queued', progress: 0, createdAt: now, updatedAt: now, controllerPid: process.pid };
      write(owner, job); void execute(owner, job, source, lease).catch(() => {}); return publicJob(owner, job);
    } catch (error) { lease.release(); throw error; }
  }
  function retry(owner: string, id: string) {
    const job = read(owner, id); if (!job) throw new Error('任务不存在');
    if (!['failed', 'cancelled'].includes(get(owner, id)!.status)) return get(owner, id)!;
    if (!ready().ready) throw new Error('本机环境尚未就绪');
    const config = ready(); if ((config.presets && !config.presets.find(item => item.id === job.preset)?.ready) || (!config.presets && job.preset === 'quality')) throw new Error('所选模型尚未通过独立GPU自检');
    const source = input(owner, job.sourceId); if (!Number.isFinite(source.duration) || source.duration <= 0 || source.duration > spec(job.preset).maxSeconds) throw new Error('原片超出当前模式时长限制');
    const lease = claim(id);
    try {
      const next = patch(owner, id, { status: 'queued', stage: 'queued', progress: 0, processedFrames: undefined, totalFrames: undefined, error: undefined, result: undefined, workerPid: undefined, controllerPid: process.pid });
      void execute(owner, next, source, lease).catch(() => {}); return publicJob(owner, next);
    } catch (error) { lease.release(); throw error; }
  }
  function cancel(owner: string, id: string) {
    const job = read(owner, id); if (!job) throw new Error('任务不存在');
    const controller = active.get(id); if (!controller && ['queued', 'running'].includes(job.status)) throw new Error('任务由另一个服务处理，请从原入口取消');
    controller?.abort(); return get(owner, id)!;
  }
  return { settings: ready, submit, get, retry, cancel,
    list: (owner: string, sourceId?: string) => !fs.existsSync(directory(owner)) ? [] : fs.readdirSync(directory(owner)).filter(name => /^[a-f0-9]{32}\.json$/.test(name)).map(name => get(owner, name.slice(0, -5))!).filter(job => !sourceId || job.sourceId === sourceId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    output: (owner: string, id: string, raw = false) => { const job = get(owner, id); if (!job || job.status !== 'completed') throw new Error('深度结果尚未完成或不属于此账号'); return path.join(outputDir(owner, id), raw ? 'depth.npz' : 'depth.mp4'); },
  };
}
export const localDepth = createLocalDepthService();
