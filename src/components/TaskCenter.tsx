import { Component, lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './TaskCenter.css';
import type { TaskCenterLocateTarget } from '../types/tasks';

const TaskCenterDialog = lazy(() => import('./TaskCenterDialog'));

export interface TaskCenterOpenRequest { taskId: string; nonce: number }

class TaskCenterBoundary extends Component<{ children: ReactNode; onClose: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="task-center-backdrop"><div className="task-center-load-error" role="alertdialog" aria-modal="true" aria-label="任务中心加载失败"><h2>任务中心暂时无法打开</h2><p>请关闭此窗口，保存当前编辑后刷新页面再试。不会因此重新提交生成任务。</p><button type="button" className="btn ghost small" autoFocus onClick={this.props.onClose}>关闭</button></div></div>;
  }
}

export default function TaskCenter({ projectId, projectName, className = 'btn ghost small', beforeOpen, onLocateTask, openRequest }: {
  projectId?: string; projectName?: string; className?: string; beforeOpen?: () => void;
  onLocateTask?: (target: TaskCenterLocateTarget) => Promise<boolean> | boolean;
  openRequest?: TaskCenterOpenRequest | null;
}) {
  const [open, setOpen] = useState(false);
  const [activeRequest, setActiveRequest] = useState<TaskCenterOpenRequest | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!openRequest) return;
    setActiveRequest(openRequest);
    setOpen(true);
  }, [openRequest?.nonce]);
  return <>
    <button type="button" className={className} onClick={() => { beforeOpen?.(); setActiveRequest(null); setOpen(true); }}>任务中心</button>
    {open && createPortal(<TaskCenterBoundary onClose={close}><Suspense fallback={<div className="task-center-backdrop"><div className="task-center-load-error"><p role="status">正在打开任务中心…</p><button type="button" className="btn ghost small" onClick={close}>取消</button></div></div>}>
      <TaskCenterDialog key={activeRequest?.nonce || 'manual'} projectId={projectId} projectName={projectName} initialTaskId={activeRequest?.taskId} onLocateTask={onLocateTask} onClose={close} />
    </Suspense></TaskCenterBoundary>, document.body)}
  </>;
}
