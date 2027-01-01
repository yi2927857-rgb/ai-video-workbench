import { memberPriceText, useMemberPrice } from '../utils/price-display';
import { useMemo, useState } from 'react';
import type { VideoModelInfo } from '../types/video';
import { displayVideoChannel, displayVideoDescription, modelComparablePrice } from '../utils/video-model-display';
import VideoCatalogRefresh from './VideoCatalogRefresh';

interface Props {
  models: VideoModelInfo[];
  value: string;
  onChange: (id: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type ProviderFilter = 'all' | 'ark' | 'newtoken';

function cleanNumber(value: number) {
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function estimatedPricePerSecond(model: VideoModelInfo) {
  const resolution = model.capabilities.resolutions[0];
  const price = model.priceCnyPerMillionTokensByResolution?.[resolution] ?? model.priceCnyPerMillionTokens;
  const tokens = model.estimatedTokensPerSecondByResolution?.[resolution] ?? model.estimatedTokensPerSecond;
  if (price !== undefined && tokens !== undefined) {
    return (price * tokens) / 1_000_000;
  }
  return model.estimatedCostCny30s !== undefined ? model.estimatedCostCny30s / 30 : model.priceCnyPerSecond;
}

function comparablePriceHint(model: VideoModelInfo) {
  if (model.provider !== 'zongheng' || model.billingMode !== 'per-request' || model.priceCnyPerRequest === undefined) return undefined;
  const seconds = model.capabilities.durationOptions?.at(-1) || model.capabilities.duration.max || 1;
  return `约 ¥${cleanNumber(model.priceCnyPerRequest / Math.max(1, seconds))}/秒（按${seconds}秒折算）`;
}

function formatPrice(model: VideoModelInfo) {
  if (model.billingMode === 'per-request' && model.priceCnyPerRequest !== undefined) return `¥${cleanNumber(model.priceCnyPerRequest)}/条`;
  const resolution = model.capabilities.resolutions[0];
  const price = model.priceCnyPerMillionTokensByResolution?.[resolution] ?? model.priceCnyPerMillionTokens;
  if (model.billingMode === 'per-million-tokens' && price !== undefined) {
    return `${model.priceConfidence === 'unverified' ? '旧估·' : model.priceConfidence === 'stale' ? '旧账·' : model.priceConfidence === 'group-estimate' ? '组估·' : ''}¥${cleanNumber(price)}/百万Token`;
  }
  if (model.priceCnyPerSecond === undefined) return '价格未知';
  return `¥${cleanNumber(model.priceCnyPerSecond)}/秒`;
}

function derivedSecondPrice(model: VideoModelInfo) {
  if (model.billingMode !== 'per-million-tokens') return undefined;
  const price = estimatedPricePerSecond(model);
  return price === undefined ? undefined : `${model.priceConfidence === 'unverified' ? '旧估' : '约'} ¥${cleanNumber(price)}/秒`;
}

function successText(value?: number) {
  return value === undefined ? '成功率未知' : `成功率 ${value}%`;
}

function successClass(value?: number) {
  if (value === undefined) return 'unknown';
  if (value >= 95) return 'good';
  if (value >= 85) return 'medium';
  return 'risky';
}

function recommendationText(model: VideoModelInfo) {
  const label = model.channelLabel || '';
  if (label.includes('保底')) return '稳定保底';
  if (label.includes('最高成功率')) return '成功率优先';
  if (label.includes('最便宜试错')) return '低价试错';
  if (label.includes('性价比')) return '性价比';
  if (label.includes('不卡人脸')) return '人脸友好';
  if (model.localTestStatus === 'passed') return '本机验证';
  return undefined;
}

function defaultChannel(channels: VideoModelInfo[]) {
  return [...channels].sort((a, b) => {
    const available = Number(b.accountAvailability === 'available') - Number(a.accountAvailability === 'available');
    if (available) return available;
    const configured = Number(b.configured) - Number(a.configured);
    if (configured) return configured;
    if (a.provider === 'zongheng' && b.provider === 'zongheng') return modelComparablePrice(a) - modelComparablePrice(b);
    const success = (b.successRate ?? -1) - (a.successRate ?? -1);
    if (success) return success;
    return (estimatedPricePerSecond(a) ?? Number.MAX_VALUE) - (estimatedPricePerSecond(b) ?? Number.MAX_VALUE);
  })[0];
}

function groupFamilies(models: VideoModelInfo[]) {
  const groups = new Map<string, VideoModelInfo[]>();
  for (const model of models) {
    const key = model.familyId || model.id;
    groups.set(key, [...(groups.get(key) || []), model]);
  }
  return [...groups.entries()].map(([id, channels]) => ({ id, channels: channels[0]?.provider === 'zongheng'
    ? [...channels].sort((a, b) => modelComparablePrice(a) - modelComparablePrice(b) || a.id.localeCompare(b.id))
    : channels }));
}

function providerName(model: VideoModelInfo) {
  return model.provider === 'ark' ? '火山直连' : '中转通道';
}

export default function ModelSelector({ models, value, onChange, open, onOpenChange }: Props) {
  const member = useMemberPrice();
  const [provider, setProvider] = useState<ProviderFilter>('all');
  const [query, setQuery] = useState('');
  const [showUnavailable, setShowUnavailable] = useState(false);

  const selected = models.find((model) => model.id === value) || models.find((model) => model.configured) || models[0];
  const unavailableCount = models.filter((model) => !model.configured).length;
  const visibleModels = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return models.filter((model) => {
      if (!showUnavailable && !model.configured && model.id !== value && model.provider !== 'zongheng') return false;
      if (provider !== 'all' && model.provider !== provider) return false;
      if (!normalized) return true;
      return [providerName(model), model.label, model.familyLabel, model.channelLabel, model.desc]
        .filter(Boolean)
        .some((text) => text!.toLowerCase().includes(normalized));
    });
  }, [models, provider, query, showUnavailable, value]);
  const families = useMemo(() => groupFamilies(visibleModels), [visibleModels]);

  if (!selected) return <VideoCatalogRefresh models={models} />;

  const recommendation = recommendationText(selected);
  const secondPrice = derivedSecondPrice(selected);

  const choose = (id: string) => {
    onChange(id);
    onOpenChange(false);
  };

  return (
    <div className="compact-model-selector">
      <section className="selected-model-card">
        <div className="selected-model-main">
          <span className={`provider-dot ${selected.provider}`} aria-hidden="true" />
          <span className="selected-model-copy">
            <strong>{selected.familyLabel || selected.label}</strong>
            <span>{displayVideoChannel(selected, models)}</span>
          </span>
        </div>
        <div className="selected-model-facts">
          <span className="model-badge neutral">{providerName(selected)}</span>
          <span className="price-cny">{memberPriceText(formatPrice(selected), member)}</span>
          {secondPrice && <span className="price-derived">{memberPriceText(secondPrice, member)}</span>}
          <span className={`success-rate ${successClass(selected.successRate)}`}>{successText(selected.successRate)}</span>
          {recommendation && <span className="recommendation">{recommendation}</span>}
          {selected.accountAvailability === 'available' && <span className="account-availability available">{selected.provider === 'zongheng' ? '目录可选' : '账号可用'}</span>}
          {selected.localTestStatus === 'passed' && <span className="local-test passed">本机成功</span>}
        </div>
        <button
          type="button"
          className="btn ghost small model-picker-trigger"
          aria-expanded={open}
          aria-controls="video-model-picker"
          onClick={() => onOpenChange(!open)}
        >
          {open ? '收起模型' : '更换模型'}
        </button>
      </section>

      {open && (
        <section id="video-model-picker" className="model-picker-panel" aria-label="选择视频模型">
          <VideoCatalogRefresh models={models} />
          <div className="model-picker-toolbar">
            <div className="model-provider-tabs" role="tablist" aria-label="模型来源">
              {([
                ['all', '全部'],
                ['newtoken', '中转通道'],
                ['ark', '火山直连'],
              ] as const).map(([id, label]) => (
                <button key={id} type="button" className={provider === id ? 'active' : ''} onClick={() => setProvider(id)}>{label}</button>
              ))}
            </div>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索模型或渠道" aria-label="搜索模型或渠道" />
          </div>

          <div className="model-family-list">
            {families.map((family) => {
              const current = family.channels.find((channel) => channel.id === value);
              const channel = current || defaultChannel(family.channels);
              return (
                <article key={family.id} className={`model-family-row${current ? ' active' : ''}`}>
                  <button type="button" className="model-family-summary" onClick={() => choose(channel.id)} disabled={!channel.configured}>
                    <span>
                      <strong>{channel.familyLabel || channel.label}</strong>
                      <small>{memberPriceText(displayVideoDescription(channel), member)}</small>
                    </span>
                    <span className="family-quick-facts">
                      <b>{memberPriceText(derivedSecondPrice(channel) || formatPrice(channel), member)}</b>
                      <em className={successClass(channel.successRate)}>{successText(channel.successRate)}</em>
                    </span>
                  </button>
                  <label className="compact-channel-picker">
                    <span>{family.channels.length} 个渠道</span>
                    <select value={channel.id} onChange={(event) => choose(event.target.value)}>
                      {family.channels.map((item) => (
                        <option key={item.id} value={item.id} disabled={!item.configured}>
                          {`${providerName(item)} · `}
                          {displayVideoChannel(item, models)}
                          {` · ${memberPriceText(derivedSecondPrice(item) || formatPrice(item), member)}`}
                          {comparablePriceHint(item) ? ` · ${memberPriceText(comparablePriceHint(item) || "", member)}` : ''}
                          {` · ${successText(item.successRate)}`}
                          {item.accountAvailability === 'available' ? item.provider === 'zongheng' ? ' · 目录可选' : ' · 可用' : ''}
                          {item.provider === 'zongheng' ? ' · 未实测' : ''}
                          {!item.configured ? ' · 暂不可选，请刷新模型' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </article>
              );
            })}
            {families.length === 0 && <div className="model-picker-empty">没有符合条件的模型</div>}
          </div>

          <div className="model-picker-footer">
            <span>默认只显示当前已配置且可用的模型；价格和成功率均为参考值。</span>
            {unavailableCount > 0 && (
              <button type="button" className="btn ghost small" onClick={() => setShowUnavailable((current) => !current)}>
                {showUnavailable ? '隐藏不可用配置' : `显示不可用配置（${unavailableCount}）`}
              </button>
            )}
          </div>
        </section>
      )}

      {selected.priceNote && (
        <details className="selected-model-note">
          <summary>价格与渠道说明</summary>
          <p>{memberPriceText(selected.priceNote, member)}</p>
        </details>
      )}
    </div>
  );
}
