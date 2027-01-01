import { useEffect, useState } from 'react';
import type { EnhancementJob } from '../types/enhancement';

const phases = {
  preparing: '准备原片',
  submitting: '提交到火山',
  processing: '火山正在处理',
  unknown: '等待确认上游状态',
  completed: '火山处理完成',
  failed: '处理失败',
} as const;

function elapsedSince(value: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(value)) / 1000));
  if (!Number.isFinite(seconds)) return '时间未知';
  return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
}

export default function EnhancementProgress({ job, compact = false }: { job: EnhancementJob; compact?: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (job.status === 'failed' || (job.status === 'completed' && job.archiveStatus === 'ready')) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [job.status, job.archiveStatus]);
  const ready = job.status === 'completed' && job.archiveStatus === 'ready';
  const failed = job.status === 'failed' || (job.status === 'completed' && job.archiveStatus === 'failed');
  const label = job.status === 'completed' && !ready ? job.archiveStatus === 'failed' ? '成片保存失败，可在原任务重试保存' : '火山已完成，正在保存到本机' : phases[job.status];
  return <div className={`enhancement-progress ${ready ? 'is-ready' : failed ? 'is-failed' : ''}`} role="status" aria-live="polite">
    <div className="enhancement-progress-heading"><strong>{label}</strong><span>{ready ? '已完成' : failed ? '未完成' : `已等待 ${elapsedSince(job.createdAt, now)}`}</span></div>
    <div className={`enhancement-progress-track ${ready ? 'is-complete' : failed ? 'is-stopped' : 'is-active'}`} role="progressbar" aria-label={`视频超分：${label}`} aria-valuemin={0} aria-valuemax={100} {...(ready ? { 'aria-valuenow': 100 } : {})}><span /></div>
    {!ready && !failed && <small>上游未提供真实百分比，此动画仅表示任务仍在查询，不能代表完成比例。最近本机更新：{new Date(job.updatedAt).toLocaleTimeString('zh-CN')}。</small>}
    {!compact && job.status === 'unknown' && <small>结果尚未确认，请等待查询原任务，不要再次提交。</small>}
  </div>;
}
