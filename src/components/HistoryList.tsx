import type { HistoryEntry } from '../types/video';
import { taskStatusLabel } from '../services/video-api';

interface Props {
  items: HistoryEntry[];
  activeTaskId?: string;
  onSelect: (entry: HistoryEntry) => void;
}

export default function HistoryList({ items, activeTaskId, onSelect }: Props) {
  if (items.length === 0) {
    return (
      <div className="drawer-empty">
        <span>◷</span>
        <strong>还没有生成记录</strong>
        <p>提交任务后会立即保存任务 ID，刷新页面也能继续查询。</p>
      </div>
    );
  }
  return (
    <div className="history-list">
      {items.map((h) => (
        <button
          key={h.taskId}
          type="button"
          className={`history-item${h.taskId === activeTaskId ? ' active' : ''}`}
          onClick={() => onSelect(h)}
          title={h.videoUrl ? '点击回放' : '点击向上游刷新任务状态'}
        >
          <span className="history-item-top">
            <span className={`history-status ${h.queryUnavailable ? 'unknown' : h.status}`} title={h.queryError || undefined}>{h.queryUnavailable ? '查询暂不可用' : taskStatusLabel(h.status)}</span>
            <time className="history-time">{new Date(h.createdAt).toLocaleString('zh-CN')}</time>
          </span>
          <strong className="history-prompt">{h.prompt}</strong>
          <span className="history-item-bottom">
            <span className="history-model">{h.modelLabel}</span>
            <span className="history-task-id">{h.taskId}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
