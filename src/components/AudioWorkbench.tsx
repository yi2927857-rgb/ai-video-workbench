import { useCallback, useEffect, useState } from 'react';

type AudioJob = { id: string; prompt: string; status: string; createdAt: string; upstreamId?: string; error?: string; audioUrl?: string };

export default function AudioWorkbench({ onBack }: { onBack: () => void }) {
  const [prompt, setPrompt] = useState('');
  const [jobs, setJobs] = useState<AudioJob[]>([]);
  const [configured, setConfigured] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    const response = await fetch('/api/audio-generation/jobs');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '读取音频任务失败');
    setJobs(data.jobs); setConfigured(data.configured);
  }, []);
  useEffect(() => { void load().catch(e => setError(e.message)); }, [load]);
  async function submit() {
    if (busy || !prompt.trim()) return;
    setBusy(true); setError('');
    const id = crypto.randomUUID();
    try {
      const response = await fetch('/api/audio-generation/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, prompt }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '提交失败');
      await load();
    } catch (e) { setError(`${e instanceof Error ? e.message : '连接中断'}。请先查看任务记录，避免重复提交。`); await load().catch(() => {}); }
    finally { setBusy(false); }
  }
  async function refresh(id: string) {
    setError('');
    try { const response = await fetch(`/api/audio-generation/jobs/${id}/refresh`, { method: 'POST' }); const data = await response.json(); if (!response.ok) throw new Error(data.error || '查询失败'); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : '查询失败'); }
  }
  return <main style={{ maxWidth: 900, margin: '30px auto', padding: 24 }}>
    <button className="btn ghost" onClick={onBack}>← 返回工作台</button>
    <h1>音频生成</h1>
    <p>豆包音频生成 1.0 · 支持文字描述配音和音效 · 费用以火山账单为准</p>
    <p>{configured ? 'MediaKit 凭证已配置，模型开通及跨服务授权状态需通过火山控制台确认。' : '请先在管理员设置中配置 MediaKit 凭证。'}</p>
    <textarea aria-label="音频描述" value={prompt} onChange={e => setPrompt(e.target.value)} maxLength={3000} rows={6} placeholder="描述你需要的声音、配音或音效" style={{ width: '100%' }} />
    <p><button className="btn primary" onClick={() => void submit()} disabled={busy || !configured || !prompt.trim()}>{busy ? '正在提交…' : '生成音频'}</button></p>
    {error && <p role="alert">{error}</p>}
    <h2>本机音频任务</h2>
    {jobs.length === 0 && <p>暂无音频任务</p>}
    {jobs.map(job => <section key={job.id} style={{ padding: '16px 0', borderBottom: '1px solid #454955' }}>
      <div>{job.prompt}</div><small>{new Date(job.createdAt).toLocaleString()} · {({ submitting: '提交中，若长时间未更新请核对上游', processing: '生成中', completed: '已保存', failed: '失败', uncertain: '结果待核实' } as Record<string, string>)[job.status] || job.status}</small>
      {job.upstreamId && <div>任务 ID：{job.upstreamId}</div>}
      {job.error && <p>{job.error}</p>}
      {job.status === 'processing' && <p><button className="btn ghost" onClick={() => void refresh(job.id)}>查询进度</button></p>}
      {job.audioUrl && <div><audio controls src={job.audioUrl} /><a href={job.audioUrl} download={`音频-${job.id}.mp3`}>下载音频</a></div>}
    </section>)}
  </main>;
}
