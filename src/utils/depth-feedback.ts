import type { DepthFeedback, DepthJob, DepthPresetInfo } from '../types/depth';
export const depthStages: Record<string, string> = { queued: '任务已创建，等待开始', validating: '正在启动环境并校验模型', preparing: '正在读取原片', loading: '正在加载本机模型', processing: '正在逐帧计算深度', exporting: '正在编码视频并保存深度文件', completed: '深度视频已保存', stopped: '处理已停止', interrupted: '上次处理被中断' };
export function describeDepth({ job, busy, error, selected, duration, loading, canSubmit }: { job?: DepthJob; busy: boolean; error: string; selected: DepthPresetInfo; duration: number; loading: boolean; canSubmit: boolean }): DepthFeedback {
  // Existing backend work stays visible even if a later refresh fails.
  if (job && ['queued', 'running'].includes(job.status)) {
    const frames = Number.isInteger(job.processedFrames) && Number.isInteger(job.totalFrames) ? `已处理 ${job.processedFrames} / 约 ${job.totalFrames} 帧。` : '';
    return { kind: 'busy', title: depthStages[job.stage] || '本机处理中', detail: `${frames}任务已在本机运行，关闭面板不会取消；不要重复提交。${error ? ` 状态暂时读取失败：${error}` : ''}`, progress: Math.max(0, Math.min(99, job.progress)) };
  }
  if (busy) return { kind: 'busy', title: '正在提交本机任务…', detail: '点击已收到，正在等待本机服务确认；不会调用付费API，请勿重复点击。' };
  if (job?.status === 'completed') return { kind: 'success', title: '深度处理完成，结果已保存在本机', detail: '下方可播放或下载；没有重新创建任务。', progress: 100 };
  if (error) return { kind: 'error', title: '本次操作未完成', detail: error };
  if (loading) return { kind: 'busy', title: '正在读取模型和任务状态…', detail: '尚未开始新的深度处理。' };
  if (job && ['failed', 'cancelled'].includes(job.status)) return { kind: job.status === 'failed' ? 'error' : 'blocked', title: job.status === 'failed' ? '深度处理未完成' : '深度处理已取消', detail: job.error || '原片保留，可在下方手动重试。' };
  if (!selected.ready || !canSubmit) return { kind: 'blocked', title: '尚未开始：当前模型或账号未就绪', detail: '请查看模型自检和账号提示，不会自动改用收费通道。' };
  if (!Number.isFinite(duration) || duration <= 0) return { kind: 'blocked', title: '尚未开始：原片时长无效', detail: '请重新读取原片。' };
  if (duration > selected.maxSeconds) return { kind: 'blocked', title: `尚未开始：原片 ${duration.toFixed(2)} 秒，当前模式最长 ${selected.maxSeconds} 秒`, detail: '按钮不可提交。请先用“片段截取”保存需要的部分，或选择支持更长片段的模式。' };
  return { kind: 'ready', title: `可以开始 · 原片 ${duration.toFixed(2)} 秒`, detail: `${selected.model} · 点击下方按钮后立即显示加载、逐帧处理和保存进度。` };
}
