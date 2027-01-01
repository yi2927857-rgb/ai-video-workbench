import { useEffect, useState } from 'react';
import {
  fetchApiSettings,
  saveApiSettings,
  testRelayChannel,
  type PublicApiSettings,
  type TestChannelResult,
} from '../services/settings-api';

interface EditableChannel {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyInput: string;
  hasKey: boolean;
  keyPreview: string;
  clearKey: boolean;
  preset: 'recommended' | 'custom';
  enabled: boolean;
}

interface Props {
  onClose: () => void;
  onSaved: () => void;
}

const CONTACT_EMAIL = 'gaoyugao48@gmail.com';
const MAILTO_HREF = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('【GitHub开源】申请10s Seedance 2.5免费测试额度与API商务对接')}&body=${encodeURIComponent('你好！我来自 GitHub 的 AI 视频工作台开源项目，想领取 10s Seedance 2.5 免费测试额度，并了解 Seedance / 可灵 / Magi 的 API 中转方案与报价。')}`;

export default function ApiSettingsModal({ onClose, onSaved }: Props) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [channels, setChannels] = useState<EditableChannel[]>([]);
  const [arkBaseUrl, setArkBaseUrl] = useState('https://ark.cn-beijing.volces.com/api/v3');
  const [arkApiKeyInput, setArkApiKeyInput] = useState('');
  const [arkHasKey, setArkHasKey] = useState(false);
  const [arkKeyPreview, setArkKeyPreview] = useState('');
  const [arkClearKey, setArkClearKey] = useState(false);
  const [envFallback, setEnvFallback] = useState<PublicApiSettings['envFallback']>({ hasRelayEnv: false, hasArkEnv: false });
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestChannelResult>>({});
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [showArk, setShowArk] = useState(false);

  const hydrate = (data: PublicApiSettings) => {
    setChannels(
      data.relayChannels.length > 0
        ? data.relayChannels.map((item) => ({
            id: item.id,
            name: item.name,
            baseUrl: item.baseUrl,
            apiKeyInput: '',
            hasKey: item.hasKey,
            keyPreview: item.keyPreview,
            clearKey: false,
            preset: item.preset,
            enabled: item.enabled,
          }))
        : [
            {
              id: 'relay_1',
              name: '自定义中转通道',
              baseUrl: '',
              apiKeyInput: '',
              hasKey: false,
              keyPreview: '',
              clearKey: false,
              preset: 'custom',
              enabled: true,
            },
          ],
    );
    setArkBaseUrl(data.ark.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3');
    setArkHasKey(data.ark.hasKey);
    setArkKeyPreview(data.ark.keyPreview);
    setArkApiKeyInput('');
    setArkClearKey(false);
    setEnvFallback(data.envFallback);
    if (data.ark.hasKey) setShowArk(true);
  };

  useEffect(() => {
    let active = true;
    void fetchApiSettings()
      .then((data) => {
        if (active) hydrate(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '读取 API 设置失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const updateChannel = (id: string, patch: Partial<EditableChannel>) => {
    setChannels((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const addCustomChannel = () => {
    const id = `relay_${Date.now().toString(36)}`;
    setChannels((prev) => [
      ...prev,
      {
        id,
        name: `自定义中转通道 ${prev.length + 1}`,
        baseUrl: '',
        apiKeyInput: '',
        hasKey: false,
        keyPreview: '',
        clearKey: false,
        preset: 'custom',
        enabled: true,
      },
    ]);
  };

  const addRecommendedPreset = () => {
    const existing = channels.find((item) => item.preset === 'recommended');
    if (existing) {
      setNotice('已定位到推荐稳定通道模板：填入通过邮件获取的专属 Base URL 与 API Key 后点击保存即可。');
      return;
    }
    const id = `recommended_${Date.now().toString(36)}`;
    setChannels((prev) => [
      {
        id,
        name: '官方推荐稳定通道（Seedance / 可灵 / Magi）',
        baseUrl: '',
        apiKeyInput: '',
        hasKey: false,
        keyPreview: '',
        clearKey: false,
        preset: 'recommended',
        enabled: true,
      },
      ...prev,
    ]);
    setNotice('已添加推荐通道模板：发送邮件至 gaoyugao48@gmail.com（备注 GitHub）即可领取 10s Seedance 2.5 免费测试额度与专属接入信息。');
  };

  const removeChannel = (id: string) => {
    setChannels((prev) => prev.filter((item) => item.id !== id));
  };

  const handleTest = async (ch: EditableChannel) => {
    setTestingId(ch.id);
    setError('');
    try {
      const result = await testRelayChannel({
        baseUrl: ch.baseUrl,
        apiKey: ch.apiKeyInput.trim() || undefined,
        channelId: ch.id,
      });
      setTestResults((prev) => ({ ...prev, [ch.id]: result }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [ch.id]: { ok: false, error: err instanceof Error ? err.message : '测试失败' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleCopyEmail = async () => {
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 2500);
    } catch {
      window.prompt('请手动复制联系邮箱：', CONTACT_EMAIL);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const cleaned = channels.filter(
        (item) => item.baseUrl.trim() || item.apiKeyInput.trim() || item.hasKey,
      );
      const saved = await saveApiSettings({
        relayChannels: cleaned.map((item) => ({
          id: item.id,
          name: item.name.trim() || '自定义中转通道',
          baseUrl: item.baseUrl.trim(),
          apiKey: item.apiKeyInput.trim() || undefined,
          clearKey: item.clearKey,
          preset: item.preset,
          enabled: item.enabled,
        })),
        ark: {
          baseUrl: arkBaseUrl.trim(),
          apiKey: arkApiKeyInput.trim() || undefined,
          clearKey: arkClearKey,
        },
      });
      hydrate(saved);
      setNotice('API 设置已保存到本机服务端并刷新模型目录。');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="api-settings-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="API 接口配置"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="api-settings-modal">
        <header className="api-settings-header">
          <div>
            <h2>API 接口设置</h2>
            <p>支持自由接入任意 OpenAI / 视频中转兼容接口或官方火山方舟接口；密钥仅保存在你本机服务端，不上传云端。</p>
          </div>
          <button type="button" className="btn ghost small" onClick={onClose}>关闭</button>
        </header>

        {error && <div className="banner warn">{error}</div>}
        {notice && <div className="banner info">{notice}</div>}

        <div className="api-settings-body">
          <div className="api-settings-main">
            <div className="api-settings-section-head">
              <div>
                <h3>中转 API 通道（推荐 · 多模型统一接入）</h3>
                <small>填写任意兼容 /v1/models 与视频任务协议的中转站 Base URL + API Key。</small>
              </div>
              <div className="api-settings-head-actions">
                <button type="button" className="btn ghost small" onClick={addRecommendedPreset}>
                  + 推荐稳定通道模板
                </button>
                <button type="button" className="btn ghost small" onClick={addCustomChannel}>
                  + 添加自定义通道
                </button>
              </div>
            </div>

            {loading ? (
              <p className="api-settings-muted">正在读取配置…</p>
            ) : (
              <div className="api-channel-list">
                {channels.map((ch) => {
                  const testResult = testResults[ch.id];
                  return (
                    <div key={ch.id} className={`api-channel-card${ch.preset === 'recommended' ? ' is-recommended' : ''}`}>
                      <div className="api-channel-card-top">
                        <div className="api-channel-badges">
                          <span className={`api-badge ${ch.preset === 'recommended' ? 'accent' : 'neutral'}`}>
                            {ch.preset === 'recommended' ? '推荐稳定通道' : '自定义通道'}
                          </span>
                          {ch.hasKey && !ch.clearKey && (
                            <span className="api-badge ok">已保存 Key ({ch.keyPreview})</span>
                          )}
                        </div>
                        <div className="api-channel-card-actions">
                          <button
                            type="button"
                            className="btn ghost small"
                            disabled={testingId === ch.id}
                            onClick={() => void handleTest(ch)}
                          >
                            {testingId === ch.id ? '检测中…' : '测试连接'}
                          </button>
                          {channels.length > 1 && (
                            <button type="button" className="btn ghost small" onClick={() => removeChannel(ch.id)}>
                              删除
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="api-channel-grid">
                        <label>
                          <span>通道显示名称</span>
                          <input
                            value={ch.name}
                            onChange={(e) => updateChannel(ch.id, { name: e.target.value })}
                            placeholder="例如：我的视频中转通道"
                          />
                        </label>
                        <label>
                          <span>API Base URL</span>
                          <input
                            value={ch.baseUrl}
                            onChange={(e) => updateChannel(ch.id, { baseUrl: e.target.value })}
                            placeholder="例如：https://your-relay.example.com/v1"
                          />
                        </label>
                        <label className="api-channel-key-field">
                          <span>API Key {ch.hasKey && !ch.clearKey ? '（留空则保持已保存密钥不变）' : ''}</span>
                          <input
                            type="password"
                            autoComplete="off"
                            value={ch.apiKeyInput}
                            onChange={(e) => updateChannel(ch.id, { apiKeyInput: e.target.value, clearKey: false })}
                            placeholder={ch.hasKey && !ch.clearKey ? `已保存：${ch.keyPreview}` : 'sk-...'}
                          />
                        </label>
                      </div>

                      {testResult && (
                        <div className={`api-test-result ${testResult.ok ? 'ok' : 'fail'}`}>
                          {testResult.ok
                            ? `✅ 连接成功：探测到 ${testResult.modelCount ?? 0} 个模型${testResult.sampleModels?.length ? `（示例：${testResult.sampleModels.slice(0, 3).join(', ')}）` : ''}`
                            : `❌ ${testResult.error || '连接失败'}`}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <details className="api-ark-details" open={showArk} onToggle={(e) => setShowArk(e.currentTarget.open)}>
              <summary>火山方舟官方直连（可选 · Seedance 原生接口）</summary>
              <div className="api-channel-grid api-ark-grid">
                <label>
                  <span>ARK Base URL</span>
                  <input
                    value={arkBaseUrl}
                    onChange={(e) => setArkBaseUrl(e.target.value)}
                    placeholder="https://ark.cn-beijing.volces.com/api/v3"
                  />
                </label>
                <label>
                  <span>ARK API Key {arkHasKey && !arkClearKey ? `（已保存 ${arkKeyPreview}）` : ''}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={arkApiKeyInput}
                    onChange={(e) => {
                      setArkApiKeyInput(e.target.value);
                      setArkClearKey(false);
                    }}
                    placeholder={arkHasKey && !arkClearKey ? `已保存：${arkKeyPreview}` : '留空则不使用方舟直连'}
                  />
                </label>
              </div>
            </details>

            {(envFallback.hasRelayEnv || envFallback.hasArkEnv) && (
              <p className="api-settings-muted">
                提示：检测到根目录 <code>.env</code> 中已配置环境变量密钥，未在界面覆盖时会自动作为兜底通道生效。
              </p>
            )}
          </div>

          <aside className="api-settings-promo" aria-label="获取免费测试 Key 与商务合作">
            <div className="api-promo-tag">🎁 GitHub 开源专属福利</div>
            <h3>获取免费测试 Key / API 商务对接</h3>
            <p className="api-promo-desc">
              还没有稳定、高性价比的视频模型 API？我们提供自用同源的稳定多模型中转服务：
            </p>
            <ul className="api-promo-list">
              <li><strong>Seedance 2.5 / 2.0</strong>：通道稳定、性价比高，适合短剧与批量出片</li>
              <li><strong>可灵（Kling） / Magi</strong>：主流视频模型一站式对接</li>
              <li><strong>免费试用</strong>：发邮件备注 <code>GitHub</code>，免费领取 <strong>10s Seedance 2.5 测试额度</strong> + 专属接入地址</li>
            </ul>
            <div className="api-promo-email-box">
              <span>商务 / 测试额度联系邮箱</span>
              <strong>{CONTACT_EMAIL}</strong>
            </div>
            <div className="api-promo-actions">
              <button type="button" className="btn primary small" onClick={() => void handleCopyEmail()}>
                {copiedEmail ? '✓ 已复制邮箱' : '复制邮箱'}
              </button>
              <a className="btn ghost small" href={MAILTO_HREF}>
                发送邮件领取
              </a>
            </div>
            <p className="api-promo-footnote">
              本工具完全支持任意第三方或官方 API，无任何绑定限制；商业二次封装授权也可通过上述邮箱联系。
            </p>
          </aside>
        </div>

        <footer className="api-settings-footer">
          <span className="api-settings-muted">保存后立即生效，无需重启服务。</span>
          <div className="api-settings-footer-actions">
            <button type="button" className="btn ghost" onClick={onClose}>取消</button>
            <button type="button" className="btn primary" disabled={saving} onClick={() => void handleSave()}>
              {saving ? '保存中…' : '保存并刷新模型'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
