import { Component, lazy, memo, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { EnhancementTarget } from '../utils/video-enhancement-source';
import type { FrameChoice, VideoToolMode, VideoToolOutput } from '../types/video-tools';
import { prepareVideoToolSource, processVideo } from '../services/video-tools-api';

const VideoEnhancementDialog = lazy(() => import('./VideoToolsDialog'));
class DialogBoundary extends Component<{ children: ReactNode; onClose: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="video-hd-backdrop"><section className="video-hd-dialog" role="alertdialog" aria-modal="true" aria-label="高清设置加载失败"><h2>高清设置暂时无法打开</h2><p>请保存当前编辑后刷新页面。打开设置不会自动提交付费任务。</p><button type="button" className="btn" autoFocus onClick={this.props.onClose}>关闭</button></section></div>;
  }
}

/** No fetching per video node: the enhancement UI mounts only on demand. */
export default memo(function VideoActions({ taskId, archiveId, videoUrl, label, className = 'btn ghost small', onAudioCreated }: EnhancementTarget & { className?: string; onAudioCreated?: (output: VideoToolOutput) => Promise<void> }) {
  const [selection, setSelection] = useState<{ target: EnhancementTarget; mode: VideoToolMode; time: number; frame?: FrameChoice } | null>(null);
  const [audioUrl, setAudioUrl] = useState('');
  const [audioError, setAudioError] = useState('');
  const [audioStage, setAudioStage] = useState<'idle' | 'preparing' | 'processing' | 'adding' | 'complete' | 'error'>('idle');
  const audioLock = useRef(false);
  const audioOperation = useRef(0);
  const extracting = audioStage === 'preparing' || audioStage === 'processing' || audioStage === 'adding';
  useEffect(() => {
    audioOperation.current++;
    audioLock.current = false;
    setAudioStage('idle'); setAudioUrl(''); setAudioError('');
    return () => { audioOperation.current++; };
  }, [taskId, archiveId, videoUrl]);
  const bar = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setSelection(null), []);
  const open = (mode: VideoToolMode, frame?: FrameChoice) => {
    const video = bar.current?.closest('[data-video-surface]')?.querySelector('video');
    video?.pause();
    bar.current?.querySelector('details')?.removeAttribute('open');
    setSelection({ target: { taskId, archiveId, videoUrl, label }, mode, time: video?.currentTime || 0, frame });
  };
  const extractAudio = async () => {
    if (audioLock.current) return;
    audioLock.current = true; const operation = ++audioOperation.current;
    setAudioStage('preparing'); setAudioError(''); setAudioUrl('');
    try {
      const source = await prepareVideoToolSource({ taskId, archiveId, videoUrl, label });
      if (audioOperation.current !== operation) return;
      setAudioStage('processing');
      const { output } = await processVideo(source.id, { kind: 'audio' });
      if (audioOperation.current !== operation) return;
      setAudioUrl(output.url);
      if (onAudioCreated) { setAudioStage('adding'); await onAudioCreated(output); }
      if (audioOperation.current === operation) setAudioStage('complete');
    } catch (error) {
      if (audioOperation.current === operation) { setAudioError(error instanceof Error ? error.message : '音频分离失败'); setAudioStage('error'); }
    } finally { if (audioOperation.current === operation) audioLock.current = false; }
  };
  return <div ref={bar} className="video-tools-actions nodrag nowheel" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <button type="button" className={`${className} video-hd-button`} title="火山高清超分；先估价，再确认费用" onClick={() => open('enhance')}>高清 / 超分</button>
    <button type="button" className={className} onClick={() => open('frames')}>逐帧拉片</button>
    <button type="button" className={className} onClick={() => open('clip')}>片段截取</button>
    <button type="button" className={className} onClick={() => open('crop')}>画面裁剪</button>
    <button type="button" className={className} onClick={() => open('depth')}>AI深度视频</button>
    <button type="button" className={className} disabled={extracting} onClick={() => void extractAudio()}>{extracting ? '正在分离音频…' : '分离音频'}</button>
    {extracting && <div className="audio-extraction-feedback" role="status" aria-live="polite"><strong>{audioStage === 'preparing' ? '正在准备原视频…' : audioStage === 'adding' ? '正在将音频加入画布…' : '正在分离音频…'}</strong><div className="enhancement-progress-track is-active" role="progressbar" aria-label="音频分离进行中，暂无法显示百分比"><span /></div><small>正在本机处理，暂无法显示具体百分比。</small></div>}
    {audioError && <span className="form-error audio-extraction-feedback" role="alert">{audioUrl ? '音频已分离，但加入画布失败：' : '分离失败：'}{audioError}</span>}
    {audioUrl && <div className="audio-extraction-feedback video-node-actions" role="status"><strong>{audioStage === 'complete' && onAudioCreated ? '音频分离完成，已加入画布' : '音频已分离'}</strong><audio controls preload="none" src={audioUrl} /><a href={audioUrl} download={`${label || '视频'}-音频.mp3`}>下载音频</a></div>}
    <details className="video-frame-menu"><summary>截帧 ▾</summary><div>{(['current', 'first', 'last'] as const).map(frame => <button type="button" key={frame} onClick={() => open('frames', frame)}>{frame === 'current' ? '截取当前帧' : frame === 'first' ? '截取首帧' : '截取尾帧'}</button>)}</div></details>
    {selection && createPortal(<DialogBoundary onClose={close}><Suspense fallback={<div className="video-hd-backdrop"><section className="video-hd-dialog" role="dialog" aria-modal="true" aria-label="正在打开高清设置"><p role="status">正在打开高清设置…</p><button type="button" className="btn" onClick={close}>取消</button></section></div>}>
      <VideoEnhancementDialog target={selection.target} initialMode={selection.mode} time={selection.time} initialFrame={selection.frame} onClose={close} />
    </Suspense></DialogBoundary>, document.body)}
  </div>;
});
