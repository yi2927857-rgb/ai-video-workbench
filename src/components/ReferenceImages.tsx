import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ReferenceAsset } from '../types/video';
import { createAssetStub, fileToDataUrl, nextSeq } from '../utils/assets';
import { prepareVideoReferenceImage } from '../utils/prepare-video-image';
import ImageAnnotateButton from './ImageAnnotateButton';

/** 参考图片：官方限制单张 <30MB，格式 PNG / JPG / WebP */
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const IMAGE_MIME = /^image\/(png|jpeg|webp)$/;
async function prepareImage(file: File): Promise<{
  dataUrl: string;
  transform?: NonNullable<ReferenceAsset['imageTransform']>;
}> {
  return prepareVideoReferenceImage(await fileToDataUrl(file));
}

interface Props {
  assets: ReferenceAsset[];
  max: number;
  onChange: Dispatch<SetStateAction<ReferenceAsset[]>>;
  /** 删除素材（由父组件统一重编号并改写 Prompt 引用） */
  onRemove: (id: string) => void;
  /** 把 @图片N 插入 Prompt 当前光标位置 */
  onInsert: (displayName: string) => void;
}

/**
 * 多参考图片列表：
 * - 每张图一个缩略图卡片（名称「图片N」+ 删除按钮），追加「+ 添加图片」
 * - 编号在上传时同步分配、稳定不变；删除后不重排，Prompt 中已写好的「图片N」不会错位
 * - 支持多选与拖拽上传；数量/格式/大小超限立即中文提示，不等待提交
 */
export default function ReferenceImages({ assets, max, onChange, onRemove, onInsert }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const patchAsset = (id: string, patch: Partial<ReferenceAsset>) => {
    onChange((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setNotice(null);
    const list = Array.from(files);

    if (assets.length + list.length > max) {
      setError(`最多支持 ${max} 张参考图片（当前已有 ${assets.length} 张）`);
      return;
    }
    for (const file of list) {
      if (!IMAGE_MIME.test(file.type)) {
        setError(`该文件格式暂不支持（${file.name}），图片请使用 PNG / JPG / WebP`);
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setError(`图片过大（${file.name}），官方限制单张 <30MB`);
        return;
      }
    }

    // 编号立即分配（同步），列表顺序 = 上传顺序，与「图片N」一一对应
    let seq = nextSeq(assets);
    const stubs = list.map((file) => ({ asset: createAssetStub(file, 'image', seq++), file }));
    onChange((prev) => [...prev, ...stubs.map((s) => s.asset)]);

    // data 异步读取，按 id 回填，不改变顺序
    const padded: string[] = [];
    for (const { asset, file } of stubs) {
      try {
        const prepared = await prepareImage(file);
        patchAsset(asset.id, { data: prepared.dataUrl, imageTransform: prepared.transform });
        if (prepared.transform) {
          const t = prepared.transform;
          padded.push(`${file.name}：${t.originalWidth}×${t.originalHeight} → ${t.outputWidth}×${t.outputHeight}`);
        }
      } catch (error) {
        onChange((prev) => prev.filter((item) => item.id !== asset.id));
        setError(`读取图片失败：${file.name}。${error instanceof Error ? error.message : '无法完成补边'}`);
      }
    }
    if (padded.length > 0) {
      setNotice(`已自动补白 ${padded.length} 张图片（主体未裁剪）：${padded.join('；')}`);
    }
  };

  return (
    <div
      className={`ref-images${dragOver ? ' dragover' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      {assets.map((a) => (
        <div key={a.id} className={`ref-tile${a.data ? '' : ' loading'}`} title={a.fileName}>
          {a.data ? (
            <img src={a.data} alt={a.displayName} />
          ) : (
            <div className="ref-tile-loading">读取中…</div>
          )}
          <div className="ref-tile-name">{a.displayName}</div>
          <div className="ref-tile-file" title={a.fileName}>{a.fileName}</div>
          {a.imageTransform && (
            <div className="ref-tile-pad" title="为满足上游 0.40–2.50 宽高比限制，已自动补白">
              已补边 {a.imageTransform.outputWidth}×{a.imageTransform.outputHeight}
            </div>
          )}
          {a.data && <ImageAnnotateButton src={a.data} name={a.fileName} className="ref-tile-annotate" onSave={async (file) => {
            if (assets.length >= max) throw new Error(`当前已到 ${max} 张参考图上限。可先下载标注图，再移除不需要的参考图后上传；原图未改动。`);
            if (file.size > MAX_IMAGE_BYTES) throw new Error('标注图超过30MB，请下载后压缩再上传；原图未改动。');
            const data = await fileToDataUrl(file);
            onChange(previous => [...previous, { ...createAssetStub(file, 'image', nextSeq(previous)), data }]);
          }} />}
          <button
            type="button"
            className="ref-tile-insert"
            onClick={() => onInsert(a.displayName)}
            title={`把 @${a.displayName} 插入 Prompt 光标处`}
          >
            @
          </button>
          <button
            type="button"
            className="ref-tile-remove"
            onClick={() => onRemove(a.id)}
            title="删除"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        className="ref-add-btn"
        disabled={assets.length >= max}
        onClick={() => inputRef.current?.click()}
        title={assets.length >= max ? `已达上限（${max} 张）` : undefined}
      >
        <span className="ref-add-icon">＋</span>
        <span>添加图片{assets.length >= max ? `（上限 ${max}）` : ''}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={(e) => {
          void addFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {error && <div className="form-error">{error}</div>}
      {notice && <div className="form-notice">{notice}</div>}
    </div>
  );
}
