import { useCallback, useEffect, useRef, useState } from 'react';
import { cancelDepth, fetchDepthJobs, fetchDepthSettings, retryDepth, submitDepth } from '../services/depth-api';
import type { DepthFeedback, DepthJob, DepthPreset, DepthSettings } from '../types/depth';
import type { VideoToolSource } from '../types/video-tools';
import { describeDepth, depthStages as stages } from '../utils/depth-feedback';

export default function LocalDepthPanel({ source, onFeedback }: { source: VideoToolSource; onFeedback?: (value: DepthFeedback | null) => void }) {
  const [settings, setSettings] = useState<DepthSettings | null>(null), [jobs, setJobs] = useState<DepthJob[]>([]);
  const [preset, setPreset] = useState<DepthPreset>('quality'), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(true), [clock, setClock] = useState(Date.now()), [pollError, setPollError] = useState('');
  const alive = useRef(false), lock = useRef(false), version = useRef(0);
  const currentSource = useRef(source.id); currentSource.current = source.id;
  const load = useCallback(async () => {
    const number = ++version.current;
    const [config, result] = await Promise.all([fetchDepthSettings(), fetchDepthJobs(source.id)]);
    if (alive.current && number === version.current) { setSettings(config); setJobs(result.jobs); setReading(false); setPollError(''); }
  }, [source.id]);
  useEffect(() => {
    alive.current = true; setReading(true); void load().catch(reason => { if (alive.current) { setPollError(reason.message); setReading(false); } });
    const interval = window.setInterval(() => { if (!document.hidden) void load().catch(reason => { if (alive.current) setPollError(reason.message); }); }, 1500);
    return () => { alive.current = false; version.current++; window.clearInterval(interval); };
  }, [load]);
  const options = settings?.presets || [
    { id: 'balanced' as const, label: '时序均衡 · 原Small', model: 'Video Depth Anything Small', ready: !!settings?.ready, maxSeconds: 60, sampleFps: 8, maxLongEdge: 640, inputSize: 294, temporalConditioning: true },
    { id: 'low-memory' as const, label: '低显存 · 原Small', model: 'Video Depth Anything Small', ready: !!settings?.ready, maxSeconds: 60, sampleFps: 8, maxLongEdge: 640, inputSize: 224, temporalConditioning: true },
  ];
  useEffect(() => { if (settings && !options.some(item => item.id === preset && item.ready)) { const first = options.find(item => item.ready); if (first) setPreset(first.id); } }, [settings, preset]);
  const selected = options.find(item => item.id === preset) || options[0];
  const active = jobs.some(job => ['queued', 'running'].includes(job.status));
  const existing = jobs.find(job => job.preset === preset);
  const currentJob = jobs.find(job => ['queued', 'running'].includes(job.status)) || existing;
  useEffect(() => { if (!active && !busy) return; setClock(Date.now()); const interval = window.setInterval(() => setClock(Date.now()), 1000); return () => window.clearInterval(interval); }, [active, busy]);
  const feedback = describeDepth({ job: currentJob, busy, error: error || pollError, selected, duration: source.duration, loading: reading, canSubmit: !!settings?.canSubmit });
  if (currentJob && ['queued', 'running'].includes(currentJob.status)) {
    const elapsed = Math.max(0, Math.floor((clock - Date.parse(currentJob.createdAt)) / 1000));
    const quiet = Math.max(0, Math.floor((clock - Date.parse(currentJob.updatedAt)) / 1000));
    feedback.detail = `已用时 ${elapsed} 秒。${feedback.detail}${quiet >= 30 ? ` 已有 ${quiet} 秒未收到新的处理进度，正在继续查询；不会自动重提。` : ''}`;
  }
  useEffect(() => { onFeedback?.(feedback); }, [onFeedback, feedback.kind, feedback.title, feedback.detail, feedback.progress]);
  useEffect(() => () => onFeedback?.(null), [onFeedback]);
  const durationInvalid = !Number.isFinite(source.duration) || source.duration <= 0 || source.duration > selected.maxSeconds;
  async function act(action: () => Promise<{ job: DepthJob }>) {
    if (lock.current) return; lock.current = true; setBusy(true); setError('');
    const forSource = source.id;
    try { const result = await action(); if (alive.current && currentSource.current === forSource) { setJobs(rows => [result.job, ...rows.filter(job => job.id !== result.job.id)]); await load(); } }
    catch (reason) { if (alive.current && currentSource.current === forSource) setError(reason instanceof Error ? reason.message : '本机处理未完成'); }
    finally { lock.current = false; if (alive.current && currentSource.current === forSource) setBusy(false); }
  }
  return <section className="local-depth-panel">
    <h3>本机AI深度视频 · 不调用付费API</h3>
    <p>白色较近、黑色较远。{selected.model} · 最长{selected.maxSeconds}秒 · 最高{selected.sampleFps}fps采样 · 输出长边≤{selected.maxLongEdge}px · 同时1个任务。</p>
    <details><summary>模型、输出与限制</summary><p>输出相对深度，不是距离测量、人物白模、动作骨架或自动换人／换背景。新Large模式重视单帧细节；原Small模式使用视频时序模型。降低采样帧率不是插帧，输出也不会把小尺寸原片放大冒充高清。原片和音轨不变，深度预览不带音轨。处理占用本机显卡、耗电和磁盘，结束后释放显存。</p></details>
    {error && <p className="form-error" role="alert">{error}<button type="button" className="btn ghost small" onClick={() => { setError(''); void load().catch(reason => setError(reason.message)); }}>重新读取</button></p>}
    {pollError && <p className="form-error" role="alert">{pollError} 正在定期重查，没有重新提交任务。</p>}
    {!settings && !error && !pollError && <p role="status">正在检查独立模型环境…</p>}
    {settings && !settings.ready && <p role="status">{settings.message || '模型未通过本机自检，暂不能处理。不会自动下载或转云端。'}</p>}
    {settings && !settings.canSubmit && <p>当前账号尚未开放本机深度处理。</p>}
    {settings?.gpu && <p>本机显卡：{settings.gpu}</p>}
    <label>处理模式<select value={preset} disabled={busy || active} onChange={event => setPreset(event.target.value as DepthPreset)}>{options.map(item => <option key={item.id} value={item.id} disabled={!item.ready}>{item.label} · {item.inputSize}px模型输入{!item.ready ? '（未就绪）' : ''}</option>)}</select></label>
    {preset === 'quality' && <p>新Large模型 · 细节优先。逐帧推理不等于视频时序约束，快速运动和遮挡仍可能闪烁；当前入口最长{selected.maxSeconds}秒。没有自动转付费API。</p>}
    {source.duration > selected.maxSeconds && <p className="form-error">当前模式最长{selected.maxSeconds}秒，请先用“片段截取”保存需要的部分，或改选原Small模式。</p>}
    <div className={`depth-feedback depth-feedback-${feedback.kind}`} role={onFeedback ? undefined : 'status'} aria-live={onFeedback ? 'off' : 'polite'}>
      <strong>{feedback.title}{feedback.progress !== undefined ? ` · ${feedback.progress}%` : ''}</strong>
      {feedback.kind === 'busy' && <progress aria-label="本机深度处理进度" max="100" value={feedback.progress} />}
      <p>{feedback.detail}</p>
    </div>
    {!existing && <button type="button" className="btn primary" disabled={reading || !settings?.ready || !settings.canSubmit || !selected.ready || busy || active || durationInvalid} title={feedback.detail} onClick={() => void act(() => submitDepth(source.id, preset))}>{busy ? '正在创建本机任务…' : source.duration > selected.maxSeconds ? `无法开始：当前模式最长${selected.maxSeconds}秒` : durationInvalid ? '无法开始：请重新读取原片' : '开始本机深度处理（无API费用）'}</button>}
    {jobs.map(job => <article className="archive-card" key={job.id}><strong>{job.status === 'failed' ? '深度处理未完成' : job.status === 'cancelled' ? '本机任务已取消' : stages[job.stage] || '本机处理中'}</strong><small>{job.preset === 'quality' ? 'DA3 Mono Large · 细节优先' : job.preset === 'balanced' ? '原Small · 时序均衡' : '原Small · 低显存'} · {new Date(job.createdAt).toLocaleString('zh-CN')}</small>
      {['queued', 'running'].includes(job.status) && <><progress aria-label="本机深度处理进度" max="100" value={job.progress} /><p>{job.progress}% · {stages[job.stage] || job.stage}</p><button type="button" className="btn ghost small" disabled={busy} onClick={() => void act(() => cancelDepth(job.id))}>取消本机处理</button></>}
      {job.error && <p className="form-error">{job.error}</p>}
      {job.result && <p>{job.result.width}×{job.result.height} · {job.result.fps}fps · {job.result.frameCount}帧 · 本机用时{job.result.elapsedSeconds.toFixed(1)}秒 · 峰值显存约{job.result.peakGpuMiB.toFixed(0)}MiB</p>}
      {job.videoUrl && <><video className="archive-preview" controls preload="none" playsInline src={job.videoUrl} /><div className="video-tools-actions"><a className="btn small" href={job.videoUrl} download={`depth-${job.id}.mp4`}>下载深度视频</a>{job.rawUrl && <a className="btn ghost small" href={job.rawUrl} download>下载原始相对深度NPZ</a>}</div></>}
      {['failed', 'cancelled'].includes(job.status) && <button type="button" className="btn ghost small" disabled={busy || active || !settings?.canSubmit || !settings.ready || !options.find(item => item.id === job.preset)?.ready} onClick={() => void act(() => retryDepth(job.id))}>重新处理此本机任务</button>}
    </article>)}
    <p className="task-center-muted">NPZ保存未归一化的float16相对深度与帧率，不能当作以米为单位的真实距离。MP4为统一亮度范围的8位可视化。</p>
  </section>;
}
