import { Router, type Request, type Response } from 'express';
import {
  createVirtualPersonAsset,
  getVirtualPersonAsset,
  ensureAssetGroup,
  isAssetApiReal,
} from '../services/asset-client.ts';
import { isTosConfigured, uploadPersonImage } from '../services/tos-upload.ts';
import { validateImageDataUrl } from '../services/image-upload.ts';

export const assetsRouter = Router();

function fail(res: Response, status: number, message: string) {
  res.status(status).json({ error: message });
}

/** GET /api/assets/status —— 资产 API 模式（real / mock）与 TOS 配置状态 */
assetsRouter.get('/status', (_req: Request, res: Response) => {
  res.json({ real: isAssetApiReal(), tosConfigured: isTosConfigured() });
});

/**
 * POST /api/assets/persons —— 提交 AI 虚拟人物认证
 * 真实模式链路：本地图片(dataURL) → TOS 私有桶 → 临时签名 URL → CreateAssetGroup(AIGC, 复用) → CreateAsset
 */
assetsRouter.post('/persons', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as { name?: string; image?: string; url?: string };
    const personName = (body.name || '').trim();
    if (!personName) return fail(res, 400, '人物名称不能为空');
    if (personName.length > 50) return fail(res, 400, '人物名称过长（最多 50 字）');

    if (!isAssetApiReal()) {
      // —— MOCK 模式（未配置 AK/SK）：不实际上传/创建 ——
      const result = await createVirtualPersonAsset({ name: personName, url: null });
      return res.json(result);
    }

    // —— 真实模式 ——
    // 1) 素材 URL：优先使用调用方提供的公网 URL；否则走 TOS 上传本地图片
    let assetUrl = (body.url || '').trim();
    if (!assetUrl) {
      const image = body.image || '';
      if (!image) return fail(res, 400, '真实模式需要提供本地图片（image）或公网图片 URL（url）');
      const v = validateImageDataUrl(image);
      if (!v.ok) return fail(res, 400, v.error);
      const mime = /^data:(image\/[a-z0-9.+-]+);/.exec(v.dataUrl)?.[1] || 'image/png';
      const raw = v.dataUrl.split(',')[1] || '';
      const buffer = Buffer.from(raw, 'base64');
      const upload = await uploadPersonImage(buffer, mime, `${personName}.png`);
      if (!upload.ok) return fail(res, 400, upload.error);
      assetUrl = upload.url;
    }

    // 2) 确保 AIGC 素材组（复用已保存 GroupId）
    const { groupId } = await ensureAssetGroup();

    // 3) CreateAsset
    const result = await createVirtualPersonAsset({ name: personName, url: assetUrl });
    return res.json({ ...result, groupId });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '未知错误';
    console.error('[assets] create person failed:', msg);
    fail(res, 502, `提交虚拟人物认证失败：${msg}`);
  }
});

/** GET /api/assets/persons/:assetId —— 查询素材状态（GetAsset） */
assetsRouter.get('/persons/:assetId', async (req: Request, res: Response) => {
  try {
    const result = await getVirtualPersonAsset(req.params.assetId);
    if (result.error && !result.assetId) {
      return res.status(404).json(result);
    }
    res.json(result);
  } catch (err) {
    console.error('[assets] get person failed:', err);
    fail(res, 500, '服务器内部错误，请查看控制台日志');
  }
});
