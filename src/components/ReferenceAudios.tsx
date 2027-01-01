import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ReferenceAsset } from '../types/video';
import { createAssetStub, fileToDataUrl, measureAudioDuration, nextSeq } from '../utils/assets';

/** 参考音频：官方限制单段 <15MB，第一版仅 MP3 / WAV */
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const AUDIO_MIME = /^audio\/(mpeg|mp3|wav|x-wav)$/;

interface Props {
  assets: ReferenceAsset[];
  max: number;
  /** 单段音频最短时长（秒） */
  minPerDuration: number;
  /** 单段音频最长时长（秒） */
  maxPerDuration: number;
  /** 全部音频总时长上限（秒） */
  maxTotalDuration: number;
  onChange: Dispatch<SetStateAction<ReferenceAsset[]>>;
  /** 删除素材（由父组件统一重编号并改写 Prompt 引用） */
  onRemove: (id: string) => void;
  /** 把 @音频N 插入 Prompt 当前光标位置 */
  onInsert: (displayName: string) => void;
}

/**
 * 参考音频列表：
 * - 每段一个条目（名称「音频N」+ 文件名 + 时长 + 播放 + 删除），追加「+ 添加音频」
 * - 编号上传时同步分配、稳定不变；删除后不重排
 * - 数量 / 格式 / 大小 / 单段时长 / 总时长超限立即中文提示，不等待提交
 * - 时长在读取完成后自动测量
 */
export default function ReferenceAudios({
  assets,
  max,
  minPerDuration,
  maxPerDuration,
  maxTotalDuration,
  onChange,
  onRemove,
  onInsert,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const playingRef = useRef<{ id: string; audio: HTMLAudioElement } | null>(null);

  const patchAsset = (id: string, patch: Partial<ReferenceAsset>) => {
    onChange((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const removeAsset = (id: string) => {
    stopPlayback();
    onRemove(id);
  };

  const stopPlayback = () => {
    if (playingRef.current) {
      playingRef.current.audio.pause();
      playingRef.current = null;
    }
  };

  const togglePlay = (asset: ReferenceAsset) => {
    if (!asset.data) return;
    if (playingRef.current?.id === asset.id) {
      stopPlayback();
      return;
    }
    stopPlayback();
    const audio = new Audio(asset.data);
    audio.onended = () => {
      playingRef.current = null;
    };
    void audio.play().catch(() => undefined);
    playingRef.current = { id: asset.id, audio };
  };

  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    const list = Array.from(files);

    if (assets.length + list.length > max) {
      setError(`最多支持 ${max} 段参考音频（当前已有 ${assets.length} 段）`);
      return;
    }
    for (const file of list) {
      if (!AUDIO_MIME.test(file.type)) {
        setError(`该文件格式暂不支持（${file.name}），第一版仅支持 MP3 / WAV`);
        return;
      }
      if (file.size > MAX_AUDIO_BYTES) {
        setError(`音频过大（${file.name}），官方限制单段 <15MB`);
        return;
      }
    }

    // 编号立即分配（同步），顺序 = 上传顺序
    let seq = nextSeq(assets);
    const stubs = list.map((file) => ({ asset: createAssetStub(file, 'audio', seq++), file }));
    onChange((prev) => [...prev, ...stubs.map((s) => s.asset)]);

    // 现有音频总时长（局部累计，避免依赖过期 props）
    let localTotal = assets.reduce((s, a) => s + (a.duration ?? 0), 0);

    // 逐段读取并测量时长，超限立即移除并提示（编号保持，不回收）
    for (const { asset, file } of stubs) {
      try {
        const dataUrl = await fileToDataUrl(file);
        const duration = await measureAudioDuration(dataUrl);
        if (duration !== undefined && duration < minPerDuration) {
          removeAsset(asset.id);
          setError(`「${asset.displayName}」时长 ${duration.toFixed(1)} 秒，短于单段下限 ${minPerDuration} 秒`);
          continue;
        }
        if (maxPerDuration > 0 && duration !== undefined && duration > maxPerDuration) {
          removeAsset(asset.id);
          setError(`「${asset.displayName}」时长 ${duration.toFixed(1)} 秒，超过单段上限 ${maxPerDuration} 秒`);
          continue;
        }
        patchAsset(asset.id, { data: dataUrl, duration });
        localTotal += duration ?? 0;
        if (maxTotalDuration > 0 && localTotal > maxTotalDuration) {
          removeAsset(asset.id);
          localTotal -= duration ?? 0;
          setError(`当前参考音频总时长已超过模型限制（${(localTotal + (duration ?? 0)).toFixed(1)}s > ${maxTotalDuration}s）`);
        }
      } catch {
        removeAsset(asset.id);
        setError(`读取音频失败：${file.name}`);
      }
    }
  };

  return (
    <div className="ref-audios">
      {assets.map((a) => (
        <div key={a.id} className={`ref-audio-item${a.data ? '' : ' loading'}`}>
          <button
            type="button"
            className="ref-audio-play"
            onClick={() => togglePlay(a)}
            disabled={!a.data}
            title={a.data ? '播放 / 停止' : '读取中…'}
          >
            {playingRef.current?.id === a.id ? '⏸' : '▶'}
          </button>
          <div className="ref-audio-info">
            <div className="ref-audio-name">{a.displayName}</div>
            <div className="ref-audio-meta">
              {a.fileName}
              {a.duration !== undefined ? ` · ${a.duration.toFixed(1)} 秒` : a.data ? ' · 时长读取中…' : ' · 读取中…'}
            </div>
          </div>
          <button
            type="button"
            className="ref-audio-insert"
            onClick={() => onInsert(a.displayName)}
            title={`把 @${a.displayName} 插入 Prompt 光标处`}
          >
            @
          </button>
          <button type="button" className="ref-tile-remove" onClick={() => removeAsset(a.id)} title="删除">
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        className="ref-add-btn"
        disabled={assets.length >= max}
        onClick={() => inputRef.current?.click()}
        title={assets.length >= max ? `已达上限（${max} 段）` : undefined}
      >
        <span className="ref-add-icon">＋</span>
        <span>添加音频{assets.length >= max ? `（上限 ${max}）` : ''}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav"
        multiple
        hidden
        onChange={(e) => {
          void addFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {error && <div className="form-error">{error}</div>}
    </div>
  );
}
