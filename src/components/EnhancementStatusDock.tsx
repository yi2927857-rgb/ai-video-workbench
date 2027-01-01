import { useCallback, useEffect, useState } from 'react';
import { fetchEnhancements } from '../services/enhancement-api';
import type { EnhancementJob } from '../types/enhancement';
import EnhancementProgress from './EnhancementProgress';

export const ENHANCEMENT_CHANGED = 'workbench:enhancement-changed';

export default function EnhancementStatusDock() {
  const [jobs, setJobs] = useState<EnhancementJob[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    void fetchEnhancements().then(result => { setJobs(result.jobs); setError(''); })
      .catch(() => setError('状态暂时无法刷新，稍后自动重试'));
  }, []);
  useEffect(() => {
    reload();
    const timer = window.setInterval(() => { if (!document.hidden) reload(); }, 10000);
    const visible = () => { if (!document.hidden) reload(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener(ENHANCEMENT_CHANGED, reload);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); window.removeEventListener(ENHANCEMENT_CHANGED, reload); };
  }, [reload]);
  const active = jobs.filter(job => job.status !== 'failed' && !(job.status === 'completed' && job.archiveStatus === 'ready'));
  const recent = jobs.find(job => Date.now() - Date.parse(job.updatedAt) < 24 * 60 * 60 * 1000);
  const latest = active[0] || recent;
  if (!latest && !error) return null;
  return <aside className={`enhancement-status-dock ${collapsed ? 'is-collapsed' : ''}`} aria-label="视频超分任务状态">
    <div className="enhancement-dock-head"><strong>高清超分 · {active.length ? `${active.length} 条待完成` : error ? '状态暂不可用' : '最近任务'}</strong><button type="button" onClick={() => setCollapsed(value => !value)} aria-label={collapsed ? '展开超分状态' : '收起超分状态'}>{collapsed ? '展开' : '收起'}</button></div>
    {!collapsed && <>{latest && <><p>{latest.sourceLabel} → {latest.resolution.toUpperCase()}</p><EnhancementProgress job={latest} compact />{latest.localUrl && <a className="btn small" href={latest.localUrl} download={`高清-${latest.resolution}-${latest.id}.mp4`}>下载已保存的高清版</a>}</>}{recent && latest?.id !== recent.id && recent.localUrl && <a className="btn small" href={recent.localUrl} download={`高清-${recent.resolution}-${recent.id}.mp4`}>下载最近完成的高清版</a>}{error && <small role="alert">{error}。任务不会因此重新提交。<button type="button" onClick={reload}>重试查询</button></small>}<small>任务记录会保留；刷新页面后继续显示。{active.length > 1 ? `另有 ${active.length - 1} 条待完成，可在原视频的「高清／超分」查看。` : ''}</small></>}
  </aside>;
}
