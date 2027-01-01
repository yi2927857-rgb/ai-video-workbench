import type { RunStatus } from '../hooks/use-video-task';

interface Props {
  status: RunStatus;
  disabled: boolean;
  onClick: () => void;
  submissionPending?: boolean;
  onCheckSubmission?: () => void;
}

const LABELS: Record<RunStatus, string> = {
  idle: '生成视频',
  creating: '正在创建任务…',
  polling: '生成中…',
  waiting: '等待任务确认',
  succeeded: '已完成',
  failed: '重试',
};

export default function GenerateButton({ status, disabled, onClick, submissionPending = false, onCheckSubmission }: Props) {
  const busy = status === 'creating' || status === 'polling';
  const checkingSubmission = status === 'waiting' && submissionPending;
  return (
    <button
      type="button"
      className="generate-btn"
      disabled={checkingSubmission ? false : disabled || busy || status === 'waiting'}
      onClick={checkingSubmission ? onCheckSubmission : onClick}
    >
      {busy && <span className="spinner" />}
      {checkingSubmission ? '核对原提交' : LABELS[status]}
    </button>
  );
}
