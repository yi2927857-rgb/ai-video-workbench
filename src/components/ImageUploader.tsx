import { useRef, useState } from 'react';

const MAX_MB = 10;

interface Props {
  value: string | null;
  onChange: (dataUrl: string | null) => void;
}

export default function ImageUploader({ value, onChange }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setError('仅支持 PNG / JPG / WebP 格式');
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      setError(`图片超过 ${MAX_MB}MB，请压缩后重试`);
      return;
    }
    setError(null);
    const reader = new FileReader();
    reader.onload = () => onChange(reader.result as string);
    reader.onerror = () => setError('读取图片失败');
    reader.readAsDataURL(file);
  };

  return (
    <div
      className={`uploader${dragOver ? ' dragover' : ''}${value ? ' has-image' : ''}`}
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleFile(e.dataTransfer.files?.[0]);
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          handleFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {value ? (
        <div className="uploader-preview">
          <img src={value} alt="参考图" />
          <button
            type="button"
            className="uploader-remove"
            onClick={(e) => {
              e.stopPropagation();
              onChange(null);
            }}
          >
            移除图片
          </button>
        </div>
      ) : (
        <div className="uploader-placeholder">
          <span className="uploader-icon">🖼️</span>
          <span>点击或拖拽上传参考图（PNG / JPG / WebP，≤{MAX_MB}MB）</span>
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
    </div>
  );
}
