import { memberPriceText, useMemberPrice } from '../utils/price-display';
import { useEffect, useRef, useState } from 'react';
import { fetchEnhancementSettings, fetchEnhancements, quoteEnhancement, refreshEnhancement, saveEnhancementKey, submitEnhancement, type EnhancementQuote } from '../services/enhancement-api';
import { ENHANCEMENT_RATES, type EnhancementJob, type EnhancementResolution, type EnhancementSettings, type EnhancementTier } from '../types/enhancement';
import type { ArchivedVideo } from '../services/media-api';
import EnhancementProgress from './EnhancementProgress';
import { ENHANCEMENT_CHANGED } from './EnhancementStatusDock';

const labels = { fast: '火山极速版 · 轻量超分', generative: '火山大模型版 · 细节增强' };
const statuses = { preparing: '正在准备原片', submitting: '正在提交增强', processing: '增强处理中', unknown: '提交结果待确认', completed: '增强已完成', failed: '增强未成功' };
export default function VideoEnhancement({ videos, sourceArchiveId }: { videos: ArchivedVideo[]; sourceArchiveId?: string }) {
  const member = useMemberPrice();
  const [settings, setSettings] = useState<EnhancementSettings | null>(null);
  const [jobs, setJobs] = useState<EnhancementJob[]>([]);
  const [selectedSource, setSourceId] = useState('');
  const sourceId = sourceArchiveId || selectedSource;
  const [tier, setTier] = useState<EnhancementTier>('fast');
  const [resolution, setResolution] = useState<EnhancementResolution>('1080p');
  const [quote, setQuote] = useState<(EnhancementQuote & { sourceId: string }) | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [quoteRetry, setQuoteRetry] = useState(0);
  const actionLock = useRef(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const ready = videos.filter(v => v.status === 'ready' && v.localUrl);
  const sourceReady = ready.some(video => video.id === sourceId);
  const existing = jobs.find(job => job.sourceArchiveId === sourceId && job.tier === tier && job.resolution === resolution);
  const shownJobs = sourceArchiveId ? jobs.filter(job => job.sourceArchiveId === sourceArchiveId) : jobs;
  const currentJob = shownJobs.find(job => job.status !== 'failed' && !(job.status === 'completed' && job.archiveStatus === 'ready')) || shownJobs[0];
  const currentQuote = quote?.sourceId === sourceId && quote.tier === tier && quote.resolution === resolution ? quote : null;
  const insufficient = currentQuote && settings?.walletBalance !== undefined && settings.walletBalance < currentQuote.estimatedCny;
  const load = async () => {
    const [config, tasks] = await Promise.all([fetchEnhancementSettings(), fetchEnhancements()]);
    setSettings(config); setJobs(tasks.jobs);
  };
  useEffect(() => {
    void load().catch(e => setError(e.message));
    const timer = window.setInterval(() => { if (!document.hidden) void load().catch(e => setError(e.message)); }, 10000);
    const visible = () => { if (!document.hidden) void load().catch(e => setError(e.message)); };
    document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setQuote(null); setQuoteError(''); setQuoting(false);
    if (!sourceReady || !settings?.canSubmit || existing) return;
    setQuoting(true);
    const timer = window.setTimeout(() => {
      void quoteEnhancement(sourceId, tier, resolution).then(result => { if (!cancelled) setQuote({ ...result, sourceId }); })
        .catch(reason => { if (!cancelled) setQuoteError(reason instanceof Error ? reason.message : '估价失败'); })
        .finally(() => { if (!cancelled) setQuoting(false); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [sourceId, tier, resolution, sourceReady, settings?.canSubmit, existing?.id, quoteRetry]);
  async function act(action: () => Promise<unknown>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true); setError('');
    try { await action(); await load(); window.dispatchEvent(new Event(ENHANCEMENT_CHANGED)); } catch (e) { setError(e instanceof Error ? e.message : '操作未完成'); }
    finally { actionLock.current = false; setBusy(false); }
  }
  return <section className="enhancement-panel" aria-label="视频超分与画质增强">
    {!sourceArchiveId && <h3>视频超分 / 画质增强</h3>}
    <p>从本地成片提升清晰度，原片保留。增强文件与任务会长期保存在本机。</p>
    {submitting && <div className="enhancement-progress" role="status" aria-live="polite"><strong>正在创建超分任务，请勿重复点击或关闭页面…</strong><div className="enhancement-progress-track is-active" role="progressbar" aria-label="正在提交超分任务"><span /></div><small>提交结果返回后会出现任务编号；如果网络中断，请先查看原任务，避免重复付费。</small></div>}
    {!submitting && currentJob && <div className="enhancement-current"><EnhancementProgress job={currentJob} />{currentJob.localUrl && <a className="btn small" href={currentJob.localUrl} download={`高清-${currentJob.resolution}-${currentJob.id}.mp4`}>下载已保存的高清版</a>}</div>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {settings && !settings.canSubmit && <p>管理员尚未开启个人额度超分。</p>}
    {settings?.walletBalance !== undefined && <p>你的可用额度：{memberPriceText(`¥${settings.walletBalance.toFixed(4)}`, member)}。提交前预扣，明确失败才退回，结果不明时不自动重发。</p>}
    {settings?.canConfigure && !sourceArchiveId && <details open={!settings.configured}><summary>{settings.configured ? 'MediaKit 已配置 · 更换专用 Key' : '配置火山 MediaKit 专用 Key'}</summary><form onSubmit={event => { event.preventDefault(); void act(async () => { await saveEnhancementKey(keyDraft.trim()); setKeyDraft(''); }); }}>
      <label>MediaKit API Key<input type="password" value={keyDraft} onChange={event => setKeyDraft(event.target.value)} autoComplete="off" placeholder="只保存到本机服务端" /></label>
      <button className="btn small" type="submit" disabled={busy || !keyDraft.trim()}>保存 Key</button>
    </form></details>}
    {settings?.canSubmit && <div className="enhancement-form">
      {!sourceArchiveId && <label>选择原片<select value={sourceId} disabled={busy} onChange={event => setSourceId(event.target.value)}><option value="">选择一个已保存的视频</option>{ready.map(video => <option key={video.id} value={video.id}>{video.modelLabel || '历史视频'} · {video.durationSeconds || '?'}s · {new Date(video.createdAt).toLocaleString('zh-CN')}</option>)}</select></label>}
      <label>增强模型<select value={tier} disabled={busy} onChange={event => setTier(event.target.value as EnhancementTier)}><option value="fast">{labels.fast} · 价格优先</option><option value="generative">{labels.generative} · 较慢</option></select></label>
      <fieldset className="enhancement-resolution"><legend>目标清晰度 · 保留原画面比例</legend>{(['720p', '1080p', '2k', '4k'] as const).map(r => <button type="button" key={r} disabled={busy} aria-pressed={resolution === r} className={`btn ghost small${resolution === r ? ' selected' : ''}`} onClick={() => setResolution(r)}>{r.toUpperCase()}</button>)}</fieldset>
      <p>约 {memberPriceText(`¥${(ENHANCEMENT_RATES[tier][resolution] / 60).toFixed(4)}/秒`, member)}。费用由火山余额承担；TOS 原片存储与流量可能另计。相同原片与规格会复用已有任务。</p>
      {!settings.configured && <p className="form-error">需要先配置已开通服务的 MediaKit Key。</p>}
      {settings.configured && !settings.tosConfigured && <p className="form-error">本机输入素材存储尚未配置。</p>}
      {quoting && <p role="status">正在读取原片尺寸与时长、计算本次费用…</p>}
      {quoteError && <p className="form-error" role="alert">{quoteError}<button type="button" className="btn ghost small" onClick={() => setQuoteRetry(n => n + 1)}>重试估价</button></p>}
      {currentQuote && !existing && <div className="enhancement-quote" role="status"><strong>{currentQuote.width}×{currentQuote.height} · {currentQuote.duration.toFixed(2)}秒 → {currentQuote.resolution.toUpperCase()} / 30fps</strong><p>预计处理费 {memberPriceText(`¥${currentQuote.estimatedCny.toFixed(4)}`, member)}。按已保存公开单价估算，实际账单由火山结算；TOS可能另计。超分不保证恢复原片没有的细节。</p>{insufficient && <p className="form-error">个人额度不足，请联系管理员发放后再提交。</p>}<button type="button" className="btn primary small" disabled={busy || quoting || !!insufficient || !sourceReady || !settings.configured || !settings.tosConfigured} onClick={() => { const confirmed = currentQuote; setSubmitting(true); void act(async () => { try { const result = await submitEnhancement(confirmed.sourceId, confirmed.tier, confirmed.resolution, confirmed.estimatedCny); setJobs(rows => [result.job, ...rows.filter(job => job.id !== result.job.id)]); setQuote(null); window.dispatchEvent(new Event(ENHANCEMENT_CHANGED)); } finally { setSubmitting(false); } }); }}>{busy ? '正在提交，请勿重复点击…' : '确认费用并开始超分'}</button></div>}
      {existing && <p role="status">此原片与规格已有任务，下方可查看原任务，不会重新提交或重复扣费。</p>}
    </div>}
    {shownJobs.length > 0 && <div className="enhancement-jobs"><h4>{sourceArchiveId ? '这条视频的高清版本' : '增强任务'} · {shownJobs.length}</h4>{shownJobs.map(job => <article key={job.id} className="archive-card">
      <div className="archive-card-top"><strong>{statuses[job.status]}</strong><time>{new Date(job.createdAt).toLocaleString('zh-CN')}</time></div>
      <p>{job.sourceLabel} → {labels[job.tier]} · {job.resolution.toUpperCase()} / {job.fps}fps</p>
      <small>原任务：{job.sourceTaskId}</small><small>增强任务：{job.providerTaskId || job.id}</small>
      <p>预计 {memberPriceText(`¥${job.estimatedCny.toFixed(4)}`, member)}{job.calculatedCny !== undefined ? memberPriceText(` · 按实际时长推算 ¥${job.calculatedCny.toFixed(4)}（非已确认账单）`, member) : ''}</p>
      <EnhancementProgress job={job} compact />
      {job.error && <div className="form-error">{job.error}</div>}
      {job.status === 'completed' && <p>{job.archiveStatus === 'ready' ? '已保存增强成片' : job.archiveStatus === 'failed' ? '成片保存未完成' : '正在保存增强成片…'}</p>}
      {job.localUrl && <><video className="archive-preview" controls preload="none" playsInline src={job.localUrl} /><a className="btn small" href={job.localUrl} download={`高清-${job.resolution}-${job.id}.mp4`}>下载 {job.resolution.toUpperCase()} 高清版</a></>}
      <button className="btn ghost small" disabled={busy} onClick={() => void act(() => refreshEnhancement(job.id, job.status === 'completed'))}>{job.archiveStatus === 'failed' ? '重试保存原结果' : '刷新原任务'}</button>
    </article>)}</div>}
  </section>;
}
