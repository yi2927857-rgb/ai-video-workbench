import { Router, type Request, type Response } from 'express';
import {
  getPublicApiSettings,
  isValidHttpUrl,
  loadApiSettings,
  normalizeBaseUrl,
  saveApiSettings,
  type SaveApiSettingsInput,
} from '../services/api-settings.ts';
import { clearNewTokenModelCache } from '../services/newtoken-client.ts';

export const settingsRouter = Router();

/** GET /api/settings —— 获取脱敏后的 API 配置（绝不返回明文 Key） */
settingsRouter.get('/', (_req: Request, res: Response) => {
  res.json(getPublicApiSettings());
});

/** PUT /api/settings —— 保存 API 配置并立即刷新模型目录缓存 */
settingsRouter.put('/', (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as SaveApiSettingsInput;
    saveApiSettings(body);
    clearNewTokenModelCache();
    res.json(getPublicApiSettings());
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '保存 API 设置失败' });
  }
});

/** POST /api/settings/test —— 只读探测 /models 验证通道连通性（不产生任何生成费用） */
settingsRouter.post('/test', async (req: Request, res: Response) => {
  const rawBaseUrl = typeof req.body?.baseUrl === 'string' ? normalizeBaseUrl(req.body.baseUrl) : '';
  const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : '';
  let apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';

  if (!apiKey && channelId) {
    const stored = loadApiSettings().relayChannels.find((item) => item.id === channelId);
    apiKey = stored?.apiKey || '';
  }

  if (!rawBaseUrl || !isValidHttpUrl(rawBaseUrl)) {
    res.status(400).json({ ok: false, error: '请先填写有效的 Base URL（以 http:// 或 https:// 开头）' });
    return;
  }
  if (!apiKey) {
    res.status(400).json({ ok: false, error: '请先填写 API Key' });
    return;
  }

  const endpoint = `${rawBaseUrl}/models`;
  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let parsed: { data?: Array<{ id?: string }>; error?: { message?: string }; message?: string } | null = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const detail = parsed?.error?.message || parsed?.message || response.statusText || '请求失败';
      res.json({
        ok: false,
        status: response.status,
        error: `连接失败 [${response.status}]：${detail}`,
      });
      return;
    }

    const ids = Array.isArray(parsed?.data)
      ? parsed.data.map((item) => item?.id).filter((id): id is string => typeof id === 'string' && !!id)
      : [];
    res.json({
      ok: true,
      status: response.status,
      modelCount: ids.length,
      sampleModels: ids.slice(0, 6),
    });
  } catch (error) {
    res.json({
      ok: false,
      error: error instanceof Error ? `网络请求失败：${error.message}` : '网络请求失败，请检查 Base URL 是否可达',
    });
  }
});
