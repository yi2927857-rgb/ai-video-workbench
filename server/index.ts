import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { videoRouter } from './routes/video.ts';
import { imageRouter } from './routes/image.ts';
import { assetsRouter } from './routes/assets.ts';
import { mediaRouter } from './routes/media.ts';
import { billingRouter } from './routes/billing.ts';
import { authRouter } from './routes/auth.ts';
import { projectsRouter } from './routes/projects.ts';
import { tasksRouter } from './routes/tasks.ts';
import { enhancementRouter } from './routes/enhancement.ts';
import { videoToolsRouter } from './routes/video-tools.ts';
import { depthRouter } from './routes/depth.ts';
import { audioGenerationRouter } from './routes/audio-generation.ts';
import { settingsRouter } from './routes/settings.ts';
import { enhancements } from './services/video-enhancement.ts';
import { requireUser } from './middleware/auth.ts';
import { adminImageConcurrency, videoGenerationCooldown } from './middleware/generation-rate-limit.ts';
import { generationSubmissionGuard } from './middleware/generation-submission.ts';
import { listNewTokenAccounts } from './services/newtoken-client.ts';
import { getEffectiveArkConfig } from './services/api-settings.ts';
import { resumePendingArchives } from './services/video-archive.ts';
import { resumePendingImageArchives } from './services/image-archive.ts';
import { startImageTaskRecovery } from './services/image-task-recovery.ts';
import { startVideoTaskRecovery } from './services/video-task-recovery.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
resumePendingArchives();
resumePendingImageArchives();
startImageTaskRecovery();
startVideoTaskRecovery();
enhancements.startRecovery();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
// 参考图片/音频/视频以 base64 data URL 随 JSON 传输；视频上限由 image-upload.ts 统一校验。
app.use(express.json({ limit: '250mb' }));

// JSON 体积超限时返回中文提示
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.too.large') {
    return res.status(413).json({ error: '请求体过大：参考素材总体积超出限制，请减少或压缩素材后重试' });
  }
  next(err);
});

/** GET /api/health —— 健康检查 */
app.get('/api/health', (_req, res) => {
  const arkKeyConfigured = !!getEffectiveArkConfig().apiKey;
  const relayAccountCount = listNewTokenAccounts().length;
  res.json({
    ok: true,
    name: 'ai-video-workbench',
    arkKeyConfigured,
    relayConfigured: relayAccountCount > 0,
    relayAccountCount,
    serverTime: new Date().toISOString(),
  });
});

app.use('/api/auth', authRouter);
app.use('/api/settings', requireUser, settingsRouter);
app.get('/api/depth/health', (_req, res) => res.json({ ok: true, name: 'ai-workbench-local-depth', version: 5, depthQualityVersion: 1, depthProgressVersion: 2, userDepthEnabled: true }));
app.use('/api/depth', requireUser, depthRouter);
app.get('/api/video-tools/health', (_req, res) => res.json({ ok: true, videoTools: true, version: 1 }));
app.use('/api/video-tools', requireUser, videoToolsRouter);

const ownerVideo = express.Router();
const ownerImage = express.Router();
ownerVideo.use(generationSubmissionGuard('video'), videoGenerationCooldown, videoRouter);
ownerImage.use(generationSubmissionGuard('image'), adminImageConcurrency, imageRouter);
app.use('/api/video', requireUser, ownerVideo);
app.use('/api/image', requireUser, ownerImage);
app.use('/api/assets', requireUser, assetsRouter);
app.use('/api/media', requireUser, mediaRouter);
app.use('/api/billing', requireUser, billingRouter);
app.use('/api/projects', requireUser, projectsRouter);
app.use('/api/tasks', requireUser, tasksRouter);
app.use('/api/enhancement', requireUser, enhancementRouter);
app.use('/api/audio-generation', requireUser, audioGenerationRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API 不存在' });
});

// 生产模式：托管前端构建产物 dist/（先 npm run build 再访问 :3001）
const distDir = path.resolve(__dirname, '../dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const port = Number(process.env.PORT) || 3001;
app.listen(port, '0.0.0.0', () => {
  const arkStatus = getEffectiveArkConfig().apiKey ? '已配置' : '未配置（可在页面右上角「API 设置」中填写）';
  const relayCount = listNewTokenAccounts().length;
  console.log(`[workbench] AI 视频工作台已启动: http://127.0.0.1:${port}`);
  const lanAddresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((item): item is os.NetworkInterfaceInfo => !!item && item.family === 'IPv4' && !item.internal)
    .map((item) => `http://${item.address}:${port}`);
  for (const address of lanAddresses) console.log(`[workbench] 局域网访问: ${address}`);
  console.log(`[workbench] 中转 API 通道: ${relayCount > 0 ? `已配置 ${relayCount} 个` : '未配置（打开页面后点击右上角「API 设置」即可配置）'}`);
  console.log(`[workbench] 火山方舟直连: ${arkStatus}`);
});
