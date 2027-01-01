import { useContext } from 'react';
import { VideoCatalogContext } from '../hooks/use-video-models';
import type { VideoModelInfo } from '../types/video';

export default function VideoCatalogRefresh({ models = [] }: { models: VideoModelInfo[] }) {
  const { loading, error, refresh } = useContext(VideoCatalogContext);
  const zh = models.filter(m => m.provider === 'zongheng');
  const count = zh.filter(m => m.configured).length;
  return <div className="video-catalog-status nodrag nopan" aria-live="polite">
    <span>{loading ? '正在读取模型目录…' : error || (count ? `纵横科技 · ${count} 个渠道可选` : '纵横目录暂未就绪，当前无可选渠道；请刷新模型重试')}</span>
    <button type="button" className="btn ghost small" disabled={loading} onClick={() => void refresh()}>{loading ? '刷新中…' : '刷新模型'}</button>
  </div>;
}
