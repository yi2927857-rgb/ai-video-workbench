import type { RunStatus } from '../hooks/use-video-task';
import type { VideoTaskInfo } from '../types/video';
import { taskStatusLabel } from '../services/video-api';
import VideoActions from './VideoActions';

interface Props {
  task: VideoTaskInfo | null;
  status: RunStatus;
  error: string | null;
  /** 创建任务请求的方舟 Request ID（技术支持定位用） */
  requestId?: string | null;
  onResume?: () => void;
  submissionPending?: boolean;
  onCheckSubmission?: () => void;
}

export default function VideoResult({ task, status, error, requestId, onResume, submissionPending = false, onCheckSubmission }: Props) {
  if (status === 'idle' && !task) {
    return (
      <div className="result-empty">
        <div className="result-empty-icon">🎬</div>
        <div>配置左侧参数后点击「生成视频」</div>
        <div className="result-empty-sub">结果将显示在这里，视频生成通常需要 1-5 分钟</div>
      </div>
    );
  }

  const videoUrl = task?.content?.localVideoUrl || task?.content?.videoUrlHd || task?.content?.videoUrl;

  return (
    <div className="result-area">
      {task && (
        <div className="task-meta">
          <span className={`task-status ${task.status}`}>{taskStatusLabel(task.status)}</span>
          <span className="task-id" title={task.id}>
            任务 ID：{task.id}
          </span>
          {(requestId || task.requestId) && (
            <span className="task-id" title="火山方舟 Request ID（可复制用于工单排查）">
              Request ID：{requestId || task.requestId}
            </span>
          )}
        </div>
      )}

      {status === 'succeeded' && videoUrl ? (
        <div className="video-wrap" data-video-surface>
          <video src={videoUrl} controls autoPlay loop playsInline />
          <div className="video-actions">
            <VideoActions taskId={task?.id} videoUrl={videoUrl} />
            <a className="btn" href={videoUrl} download target="_blank" rel="noreferrer">
              下载视频 ⬇
            </a>
            {task?.content?.videoUrlHd && (
              <a className="btn ghost" href={task.content.videoUrlHd} download target="_blank" rel="noreferrer">
                下载高清版
              </a>
            )}
            <button
              type="button"
              className="btn ghost"
              onClick={() => navigator.clipboard?.writeText(videoUrl)}
            >
              复制链接
            </button>
          </div>
          <div className="video-note">任务成功后服务器会自动保存本地副本；也可随时手动下载。</div>
        </div>
      ) : status === 'failed' ? (
        <div className="result-error">
          <div className="result-state-icon failed">!</div>
          <div className="error-title">生成没有完成</div>
          <div className="error-msg">{task?.error?.message || error || '未知错误'}</div>
          <div className="result-guidance">系统不会自动重新提交付费任务。请先核对错误和平台记录，再决定是否手动重试。</div>
        </div>
      ) : status === 'waiting' ? (
        <div className="result-error">
          <div className="result-state-icon running">◷</div>
          <div className="error-title">任务仍待确认</div>
          <div className="error-msg">{error || '查询暂时停止，但没有证据表明上游生成失败。'}</div>
          {task && <div className="task-id task-id-block">任务 ID：{task.id}</div>}
          <div className="result-guidance">不会自动重新提交生成请求。请继续查询原任务，避免重复扣费。</div>
          {submissionPending
            ? <button type="button" className="btn" onClick={onCheckSubmission}>核对原提交</button>
            : <button type="button" className="btn" onClick={onResume} disabled={!task?.id}>继续查询</button>}
        </div>
      ) : (
        <div className="result-loading">
          <div className="result-state-icon running"><span className="spinner big" /></div>
          <strong>
            {status === 'creating'
              ? '正在创建任务…'
              : '视频正在排队或生成中'}
          </strong>
          <div className="generation-steps" aria-label="生成进度">
            <span className="done">1<i />提交参数</span>
            <span className={status === 'polling' ? 'active' : ''}>2<i />生成视频</span>
            <span>3<i />自动保存</span>
          </div>
          <div className="enhancement-progress-track is-active" role="progressbar" aria-label="生成任务处理中（平台未提供百分比）"><span /></div>
          {error && <div className="result-guidance" role="status">{error}</div>}
          <div className="result-guidance">任务 ID 会自动保存。你可以继续浏览其他页面，稍后从“历史”中恢复查询。</div>
          {task && <div className="task-id task-id-block">{task.id}</div>}
        </div>
      )}
    </div>
  );
}
