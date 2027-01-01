import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import { fetchModels } from '../services/video-api';
import type { VideoModelInfo } from '../types/video';

export const VideoCatalogContext = createContext({ loading: false, error: '', refresh: async () => {} });

/** Catalog refreshes never create tasks or change the selected model. */
export function useVideoModels(userId?: string) {
  const [models, setModels] = useState<VideoModelInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<{ userId: string; controller: AbortController }>();
  const currentUser = useRef(userId);
  currentUser.current = userId;
  const refresh = useCallback(async () => {
    if (!userId || (active.current?.userId === userId)) return;
    const request = { userId, controller: new AbortController() };
    active.current = request;
    setLoading(true);
    setError('');
    const timeout = window.setTimeout(() => request.controller.abort(), 30_000);
    try {
      const list = await fetchModels(request.controller.signal);
      if (currentUser.current === userId && active.current === request) setModels(list);
    } catch (reason) {
      if (currentUser.current === userId && active.current === request) {
        setError(request.controller.signal.aborted ? '读取模型目录超时，请刷新模型重试' : reason instanceof Error ? reason.message : '读取模型目录失败');
      }
    } finally {
      window.clearTimeout(timeout);
      if (active.current === request) { active.current = undefined; setLoading(false); }
    }
  }, [userId]);
  useEffect(() => {
    setModels([]);
    setError('');
    setLoading(false);
    void refresh();
    return () => { active.current?.controller.abort(); active.current = undefined; };
  }, [refresh]);
  const incomplete = !!error;
  useEffect(() => {
    if (!userId || !incomplete || loading) return;
    const timer = window.setTimeout(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [userId, incomplete, loading, refresh]);
  return { models, loading, error, refresh };
}
