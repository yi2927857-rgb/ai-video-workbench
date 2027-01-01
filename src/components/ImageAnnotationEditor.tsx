import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ANNOTATION_COLORS, annotatedFileName, annotationBounds, drawImageAnnotations, moveAnnotation, rectangleBetween, type AnnotationColor, type AnnotationPoint, type ImageAnnotation } from '../utils/image-annotations';
import './ImageAnnotationEditor.css';

type Tool = 'select' | 'rectangle' | 'brush' | 'text';
interface Props { src: string; name: string; onSave: (file: File) => Promise<void>; onClose: () => void }
type Gesture = { pointer: number; start: AnnotationPoint; original: ImageAnnotation; mode: 'draw' | 'move' | 'resize'; base: ImageAnnotation[] };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export default function ImageAnnotationEditor({ src, name, onSave, onClose }: Props) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [stageSize, setStageSize] = useState({ width: 800, height: 600 });
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [tool, setTool] = useState<Tool>('rectangle');
  const [color, setColor] = useState<AnnotationColor>(ANNOTATION_COLORS.red);
  const [fontSize, setFontSize] = useState(40);
  const [penSize, setPenSize] = useState(4);
  const [zoom, setZoom] = useState(1);
  const [versions, setVersions] = useState<ImageAnnotation[][]>([[]]);
  const [version, setVersion] = useState(0);
  const [preview, setPreviewState] = useState<ImageAnnotation[] | null>(null);
  const previewRef = useRef<ImageAnnotation[] | null>(null);
  const setPreview = (value: ImageAnnotation[] | null) => { previewRef.current = value; setPreviewState(value); };
  const [selectedId, setSelectedId] = useState('');
  const [saving, setSaving] = useState(false);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const focusNewText = useRef(false);
  const gesture = useRef<Gesture | null>(null);
  const annotations = versions[version];
  const shown = preview || annotations;
  const selected = shown.find(item => item.id === selectedId);
  useLayoutEffect(() => {
    if (focusNewText.current && selected?.type === 'text' && textRef.current) { focusNewText.current = false; textRef.current.focus({ preventScroll: true }); textRef.current.select(); }
  });
  const fit = size.width ? Math.min((stageSize.width - 40) / size.width, (stageSize.height - 40) / size.height, 1) : 1;
  const scale = Math.max(.01, fit) * zoom;
  const commit = (next: ImageAnnotation[]) => {
    const history = [...versions.slice(0, version + 1), next].slice(-51);
    setVersions(history); setVersion(history.length - 1); setPreview(null); setError('');
  };
  const close = () => { if (!saving && (!annotations.length || window.confirm('放弃这次未保存的标注？原图不会改动。'))) onClose(); };
  const latest = useRef({ close, saving, annotations }); latest.current = { close, saving, annotations };

  useEffect(() => {
    const prior = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; closeRef.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); latest.current.close(); }
      if (event.key === 'Tab') {
        const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea') || []).filter(item => item.getClientRects().length);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key, true);
    const unload = (event: BeforeUnloadEvent) => { if (latest.current.annotations.length) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', unload);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', key, true); window.removeEventListener('beforeunload', unload); if (prior?.isConnected) prior.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    let active = true;
    const image = new Image();
    if (/^https?:/i.test(src)) image.crossOrigin = 'anonymous';
    const timer = setTimeout(() => { if (active) setLoadError('图片读取超时，请关闭后重试；原图未改动。'); }, 15_000);
    image.onload = () => {
      clearTimeout(timer); if (!active) return;
      if (!image.naturalWidth || image.naturalWidth > 16384 || image.naturalHeight > 16384 || image.naturalWidth * image.naturalHeight > 32_000_000) { setLoadError('图片超过本机标注安全尺寸（最长边16384，最多3200万像素），请先缩小副本。'); return; }
      imageRef.current = image; setSize({ width: image.naturalWidth, height: image.naturalHeight });
      setFontSize(clamp(Math.round(image.naturalHeight / 20), 18, 300));
      setPenSize(clamp(Math.round(image.naturalHeight / 200), 2, 12));
    };
    image.onerror = () => { clearTimeout(timer); if (active) setLoadError('图片不可读取或来源不允许跨域编辑，请使用上传到本机的素材。'); };
    image.src = src;
    return () => { active = false; clearTimeout(timer); image.onload = null; image.onerror = null; image.src = ''; };
  }, [src]);
  useEffect(() => {
    const stage = stageRef.current; if (!stage) return;
    const observer = new ResizeObserver(() => setStageSize({ width: stage.clientWidth, height: stage.clientHeight })); observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  const point = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) * size.width / rect.width, 0, size.width), y: clamp((event.clientY - rect.top) * size.height / rect.height, 0, size.height) };
  };
  const down = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (saving || event.button !== 0 || loadError) return;
    const start = point(event);
    const hit = (event.target as Element).closest('[data-mark]');
    const existing = annotations.find(item => item.id === hit?.getAttribute('data-mark'));
    if (tool === 'select') {
      setSelectedId(existing?.id || '');
      if (!existing) return;
      gesture.current = { pointer: event.pointerId, start, original: existing, mode: (event.target as Element).hasAttribute('data-resize') ? 'resize' : 'move', base: annotations };
    } else {
      if (annotations.length >= 200) { setError('单张图片最多200个标注，请先保存或删除部分标记。'); return; }
      const id = crypto.randomUUID();
      const item: ImageAnnotation = tool === 'rectangle' ? { id, type: 'rectangle', color, ...rectangleBetween(start, start), stroke: penSize }
        : tool === 'brush' ? { id, type: 'brush', color, points: [start], stroke: penSize }
          : { id, type: 'text', color, ...start, text: '文字', size: fontSize };
      setSelectedId(id);
      if (tool === 'text') { focusNewText.current = true; commit([...annotations, item]); setTool('select'); return; }
      gesture.current = { pointer: event.pointerId, start, original: item, mode: 'draw', base: annotations };
      setPreview([...annotations, item]);
    }
    event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault();
  };
  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = gesture.current; if (!drag || drag.pointer !== event.pointerId) return;
    const end = point(event), dx = end.x - drag.start.x, dy = end.y - drag.start.y;
    let next = drag.original;
    if (drag.mode === 'move') next = moveAnnotation(drag.original, dx, dy);
    else if (drag.mode === 'resize') {
      if (next.type === 'rectangle') next = { ...next, width: Math.max(3, next.width + dx), height: Math.max(3, next.height + dy) };
      else if (next.type === 'text') { const box = annotationBounds(next); next = { ...next, size: clamp(drag.original.type === 'text' ? drag.original.size * Math.max(.1, (box.width + dx) / box.width, (box.height + dy) / box.height) : fontSize, 8, 1000) }; }
    } else if (next.type === 'rectangle') next = { ...next, ...rectangleBetween(drag.start, end) };
    else if (next.type === 'brush') {
      const previous = previewRef.current?.find(item => item.id === next.id) || next;
      if (previous.type === 'brush') {
        const last = previous.points.at(-1)!;
        if (previous.points.length >= 20_000 || Math.hypot(end.x - last.x, end.y - last.y) < Math.max(1, .5 / scale)) return;
        next = { ...previous, points: [...previous.points, end] };
      }
    }
    setPreview(drag.mode === 'draw' ? [...drag.base, next] : drag.base.map(item => item.id === next.id ? next : item));
  };
  const finish = (event: ReactPointerEvent<SVGSVGElement>, cancelled = false) => {
    const drag = gesture.current; if (!drag || drag.pointer !== event.pointerId) return;
    gesture.current = null;
    const pending = previewRef.current;
    if (cancelled || !pending) { setPreview(null); return; }
    const item = pending.find(mark => mark.id === drag.original.id);
    if (drag.mode === 'draw' && item?.type === 'rectangle' && (item.width < 2 || item.height < 2)) { setPreview(null); return; }
    commit(pending);
  };
  const changeSelected = (patch: Partial<ImageAnnotation>) => { if (selected) commit(annotations.map(item => item.id === selected.id ? { ...item, ...patch } as ImageAnnotation : item)); };
  const exportFile = async () => {
    const image = imageRef.current; if (!image) throw Error('图片尚未读取');
    const canvas = document.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
    try {
      const context = canvas.getContext('2d'); if (!context) throw Error('浏览器无法创建导出画布');
      context.drawImage(image, 0, 0); drawImageAnnotations(context, annotations);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(Error('导出图片失败')), 'image/png'));
      return new File([blob], annotatedFileName(name), { type: 'image/png' });
    } finally { canvas.width = 0; canvas.height = 0; }
  };
  const save = async (download: boolean) => {
    if (saving) return; setSaving(true); setError('');
    try {
      const file = await exportFile();
      if (download) { const url = URL.createObjectURL(file); const link = document.createElement('a'); link.href = url; link.download = file.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30_000); }
      else { await onSave(file); onClose(); }
    } catch (reason) { setError(reason instanceof Error ? reason.message : '标注保存失败，原图未改动'); }
    finally { setSaving(false); }
  };
  return <div className="image-annotation-backdrop"><section ref={dialogRef} className="image-annotation-dialog" role="dialog" aria-modal="true" aria-label="图片大屏标注" onKeyDown={event => {
    event.stopPropagation();
    if (saving || event.nativeEvent.isComposing || (event.target as HTMLElement).matches('input, textarea')) return;
    if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      const redo = event.key.toLowerCase() === 'y' || event.shiftKey;
      setVersion(current => clamp(current + (redo ? 1 : -1), 0, versions.length - 1)); setSelectedId('');
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selected) { event.preventDefault(); commit(annotations.filter(item => item.id !== selectedId)); setSelectedId(''); }
  }} onDrop={event => { event.preventDefault(); event.stopPropagation(); }}>
    <header><div><strong>图片标注</strong><small>{name} · {size.width ? `${size.width}×${size.height}` : '读取中'} · 原图保留</small></div><button ref={closeRef} type="button" disabled={saving} onClick={close} aria-label="关闭图片标注">×</button></header>
    <div className="image-annotation-toolbar">
      <div role="group" aria-label="标注工具">{([['select', '选择 / 移动'], ['rectangle', '矩形框'], ['brush', '画笔'], ['text', '文字']] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={tool === value} onClick={() => { setTool(value); setSelectedId(''); }}>{label}</button>)}</div>
      <div role="group" aria-label="标注颜色">{(Object.entries(ANNOTATION_COLORS) as Array<[keyof typeof ANNOTATION_COLORS, AnnotationColor]>).map(([key, value]) => <button type="button" key={key} className="annotation-color" style={{ '--mark-color': value } as React.CSSProperties} aria-label={`${key === 'red' ? '红' : key === 'yellow' ? '黄' : '蓝'}色`} aria-pressed={(tool === 'select' && selected ? selected.color : color) === value} onClick={() => { setColor(value); if (tool === 'select') changeSelected({ color: value }); }} />)}</div>
      <label>笔宽<input type="range" min="1" max="24" value={penSize} onChange={event => { const width = Number(event.target.value); setPenSize(width); if (selected && selected.type !== 'text') changeSelected({ stroke: width }); }} /></label>
      <button type="button" disabled={version === 0 || saving} onClick={() => { setVersion(version - 1); setSelectedId(''); }}>撤销</button><button type="button" disabled={version === versions.length - 1 || saving} onClick={() => { setVersion(version + 1); setSelectedId(''); }}>重做</button><button type="button" disabled={!selected || saving} onClick={() => { commit(annotations.filter(item => item.id !== selectedId)); setSelectedId(''); }}>删除所选</button>
      <div className="annotation-zoom"><button type="button" aria-label="缩小图片" onClick={() => setZoom(Math.max(.25, zoom / 1.25))}>−</button><button type="button" onClick={() => setZoom(1)}>适应屏幕</button><button type="button" aria-label="放大图片" onClick={() => setZoom(Math.min(4, zoom * 1.25))}>＋</button></div>
    </div>
    <div className="image-annotation-content"><div ref={stageRef} className="image-annotation-stage">
      {loadError ? <p role="alert">{loadError}</p> : !size.width ? <p role="status">正在读取原图…</p> : <div className="image-annotation-sheet" style={{ width: Math.max(stageSize.width - 2, size.width * scale + 40), minHeight: Math.max(stageSize.height - 2, size.height * scale + 40) }}>
        <svg viewBox={`0 0 ${size.width} ${size.height}`} width={size.width * scale} height={size.height * scale} role="img" aria-label="图片标注画布" style={{ cursor: tool === 'select' ? 'default' : 'crosshair' }} onPointerDown={down} onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}>
          <image href={src} width={size.width} height={size.height} />
          {shown.map(item => <g key={item.id} data-mark={item.id} pointerEvents={tool === 'select' ? 'auto' : 'none'}>
            {item.type === 'rectangle' ? <rect x={item.x} y={item.y} width={item.width} height={item.height} fill="transparent" stroke={item.color} strokeWidth={item.stroke} />
              : item.type === 'brush' ? item.points.length === 1 ? <circle cx={item.points[0].x} cy={item.points[0].y} r={item.stroke / 2} fill={item.color} /> : <polyline points={item.points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={item.color} strokeWidth={item.stroke} strokeLinecap="round" strokeLinejoin="round" />
                : <text x={item.x} y={item.y} fontFamily="sans-serif" fontSize={item.size} fill={item.color} dominantBaseline="text-before-edge">{item.text.split('\n').map((line, index) => <tspan key={index} x={item.x} dy={index ? item.size * 1.25 : 0}>{line || ' '}</tspan>)}</text>}
          </g>)}
          {selected && (() => { const box = annotationBounds(selected); return <g data-mark={selected.id} pointerEvents={tool === 'select' ? 'auto' : 'none'}><rect x={box.x} y={box.y} width={box.width} height={box.height} fill="transparent" stroke="#ffffff" strokeWidth={1 / scale} strokeDasharray={`${4 / scale} ${3 / scale}`} />{selected.type !== 'brush' && <rect data-resize x={box.x + box.width - 5 / scale} y={box.y + box.height - 5 / scale} width={10 / scale} height={10 / scale} fill="#fff" stroke="#243652" strokeWidth={1 / scale} style={{ cursor: 'nwse-resize' }} />}</g>; })()}
        </svg></div>}
    </div><aside><strong>文字与标记</strong><p>拖动框住目标；用画笔圈出细节；点“文字”后点击图片添加说明。</p>{selected?.type === 'text' ? <><label>标注文字<textarea ref={textRef} maxLength={1000} aria-label="标注文字" value={selected.text} onChange={event => changeSelected({ text: event.target.value })} /></label><label>文字大小 <output>{Math.round(selected.size)}</output><input type="range" aria-label="文字大小" min="8" max="500" value={Math.min(500, selected.size)} onChange={event => { setFontSize(Number(event.target.value)); changeSelected({ size: Number(event.target.value) }); }} /></label><div><button type="button" onClick={() => changeSelected({ size: Math.max(8, selected.size / 1.2) })}>A−</button><button type="button" onClick={() => changeSelected({ size: Math.min(1000, selected.size * 1.2) })}>A＋</button></div><p>也可以拖动文字框右下角调整大小。字体固定为普通无衬线字体。</p></> : <p>选择 / 移动：点击已有标注后拖动。选中文字可修改内容、颜色和大小。</p>}<small>已标注 {annotations.length} 项 · 缩放 {Math.round(scale * 100)}%<br />缩放只影响查看，保存保持原图尺寸。标注本身不调用收费API。</small></aside></div>
    <footer><div>{error ? <p role="alert">{error}</p> : <span>另存带标注的 PNG，原素材和已有引用不改变。</span>}</div><button type="button" disabled={saving || !size.width || !!loadError || !!preview} onClick={() => void save(true)}>下载标注图</button><button type="button" className="primary" disabled={saving || !size.width || !!loadError || !!preview} onClick={() => void save(false)}>{saving ? '正在保存…' : '保存为新素材'}</button></footer>
  </section></div>;
}
