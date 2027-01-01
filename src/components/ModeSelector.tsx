import type { VideoMode } from '../types/video';

interface Props {
  value: VideoMode;
  onChange: (mode: VideoMode) => void;
}

const MODES: Array<{ value: VideoMode; label: string; hint: string }> = [
  { value: 'text2video', label: '文生视频', hint: '仅提示词' },
  { value: 'image2video', label: '图生视频', hint: '提示词 + 参考图片' },
  { value: 'full-reference', label: '全能参考', hint: '提示词 + 图片 + 参考音频' },
];

export default function ModeSelector({ value, onChange }: Props) {
  return (
    <div className="segmented modes-3">
      {MODES.map((m) => (
        <button
          key={m.value}
          type="button"
          className={value === m.value ? 'active' : ''}
          onClick={() => onChange(m.value)}
          title={m.hint}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}
