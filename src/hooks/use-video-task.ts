import { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateVideoTaskRequest, VideoTaskInfo } from '../types/video';
import { createVideoTask, fetchVideoTask } from '../services/video-api';
import { SubmissionPendingError } from '../services/generation-submission';

export type RunStatus = 'idle' | 'creating' | 'polling' | 'waiting' | 'succeeded' | 'failed';

const POLL_INTERVAL_MS = 4000;
const MAX_POLLS = 900; // 最长约 60 分钟；长任务继续后台查询，不再 10 分钟误判失败

/**
 * 视频任务状态管理：创建任务 → 轮询状态 → succeeded / failed
 */
export function useVideoTask() {
  const [status, setStatus] = useState<RunStatus>('idle');
  const [task, setTask] = useState<VideoTaskInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 创建任务请求的方舟 Request ID（技术支持定位用） */
  const [requestId, setRequestId] = useState<string | null>(null);
  const [submissionPending, setSubmissionPending] = useState(false);
  const lastSubmissionRef = useRef<CreateVideoTaskRequest | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const poll = useCallback(
    async (taskId: string) => {
      let polls = 0;
      let finished = false;
      const tick = async () => {
        polls += 1;
        try {
          const info = await fetchVideoTask(taskId);
          setTask(info);
          setError(null);
          if (info.status === 'succeeded') {
            setStatus('succeeded');
            finished = true;
            stopPolling();
            return;
          }
          if (info.status === 'failed' || info.status === 'cancelled') {
            setStatus('failed');
            setError(info.error?.message || '任务失败，请重试');
            finished = true;
            stopPolling();
            return;
          }
          if (polls >= MAX_POLLS) {
            setStatus('waiting');
            setError('查询已持续约 60 分钟，不能据此判定生成失败；任务 ID 已保留，可继续查询');
            finished = true;
            stopPolling();
          }
        } catch (e) {
          // 单次轮询失败不中断，继续尝试（例如网络抖动）
          console.warn('[use-video-task] poll error:', e);
          setError('暂时查不到任务状态，系统会继续查询；请勿重复提交。');
          if (polls >= MAX_POLLS) {
            setStatus('waiting');
            setError('暂时无法确认上游状态；任务没有被判定失败，任务 ID 已保留，可继续查询');
            finished = true;
            stopPolling();
          }
        }
      };
      await tick();
      if (finished || intervalRef.current) return; // 完成态不应遗留轮询定时器
      intervalRef.current = setInterval(tick, POLL_INTERVAL_MS);
    },
    [stopPolling],
  );

  const resume = useCallback(async (taskId: string) => {
    if (!taskId) return;
    stopPolling();
    setError(null);
    setStatus('polling');
    await poll(taskId);
  }, [poll, stopPolling]);

  const start = useCallback(
    async (body: CreateVideoTaskRequest) => {
      stopPolling();
      lastSubmissionRef.current = body;
      setSubmissionPending(false);
      setStatus('creating');
      setError(null);
      setTask(null);
      setRequestId(null);
      try {
        const { taskId, requestId: rid } = await createVideoTask(body);
        lastSubmissionRef.current = null;
        if (rid) setRequestId(rid);
        setTask({ id: taskId, status: 'queued', requestId: rid || undefined });
        setStatus('polling');
        await poll(taskId);
      } catch (e) {
        const pending = e instanceof SubmissionPendingError;
        setSubmissionPending(pending);
        if (!pending) lastSubmissionRef.current = null;
        setStatus(pending ? 'waiting' : 'failed');
        setError(e instanceof Error ? e.message : '创建任务失败');
      }
    },
    [poll, stopPolling],
  );

  const retrySubmission = useCallback(() => {
    if (lastSubmissionRef.current) void start(lastSubmissionRef.current);
  }, [start]);

  const reset = useCallback(() => {
    stopPolling();
    setStatus('idle');
    setTask(null);
    setError(null);
    setRequestId(null);
    setSubmissionPending(false);
    lastSubmissionRef.current = null;
  }, [stopPolling]);

  return { status, task, error, requestId, submissionPending, start, resume, retrySubmission, reset };
}
