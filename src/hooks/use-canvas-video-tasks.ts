import { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateVideoTaskRequest, HistoryEntry, VideoTaskInfo } from '../types/video';
import { createVideoTask, fetchVideoTask } from '../services/video-api';
import { SubmissionPendingError } from '../services/generation-submission';
import type { RunStatus } from './use-video-task';

export interface CanvasVideoRun {
  runId: string;
  projectId: string;
  nodeId: string;
  prompt: string;
  status: RunStatus;
  task: VideoTaskInfo | null;
  error: string | null;
  submissionPending: boolean;
  cooldownUntil: number;
  onCheckSubmission?: () => void;
}

/** Canvas runs remain independent even when the same node starts a later task. */
export function useCanvasVideoTasks(onHistory: (entry: HistoryEntry) => void, ownerId?: string) {
  const [runs, setRuns] = useState<CanvasVideoRun[]>([]);
  const runsRef = useRef<CanvasVideoRun[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const mounted = useRef(true);
  const scopeVersion = useRef(0);
  const historyRef = useRef(onHistory);
  historyRef.current = onHistory;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; for (const timer of timers.current) clearTimeout(timer); timers.current.clear(); }; }, []);
  useEffect(() => {
    scopeVersion.current++;
    for (const timer of timers.current) clearTimeout(timer);
    timers.current.clear();
    runsRef.current = [];
    setRuns([]);
  }, [ownerId]);

  const update = useCallback((id: string, patch: Partial<CanvasVideoRun>) => {
    runsRef.current = runsRef.current.map((run) => run.runId === id ? { ...run, ...patch } : run);
    if (mounted.current) setRuns([...runsRef.current]);
  }, []);

  const start = useCallback((body: CreateVideoTaskRequest, nodeId: string, projectId: string, projectName: string, modelLabel: string) => {
    const last = runsRef.current.find((run) => run.projectId === projectId && run.nodeId === nodeId);
    if (last && (Date.now() < last.cooldownUntil || last.status === 'creating' || (last.status === 'waiting' && !last.task))) return;
    const createdAt = Date.now();
    const version = scopeVersion.current;
    const active = () => mounted.current && version === scopeVersion.current;
    const runId = globalThis.crypto?.randomUUID?.() || `canvas-${createdAt}-${Math.random().toString(36).slice(2)}`;
    const payload = { ...body, projectId, projectName, nodeId };
    const record = (task: VideoTaskInfo) => historyRef.current({
      taskId: task.id, modelId: payload.model, modelLabel, mode: payload.mode, prompt: payload.prompt,
      status: task.status, error: task.error?.message, requestId: task.requestId,
      videoUrl: task.content?.localVideoUrl || task.content?.videoUrlHd || task.content?.videoUrl,
      coverUrl: task.content?.coverUrl, createdAt, updatedAt: Date.now(), projectId, projectName, nodeId,
      ratio: payload.parameters.ratio, resolution: payload.parameters.resolution, durationSeconds: payload.parameters.duration,
    });
    const poll = async (taskId: string, count = 0): Promise<void> => {
      if (!active()) return;
      try {
        const task = await fetchVideoTask(taskId);
        if (!active()) return;
        record(task);
        if (task.status === 'succeeded') { update(runId, { task, status: 'succeeded', error: null }); return; }
        if (task.status === 'failed' || task.status === 'cancelled') { update(runId, { task, status: 'failed', error: task.error?.message || '任务失败' }); return; }
        update(runId, { task, status: 'polling', error: null });
      } catch { if (!active()) return; update(runId, { error: '暂时无法查询任务，后台会继续尝试。' }); }
      if (count >= 900) { update(runId, { status: 'waiting', error: '查询暂时中断，请在任务中心继续查询。' }); return; }
      if (!active()) return;
      const timer = setTimeout(() => { timers.current.delete(timer); void poll(taskId, count + 1); }, 4000);
      timers.current.add(timer);
    };
    const submit = async () => {
      update(runId, { status: 'creating', error: null, submissionPending: false });
      try {
        const result = await createVideoTask(payload);
        if (!active()) return;
        const task: VideoTaskInfo = { id: result.taskId, status: 'queued', requestId: result.requestId };
        record(task); update(runId, { task, status: 'polling', error: null });
        void poll(task.id);
      } catch (error) {
        if (!active()) return;
        const pending = error instanceof SubmissionPendingError;
        update(runId, { status: pending ? 'waiting' : 'failed', submissionPending: pending, error: error instanceof Error ? error.message : '创建任务失败' });
      }
    };
    const run: CanvasVideoRun = { runId, projectId, nodeId, prompt: body.prompt, status: 'creating', task: null, error: null, submissionPending: false, cooldownUntil: createdAt + 10_000, onCheckSubmission: () => { if (runsRef.current.find((item) => item.runId === runId)?.status === 'waiting') void submit(); } };
    runsRef.current = [run, ...runsRef.current];
    setRuns([...runsRef.current]);
    void submit();
  }, [update]);
  return { runs, start };
}
