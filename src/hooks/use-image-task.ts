import { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateImageRequest, ImageTaskInfo } from '../types/image';
import { fetchImageTask, generateImage, ImageApiError } from '../services/image-api';
import { SubmissionPendingError } from '../services/generation-submission';

export type ImageRunStatus = 'idle' | 'creating' | 'polling' | 'archiving' | 'waiting' | 'succeeded' | 'failed';

const POLL_INTERVAL_MS = 3000;
const MAX_POLLS = 200; // 异步生图最长约 10 分钟

/** 生图任务状态管理：同步直接出图；异步提交任务后轮询。 */
export function useImageTask() {
  const [status, setStatus] = useState<ImageRunStatus>('idle');
  const [task, setTask] = useState<ImageTaskInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fallbackModelId, setFallbackModelId] = useState<string | null>(null);
  const [submissionPending, setSubmissionPending] = useState(false);
  const lastSubmissionRef = useRef<CreateImageRequest | null>(null);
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
          const info = await fetchImageTask(taskId);
          setTask((previous) => ({
            ...info,
            imageUrl: info.imageUrl || previous?.imageUrl,
            localImageUrl: info.localImageUrl || previous?.localImageUrl,
          }));
          if (info.status === 'succeeded') {
            if (info.archiveStatus === 'pending' || info.archiveStatus === 'saving') {
              setStatus('archiving');
              if (polls < MAX_POLLS) return;
              setStatus('waiting');
              setError('图片已生成，但本机归档仍未完成；后台会继续保存，请稍后再查看图片库');
              finished = true;
              stopPolling();
              return;
            }
            setStatus('succeeded');
            finished = true;
            stopPolling();
            return;
          }
          if (info.status === 'failed' || info.status === 'cancelled') {
            setStatus('failed');
            setError(info.error?.message || '生图任务失败，请重试');
            finished = true;
            stopPolling();
            return;
          }
          if (polls >= MAX_POLLS) {
            setStatus('waiting');
            setError('查询已持续约 10 分钟，任务没有被判定失败；本机服务会继续查询，可稍后继续刷新状态');
            finished = true;
            stopPolling();
          }
        } catch (e) {
          console.warn('[use-image-task] poll error:', e);
          if (polls >= MAX_POLLS) {
            setStatus('waiting');
            setError('暂时无法确认上游状态；任务没有被判定失败，本机服务会继续查询');
            finished = true;
            stopPolling();
          }
        }
      };
      await tick();
      if (finished || intervalRef.current) return;
      intervalRef.current = setInterval(tick, POLL_INTERVAL_MS);
    },
    [stopPolling],
  );

  const start = useCallback(
    async (body: CreateImageRequest) => {
      stopPolling();
      lastSubmissionRef.current = body;
      setSubmissionPending(false);
      setStatus('creating');
      setError(null);
      setFallbackModelId(null);
      setTask(null);
      try {
        const r = await generateImage(body);
        lastSubmissionRef.current = null;
        if (r.imageUrl) {
          const result: ImageTaskInfo = {
            id: r.id || r.taskId || '',
            status: 'succeeded',
            imageUrl: r.localImageUrl || r.imageUrl,
            localImageUrl: r.localImageUrl,
            archiveStatus: r.archiveStatus,
            model: r.model,
            modelLabel: r.modelLabel,
            prompt: r.prompt,
          };
          setTask(result);
          if (result.id && (r.archiveStatus === 'pending' || r.archiveStatus === 'saving')) {
            setStatus('archiving');
            await poll(result.id);
            return;
          }
          setStatus('succeeded');
          return;
        }
        if (r.taskId) {
          setStatus('polling');
          await poll(r.taskId);
          return;
        }
        throw new Error('生图接口未返回结果');
      } catch (e) {
        const pending = e instanceof SubmissionPendingError;
        setSubmissionPending(pending);
        if (!pending) lastSubmissionRef.current = null;
        setStatus(pending ? 'waiting' : 'failed');
        if (e instanceof ImageApiError && e.fallbackModelId) setFallbackModelId(e.fallbackModelId);
        setError(e instanceof Error ? e.message : '生图失败');
      }
    },
    [poll, stopPolling],
  );

  const retrySubmission = useCallback(() => {
    if (lastSubmissionRef.current) void start(lastSubmissionRef.current);
  }, [start]);

  const resume = useCallback(async (taskId: string) => {
    if (!taskId) return;
    stopPolling();
    setError(null);
    setStatus('polling');
    await poll(taskId);
  }, [poll, stopPolling]);

  const reset = useCallback(() => {
    stopPolling();
    setStatus('idle');
    setTask(null);
    setError(null);
    setFallbackModelId(null);
    setSubmissionPending(false);
    lastSubmissionRef.current = null;
  }, [stopPolling]);

  return { status, task, error, fallbackModelId, submissionPending, start, resume, retrySubmission, reset };
}
