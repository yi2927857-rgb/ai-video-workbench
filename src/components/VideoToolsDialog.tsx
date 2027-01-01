import { useCallback, useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { fetchVideoToolOutputs, prepareVideoToolSource, processVideo } from '../services/video-tools-api';
import type { EnhancementTarget } from '../utils/video-enhancement-source';
import type { FrameChoice, VideoCrop, VideoToolMode, VideoToolOutput, VideoToolSource } from '../types/video-tools';
import VideoEnhancement from './VideoEnhancement';
import LocalDepthPanel from './LocalDepthPanel';
import type { DepthFeedback } from '../types/depth';

const modes = { enhance: '高清 / 超分', frames: '逐帧拉片', clip: '片段截取', crop: '画面裁剪', depth: 'AI深度视频' };
const clamp = (value: number) => Math.max(0, Math.min(1, value));
export default function VideoToolsDialog({ target, initialMode, time = 0, initialFrame, onClose }: { target: EnhancementTarget; initialMode: VideoToolMode; time?: number; initialFrame?: FrameChoice; onClose: () => void }) {
  const titleId = useId(), dialog = useRef<HTMLElement>(null), player = useRef<HTMLVideoElement>(null);
  const [source, setSource] = useState<VideoToolSource | null>(null), [mode, setMode] = useState(initialMode);
  const [error, setError] = useState(''), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [retry, setRetry] = useState(0);
  const [depthFeedback, setDepthFeedback] = useState<DepthFeedback | null>(null);
  const [cursor, setCursor] = useState(time), [start, setStart] = useState(0), [end, setEnd] = useState(0);
  const [crop, setCrop] = useState<VideoCrop>({ x: 0, y: 0, width: 1, height: 1 });
  const [outputs, setOutputs] = useState<VideoToolOutput[]>([]), [preview, setPreview] = useState<VideoToolOutput | null>(null);
  const lock = useRef(false), drag = useRef<{ x: number; y: number } | null>(null), initialCaptured = useRef(false), alive = useRef(false);
  useEffect(() => {
    let cancelled = false; alive.current = true; setLoading(true); setError('');
    void prepareVideoToolSource(target).then(async value => {
      if (cancelled) return; setSource(value); setEnd(value.duration);
      const rows = await fetchVideoToolOutputs(value.id); if (!cancelled) setOutputs(rows.outputs);
    }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : '原视频准备失败'); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; alive.current = false; };
  }, [target, retry]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    const root = document.getElementById('root'), wasInert = root?.inert;
    document.body.style.overflow = 'hidden'; if (root) root.inert = true; dialog.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      // Do not let Escape/Tab/Space/arrow keys edit the underlying canvas or
      // close an underlying task-center dialog while a tool owns focus.
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key !== 'Tab') return;
      const elements = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), video[controls], [tabindex="0"]') || [])].filter(element => element.getClientRects().length);
      const first = elements[0], last = elements.at(-1);
      if (!first) event.preventDefault();
      else if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); document.body.style.overflow = overflow; if (root) root.inert = wasInert || false; previous?.focus({ preventScroll: true }); };
  }, [onClose]);
  const operate = useCallback(async (operation: Parameters<typeof processVideo>[1]) => {
    if (!source || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { const { output } = await processVideo(source.id, operation); if (alive.current) { setPreview(output); setOutputs(rows => [output, ...rows.filter(row => row.id !== output.id)]); } }
    catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : '处理未完成，原片未改动'); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }, [source]);
  useEffect(() => {
    if (!source || !initialFrame || initialCaptured.current) return;
    initialCaptured.current = true; void operate({ kind: 'frame', frame: initialFrame, time });
  }, [source, initialFrame, operate, time]);
  const seek = (value: number) => {
    if (!source || !player.current) return;
    const next = Math.max(0, Math.min(value, Math.max(0, source.duration - 1 / source.fps)));
    player.current.pause(); player.current.currentTime = next; setCursor(next);
  };
  const preset = (ratio: number) => {
    if (!source) return;
    const original = source.width / source.height;
    const width = Math.min(1, ratio / original), height = Math.min(1, original / ratio);
    setCrop({ x: (1 - width) / 2, y: (1 - height) / 2, width, height });
  };
  const pointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect(); return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  };
  const frameControls = <div className="video-tools-actions">{(['current', 'first', 'last'] as const).map(frame => <button type="button" key={frame} className="btn ghost small" disabled={busy} onClick={() => void operate({ kind: 'frame', frame, time: player.current?.currentTime ?? cursor })}>{frame === 'current' ? '截取当前帧' : frame === 'first' ? '截取首帧' : '截取尾帧'}</button>)}</div>;
  const enhancementId = source?.enhancementSourceId || source?.id;
  return <div className="video-hd-backdrop nodrag nowheel" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialog} className="video-hd-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <header className="video-hd-header"><div><span>视频工具 · 原片保留</span><h2 id={titleId}>{modes[mode]}</h2><p>{target.label || source?.label || '当前视频'} · 生成和导入视频使用同一套工具</p></div><button type="button" className="drawer-close" aria-label="关闭视频工具" onClick={onClose}>×</button></header>
      <nav className="video-tool-tabs" aria-label="视频工具">{(Object.keys(modes) as VideoToolMode[]).map(value => <button type="button" key={value} aria-pressed={mode === value} disabled={busy} onClick={() => setMode(value)}>{modes[value]}</button>)}</nav>
      {mode === 'depth' && depthFeedback && <div className={`depth-feedback depth-status-strip depth-feedback-${depthFeedback.kind}`} role="status" aria-live="polite" data-testid="depth-status-strip">
        <strong>{depthFeedback.title}{depthFeedback.progress !== undefined ? ` · ${depthFeedback.progress}%` : ''}</strong>
        {depthFeedback.kind === 'busy' && <progress aria-label="本机深度总进度" max="100" value={depthFeedback.progress} />}
        <p>{depthFeedback.detail}</p>
      </div>}
      <div className="video-hd-body">
        {error && <div className="form-error" role="alert">{error}{!source && <><button type="button" className="btn ghost small" onClick={() => setRetry(n => n + 1)}>重新读取原片</button><a className="btn ghost small" href="http://127.0.0.1:3308/" target="_blank" rel="noreferrer">打开本机新版入口</a></>}</div>}
        {loading && <p role="status">正在准备本机原片，不调用付费生成…</p>}
        {source && <><p className="video-tool-meta">{source.width}×{source.height} · {source.duration.toFixed(2)}秒 · {source.fps.toFixed(2)}fps{source.variableFrameRate ? '（可变帧率，步进近似）' : ''}</p>
          {mode === 'enhance' && enhancementId && <VideoEnhancement sourceArchiveId={enhancementId} videos={[{ id: enhancementId, taskId: source.taskId, status: 'ready', localUrl: source.localUrl, createdAt: '', updatedAt: '' }]} />}
          <div className="video-tool-player" style={{ aspectRatio: `${source.width}/${source.height}`, width: `min(100%, ${380 * source.width / source.height}px)` }}><video ref={player} src={source.localUrl} controls playsInline preload="metadata" onLoadedMetadata={() => seek(time)} onTimeUpdate={event => setCursor(event.currentTarget.currentTime)} />
            {mode === 'crop' && <div className="video-crop-surface" aria-label="拖动选择裁剪区域" onPointerDown={event => { if (busy) return; event.currentTarget.setPointerCapture(event.pointerId); player.current?.pause(); drag.current = pointer(event); }} onPointerMove={event => { if (!drag.current) return; const point = pointer(event), origin = drag.current; setCrop({ x: Math.min(point.x, origin.x), y: Math.min(point.y, origin.y), width: Math.max(0.01, Math.abs(point.x - origin.x)), height: Math.max(0.01, Math.abs(point.y - origin.y)) }); }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}><div className="video-crop-selection" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }} /></div>}
          </div>
          {mode === 'depth' && <LocalDepthPanel source={source} onFeedback={setDepthFeedback} />}
          {mode === 'frames' && <section className="video-tool-options"><p>暂停后逐帧查看，可将需要的画面保存为PNG。没有自动镜头分析或付费AI拉片。</p><div className="video-tools-actions"><button type="button" className="btn ghost small" onClick={() => seek(cursor - 1 / source.fps)}>上一帧</button><button type="button" className="btn ghost small" onClick={() => seek(cursor + 1 / source.fps)}>下一帧</button><label>位置（秒）<input type="number" min="0" max={source.duration} step={1 / source.fps} value={Number(cursor.toFixed(4))} onChange={event => seek(Number(event.target.value))} /></label></div>{frameControls}</section>}
          {mode === 'clip' && <section className="video-tool-options"><p>保留选中时间段及原有音轨，另存MP4。会重新编码，不覆盖原片。</p><div className="video-tools-actions"><label>开始（秒）<input type="number" min="0" max={source.duration} step="0.01" value={start} disabled={busy} onChange={event => setStart(Number(event.target.value))} /></label><button type="button" className="btn ghost small" disabled={busy} onClick={() => setStart(Number(cursor.toFixed(3)))}>当前位置设为开始</button><label>结束（秒）<input type="number" min="0" max={source.duration} step="0.01" value={end} disabled={busy} onChange={event => setEnd(Number(event.target.value))} /></label><button type="button" className="btn ghost small" disabled={busy} onClick={() => setEnd(Number(cursor.toFixed(3)))}>当前位置设为结束</button></div><p>选中 {(end - start).toFixed(2)} 秒</p><button type="button" className="btn primary" disabled={busy || start < 0 || end > source.duration || end - start < 0.1} onClick={() => void operate({ kind: 'clip', start, end })}>{busy ? '本机正在截取…' : '截取并另存片段'}</button></section>}
          {mode === 'crop' && <section className="video-tool-options"><p>直接在画面上拖框；裁掉框外内容，保持原音轨，不是补边或拉伸。</p><div className="video-tools-actions">{[[16, 9], [9, 16], [1, 1], [4, 3]].map(([w, h]) => <button type="button" className="btn ghost small" key={`${w}:${h}`} disabled={busy} onClick={() => preset(w / h)}>{w}:{h}</button>)}<button type="button" className="btn ghost small" disabled={busy} onClick={() => setCrop({ x: 0, y: 0, width: 1, height: 1 })}>重置</button></div><p>输出约 {Math.floor(source.width * crop.width / 2) * 2}×{Math.floor(source.height * crop.height / 2) * 2}（偶数像素对齐）</p><button type="button" className="btn primary" disabled={busy} onClick={() => void operate({ kind: 'crop', crop })}>{busy ? '本机正在裁剪…' : '裁剪并另存视频'}</button></section>}
          {busy && <p role="status">正在本机处理，原片未改动，请勿连续点击…</p>}
          {preview && <section className="video-tool-result"><h3>处理结果{preview.kind === 'audio' ? ' · 音频' : ` · ${preview.width}×${preview.height}`}{preview.duration !== undefined ? ` · ${preview.duration.toFixed(2)}秒` : ''}</h3>{preview.mime === 'image/png' ? <img src={preview.url} alt="截取的视频画面" /> : preview.mime === 'audio/mpeg' ? <audio src={preview.url} controls preload="none" /> : <video src={preview.url} controls preload="none" playsInline />}<a className="btn" href={preview.url} download={`${preview.kind}-${preview.id}.${preview.mime === 'image/png' ? 'png' : preview.mime === 'audio/mpeg' ? 'mp3' : 'mp4'}`}>下载{preview.mime === 'image/png' ? '截图' : preview.mime === 'audio/mpeg' ? '音频' : '处理后视频'}</a></section>}
          {outputs.length > 0 && <details className="video-tool-history"><summary>此视频的本机处理记录（{outputs.length}）</summary>{outputs.map(item => <div key={item.id}><button type="button" className="btn ghost small" onClick={() => setPreview(item)}>{item.kind === 'frame' ? '截图' : item.kind === 'clip' ? '截取片段' : item.kind === 'audio' ? '分离音频' : '画面裁剪'}{item.kind !== 'audio' ? ` · ${item.width}×${item.height}` : ''}</button><a href={item.url} download>下载</a></div>)}</details>}
        </>}
      </div><footer className="video-hd-footer">截帧／截取／裁剪与AI深度在本机处理；高清超分须确认费用后提交火山。深度视频不是人物白模或自动换人。</footer>
    </section>
  </div>;
}
