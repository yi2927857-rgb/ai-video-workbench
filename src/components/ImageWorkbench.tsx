import { memberPriceText, useMemberPrice } from '../utils/price-display';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ImageModelInfo } from '../types/image';
import { fetchImageModels } from '../services/image-api';
import { useImageTask } from '../hooks/use-image-task';
import { fileToDataUrl } from '../utils/assets';
import TaskCenter from './TaskCenter';
import ImageAnnotateButton from './ImageAnnotateButton';

interface Props {
  onBack: () => void;
  /** 生成后回调（用于让父组件刷新本地积分账本） */
  onGenerated?: () => void;
}

function money(value?: number): string {
  if (value === undefined) return '—';
  return `¥${value.toFixed(4)}`;
}

interface LocalReferenceImage {
  id: string;
  name: string;
  dataUrl: string;
}

/** 生图工作台：按「一张图估算价」从低到高排序。 */
export default function ImageWorkbench({ onBack, onGenerated }: Props) {
  const [models, setModels] = useState<ImageModelInfo[]>([]);
  const [modelId, setModelId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [ratio, setRatio] = useState('1:1');
  const [resolution, setResolution] = useState('1k');
  const [quality, setQuality] = useState<'auto' | 'low' | 'medium' | 'high'>('auto');
  const [referenceImages, setReferenceImages] = useState<LocalReferenceImage[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const member = useMemberPrice();
  const displayMoney = (value?: number) => memberPriceText(money(value), member);
  const { status, task, error, fallbackModelId, submissionPending, start, resume, retrySubmission, reset } = useImageTask();

  useEffect(() => {
    fetchImageModels()
      .then((list) => {
        const sorted = [...list].sort((a, b) => {
          const pa = a.priceCnyPerImage ?? Number.MAX_VALUE;
          const pb = b.priceCnyPerImage ?? Number.MAX_VALUE;
          if (pa !== pb) return pa - pb;
          // 4K 使用本机历史已成功的异步通道；普通清晰度同价时优先同步接口。
          if (a.protocol !== b.protocol) {
            const preferAsync = a.size === '4k' || b.size === '4k';
            return preferAsync
              ? (a.protocol === 'async' ? -1 : 1)
              : (a.protocol === 'sync' ? -1 : 1);
          }
          return (a.pricePointsPerImage ?? Number.MAX_VALUE) - (b.pricePointsPerImage ?? Number.MAX_VALUE);
        });
        setModels(sorted);
        setModelId((prev) => {
          const current = sorted.find((item) => item.id === prev && item.configured);
          if (current?.protocol === 'sync') return current.id;
          return sorted.find((item) => item.configured && item.protocol === 'sync')?.id
            || current?.id
            || sorted.find((item) => item.configured)?.id
            || sorted[0]?.id
            || '';
        });
      })
      .catch((e) => setServerError(e instanceof Error ? e.message : '无法连接本地 API 服务'));
  }, []);

  const model = useMemo(() => models.find((m) => m.id === modelId) || models[0], [models, modelId]);
  const estimatedPrice = model?.priceCnyPerImage === undefined
    ? undefined
    : model.priceCnyPerImage + Math.max(0, referenceImages.length - 1) * (model.priceCnyPerExtraReference || 0);

  useEffect(() => {
    if (!fallbackModelId || !models.some((item) => item.id === fallbackModelId && item.configured)) return;
    setModelId(fallbackModelId);
  }, [fallbackModelId, models]);

  useEffect(() => {
    if (!model) return;
    if (!model.ratios.includes(ratio)) setRatio(model.ratios[0] || '1:1');
    if (!model.resolutions.includes(resolution)) setResolution(model.resolutions[0] || '1k');
    if (!model.qualityOptions.includes(quality)) setQuality('auto');
    if (referenceImages.length > model.maxReferenceImages) {
      setReferenceImages((items) => items.slice(0, model.maxReferenceImages));
    }
  }, [model, quality, ratio, referenceImages.length, resolution]);

  const busy = status === 'creating' || status === 'polling' || status === 'archiving' || status === 'waiting';
  const canGenerate = !!model?.configured && prompt.trim().length > 0 && !busy;

  const handleGenerate = useCallback(() => {
    if (!model || !canGenerate) return;
    reset();
    void start({
      model: model.id,
      prompt: prompt.trim(),
      images: referenceImages.map((image) => image.dataUrl),
      referenceMetadata: { images: referenceImages.map((image) => ({ id: image.id, name: image.name })) },
      ratio,
      resolution,
      quality,
    }).then(() => {
      onGenerated?.();
    });
  }, [model, canGenerate, reset, start, prompt, referenceImages, ratio, resolution, quality, onGenerated]);

  const addReferenceImages = useCallback(async (files: FileList | null) => {
    if (!files || !model) return;
    setUploadError(null);
    const incoming = Array.from(files);
    if (referenceImages.length + incoming.length > model.maxReferenceImages) {
      setUploadError(`该通道最多支持 ${model.maxReferenceImages} 张参考图`);
      return;
    }
    for (const file of incoming) {
      if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
        setUploadError(`${file.name} 格式不支持，请使用 PNG / JPG / WebP`);
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        setUploadError(`${file.name} 超过 10MB，请先压缩后上传`);
        return;
      }
    }
    const loaded = await Promise.all(incoming.map(async (file) => ({
      id: crypto.randomUUID(),
      name: file.name,
      dataUrl: await fileToDataUrl(file),
    })));
    setReferenceImages((items) => [...items, ...loaded]);
  }, [model, referenceImages.length]);

  const statusText = useMemo(() => {
    switch (status) {
      case 'creating': return '提交中…';
      case 'polling': return '生成中…';
      case 'archiving': return '生成成功，正在保存…';
      case 'waiting': return '仍在等待上游确认';
      case 'succeeded': return '已完成';
      case 'failed': return '失败';
      default: return '空闲';
    }
  }, [status]);

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <span className="logo">◧</span>
          <h1>AI 生图工作台</h1>
        </div>
        <div className="header-right">
          <TaskCenter />
          <span className={`server-status ${serverError ? 'down' : 'up'}`} title={serverError || '本地 API 服务正常'}>
            {serverError ? 'API 服务未连接' : 'API 正常'}
          </span>
          <button type="button" className="btn ghost small" onClick={onBack}>← 返回视频工作台</button>
        </div>
      </header>

      {serverError && <div className="banner warn">{serverError}</div>}

      <main className="layout">
        <section className="panel controls-panel">
          <h2>生图设置</h2>
          <div className="field">
            <label>模型（按价格排序；普通图同步优先，4K 优先本机成功通道）</label>
            <select
              className="image-model-select"
              value={model?.id || ''}
              onChange={(e) => setModelId(e.target.value)}
              disabled={models.length === 0}
            >
              {models.map((m) => (
                <option key={m.id} value={m.id} disabled={!m.configured}>
                  {m.familyLabel} · {memberPriceText(m.channelLabel, member)} · {displayMoney(m.priceCnyPerImage)}/张
                  {m.accountLabel ? ` · ${m.accountLabel}` : ''}
                </option>
              ))}
            </select>
            {model && (
              <div className="panel-note">
                {memberPriceText(model.desc, member)} · 分组 {model.group}
                {!member && model.pricePointsPerImage !== undefined ? model.familyId === 'seedream-5-pro' ? `（官方基准 ¥${model.pricePointsPerImage}/张）` : `（${model.pricePointsPerImage} 点/张）` : ''}
                {model.priceNote ? ` · ${memberPriceText(model.priceNote, member)}` : ''}
                {model.disabledReason ? ` · ${model.disabledReason}` : ''}
              </div>
            )}
          </div>

          {model && (
            <div className="field">
              <label>输出设置</label>
              <div className="image-option-grid">
                <label>比例
                  <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
                    {model.ratios.map((item) => <option key={item} value={item}>{item}</option>)}
                  </select>
                </label>
                <label>清晰度
                  <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
                    {model.resolutions.map((item) => <option key={item} value={item}>{item.toUpperCase()}</option>)}
                  </select>
                </label>
                {model.qualityOptions.length > 1 && (
                  <label>质量档
                    <select value={quality} onChange={(e) => setQuality(e.target.value as typeof quality)}>
                      {model.qualityOptions.map((item) => <option key={item} value={item}>{item}</option>)}
                    </select>
                  </label>
                )}
              </div>
            </div>
          )}

          <div className="field">
            <label>参考图（{referenceImages.length}/{model?.maxReferenceImages ?? 7}）</label>
            <div className="image-reference-list">
              {referenceImages.map((image, index) => (
                <div className="image-reference-item" key={image.id} title={image.name}>
                  <img src={image.dataUrl} alt={`参考图${index + 1}`} />
                  <span>图{index + 1} · {image.name}</span>
                  <ImageAnnotateButton src={image.dataUrl} name={image.name} onSave={async file => {
                    if (!model || referenceImages.length >= model.maxReferenceImages) throw new Error('参考图已达当前模型上限。请先下载标注图，移除不需要的参考图后上传；原图未改动。');
                    if (file.size > 10 * 1024 * 1024) throw new Error('标注图超过10MB，请先下载压缩后再上传；原图未改动。');
                    const dataUrl = await fileToDataUrl(file);
                    setReferenceImages(items => [...items, { id: crypto.randomUUID(), name: file.name, dataUrl }]);
                  }} />
                  <button type="button" onClick={() => setReferenceImages((items) => items.filter((item) => item.id !== image.id))}>×</button>
                </div>
              ))}
              <button
                type="button"
                className="btn ghost"
                disabled={!model || referenceImages.length >= model.maxReferenceImages}
                onClick={() => imageInputRef.current?.click()}
              >
                ＋ 添加参考图
              </button>
            </div>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              onChange={(e) => {
                void addReferenceImages(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="panel-note">可用于高清重绘、保持人物/产品/构图；上传后图片会经本机 TOS 临时链接交给 NewToken。</div>
            {uploadError && <div className="form-error">{uploadError}</div>}
          </div>

          <div className="field">
            <label>提示词</label>
            <textarea
              className="image-prompt"
              rows={5}
              placeholder="描述你要生成的图片…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </div>

          <button type="button" className="btn primary" disabled={!canGenerate} onClick={handleGenerate}>
            {busy ? statusText : `生成（${estimatedPrice !== undefined ? `约 ${displayMoney(estimatedPrice)}/张` : '价格以广场为准'}）`}
          </button>
          {model && !model.configured && (
            <div className="form-error">{model.disabledReason || '当前分组未开放该生图模型，请切换到可用分组。'}</div>
          )}
          {error && status === 'failed' && <div className="form-error">{error}</div>}
          {status === 'waiting' && <div className="panel-note">{error}<button type="button" className="btn ghost small" onClick={() => submissionPending ? retrySubmission() : task?.id && void resume(task.id)}>{submissionPending ? '核对原提交' : '继续查询'}</button></div>}
        </section>

        <section className="panel result-panel">
          <h2>生成结果</h2>
          {task?.imageUrl ? (
            <div className="image-result">
              <img src={task.localImageUrl || task.imageUrl} alt="生成结果" />
              <div className="image-result-actions">
                <a className="btn primary" href={task.localImageUrl || task.imageUrl} target="_blank" rel="noreferrer" download>下载图片</a>
              </div>
              <div className="panel-note">生成完成。{task.archiveStatus === 'ready' || task.localImageUrl ? '已自动保存到本机图片库。' : task.archiveStatus === 'failed' ? '本机自动保存失败，请先下载留存。' : '正在自动保存到本机图片库。'}</div>
            </div>
          ) : busy ? (
            <div className="panel-note">{status === 'archiving' ? '图片已生成，正在自动保存到本机…' : status === 'waiting' ? '任务状态仍待确认，稍后可继续查询。' : '正在生成，请稍候…'}</div>
          ) : (
            <div className="panel-note">尚未生成。输入提示词并点击「生成」。</div>
          )}
        </section>
      </main>

      <footer className="app-footer">
        本地工具 · NewToken 生图 · API Key 仅存于本机 .env · 价格按对应分组估算，以平台账单为准
      </footer>
    </div>
  );
}
