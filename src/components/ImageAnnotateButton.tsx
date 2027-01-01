import { Component, lazy, Suspense, useCallback, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './ImageAnnotationEditor.css';
const Editor = lazy(() => import('./ImageAnnotationEditor'));
class AnnotationBoundary extends Component<{ onClose: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <div className="image-annotation-backdrop"><section className="image-annotation-dialog" role="alertdialog" aria-label="图片标注加载失败"><header><strong>标注工具暂时无法打开</strong><button onClick={this.props.onClose}>关闭</button></header><p>请保存当前草稿后刷新重试。原图未改动，没有提交生成任务。</p></section></div> : this.props.children; }
}
export default function ImageAnnotateButton({ src, name, onSave, className = 'btn ghost small' }: { src: string; name: string; onSave: (file: File) => Promise<void>; className?: string }) {
  const [open, setOpen] = useState(false); const close = useCallback(() => setOpen(false), []);
  return <><button type="button" className={`${className} image-annotate-button nodrag nowheel`} aria-label={`标注图片：${name}`} disabled={!src} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setOpen(true); }}>标注</button>
    {open && createPortal(<AnnotationBoundary onClose={close}><Suspense fallback={<div className="image-annotation-backdrop"><section className="image-annotation-dialog" role="dialog" aria-label="正在打开图片标注"><header><span role="status">正在打开图片标注…</span><button onClick={close}>取消</button></header></section></div>}><Editor src={src} name={name} onSave={onSave} onClose={close} /></Suspense></AnnotationBoundary>, document.body)}</>;
}
