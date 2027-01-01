import { memberPriceText, useMemberPrice } from '../utils/price-display';
import { getAudioUnsupportedReason, isGenerateAudioEnabled } from '../utils/video-audio';
import type { VideoModelInfo, VideoParams } from '../types/video';

interface Props {
  model: VideoModelInfo;
  params: VideoParams;
  onChange: (patch: Partial<VideoParams>) => void;
}

export default function ParamControls({ model, params, onChange }: Props) {
  const member = useMemberPrice();
  const caps = model.capabilities;
  const audioEnabled = isGenerateAudioEnabled(model, params.generateAudio);
  const audioReason = getAudioUnsupportedReason(model);
  const tokenEstimate =
    model.billingMode === 'per-million-tokens' &&
    model.priceCnyPerMillionTokens !== undefined &&
    model.estimatedTokensPerSecond !== undefined
      ? (model.priceCnyPerMillionTokens * model.estimatedTokensPerSecond * params.duration) / 1_000_000
      : undefined;
  const perSecondEstimate =
    tokenEstimate === undefined && model.priceCnyPerSecond !== undefined
      ? model.priceCnyPerSecond * params.duration
      : undefined;
  const estimatedCost = model.billingMode === 'per-request' ? model.priceCnyPerRequest : tokenEstimate ?? perSecondEstimate;
  return (
    <div className="param-group">
      <div className="field">
        <label>画面比例</label>
        <div className="chip-row">
          {caps.ratios.map((r) => (
            <button
              key={r}
              type="button"
              className={params.ratio === r ? 'active' : ''}
              onClick={() => onChange({ ratio: r })}
            >
              {r === 'auto' ? '自动（上游默认，比例未公布）' : r}
            </button>
          ))}
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label>分辨率</label>
          <select value={params.resolution} onChange={(e) => onChange({ resolution: e.target.value })}>
            {caps.resolutions.map((r) => (
              <option key={r} value={r}>
                {r === '720p' ? '720P（标清）' : r === '1080p' ? '1080P（高清）' : r}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>视频时长</label>
          {caps.durationOptions && caps.durationOptions.length > 1 ? (
            <div className="duration-slider">
              <span className="duration-edge">{caps.durationOptions[0]}s</span>
              <input type="range" min={0} max={caps.durationOptions.length - 1} step={1}
                value={Math.max(0, caps.durationOptions.indexOf(params.duration))}
                onChange={(e) => onChange({ duration: caps.durationOptions![Number(e.target.value)] })}
                aria-label="视频时长（秒）" aria-valuetext={`${params.duration} 秒`} />
              <span className="duration-edge">{caps.durationOptions.at(-1)}s</span>
              <span className="duration-value">{params.duration} 秒</span>
            </div>
          ) : caps.duration.min === caps.duration.max ? (
            <div className="duration-fixed">
              固定 {caps.duration.min} 秒
              <span>该渠道不支持修改时长</span>
            </div>
          ) : (
          <div className="duration-slider">
            <span className="duration-edge">{caps.duration.min}s</span>
            <input
              type="range"
              min={caps.duration.min}
              max={caps.duration.max}
              step={caps.duration.step}
              value={params.duration}
              onChange={(e) => onChange({ duration: Number(e.target.value) })}
              aria-label="视频时长（秒）"
            />
            <span className="duration-edge">{caps.duration.max}s</span>
            <span className="duration-value">{params.duration} 秒</span>
          </div>
          )}
        </div>
      </div>
      {estimatedCost !== undefined && (
        <div className="cost-estimate">
          预计费用：<strong>约 {memberPriceText(`¥${estimatedCost.toFixed(2)}`, member)}</strong>
          {tokenEstimate !== undefined
            ? '（按同规格历史 Token 密度估算，最终以 usage.total_tokens 为准）'
            : model.billingMode === 'per-request' ? '（按条收费，不随时长等比例下降）' : '（按当前渠道每秒参考价估算）'}
        </div>
      )}
      <div className="field">
        <label>高级选项</label>
        <div className="checks">
          <label className="check" title={audioReason || undefined}>
            <input
              type="checkbox"
              checked={audioEnabled}
              disabled={!caps.audio}
              onChange={(e) => onChange({ generateAudio: e.target.checked })}
            />
            生成原生音频{audioReason ? `（${audioReason}）` : ''}
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={params.watermark}
              disabled={model.provider === 'zongheng'}
              onChange={(e) => onChange({ watermark: e.target.checked })}
            />
            保留水印{model.provider === 'zongheng' ? '（渠道未公布，不传此参数）' : ''}
          </label>
        </div>
      </div>
    </div>
  );
}
