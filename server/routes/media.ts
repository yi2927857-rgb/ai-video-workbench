import { Router } from 'express';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { archiveFilePath, deleteVideoArchive, getVideoArchive, listVideoArchives, retryVideoArchive } from '../services/video-archive.ts';
import { getTaskHistory } from '../services/task-history-store.ts';
import { getExpenseByTaskId } from '../services/billing-store.ts';
import { deleteImageArchive, getImageArchive, imageArchiveFilePath, listImageArchives, retryImageArchive } from '../services/image-archive.ts';

export const mediaRouter = Router();

function ownerId(res: { locals: { user?: { id?: string } } }): string {
  return String(res.locals.user?.id || 'owner');
}

mediaRouter.get('/archive', (_req, res) => {
  const owner = ownerId(res);
  const scope = res.locals.scope as string | undefined;
  const videos = listVideoArchives(owner).map((video) => {
    const history = getTaskHistory(owner, video.taskId);
    const billing = getExpenseByTaskId(video.taskId, scope);
    return {
      ...video,
      modelId: video.modelId || history?.modelId || billing?.modelId,
      modelLabel: video.modelLabel || history?.modelLabel || billing?.modelLabel,
      prompt: video.prompt || history?.prompt,
      projectId: video.projectId || history?.projectId,
      projectName: video.projectName || history?.projectName,
      nodeId: video.nodeId || history?.nodeId,
      durationSeconds: video.durationSeconds || history?.durationSeconds || billing?.durationSeconds,
      ratio: video.ratio || history?.ratio,
      resolution: video.resolution || history?.resolution,
      estimatedPoints: video.estimatedPoints ?? history?.estimatedPoints ?? billing?.estimatedAmount ?? billing?.amount,
      actualPoints: video.actualPoints ?? history?.actualPoints ?? billing?.actualAmount,
      coverUrl: video.coverUrl || history?.coverUrl,
    };
  });
  res.json({ videos });
});

mediaRouter.get('/archive/:id/file', (req, res) => {
  const entry = getVideoArchive(ownerId(res), req.params.id);
  if (!entry || entry.status !== 'ready') return res.status(404).json({ error: '本地视频不存在或仍在保存' });
  res.sendFile(archiveFilePath(ownerId(res), entry));
});

mediaRouter.delete('/archive/:id', async (req, res) => {
  if (!await deleteVideoArchive(ownerId(res), req.params.id)) return res.status(404).json({ error: '本地视频不存在' });
  res.json({ ok: true });
});

mediaRouter.post('/archive/:id/retry', (req, res) => {
  if (!retryVideoArchive(ownerId(res), req.params.id)) return res.status(409).json({ error: '视频副本无法重试：上游临时链接可能已失效' });
  res.json({ ok: true });
});

mediaRouter.get('/image-archive', (_req, res) => {
  const owner = ownerId(res);
  res.json({ images: listImageArchives(owner) });
});

mediaRouter.get('/image-archive/:id/file', (req, res) => {
  const entry = getImageArchive(ownerId(res), req.params.id);
  if (!entry || entry.status !== 'ready') return res.status(404).json({ error: '本地图片不存在或仍在保存' });
  if (entry.mimeType) res.type(entry.mimeType);
  res.sendFile(imageArchiveFilePath(ownerId(res), entry));
});

mediaRouter.delete('/image-archive/:id', async (req, res) => {
  if (!await deleteImageArchive(ownerId(res), req.params.id)) return res.status(404).json({ error: '本地图片不存在' });
  res.json({ ok: true });
});

mediaRouter.post('/image-archive/:id/retry', (req, res) => {
  if (!retryImageArchive(ownerId(res), req.params.id)) return res.status(409).json({ error: '图片副本无法重试：上游临时链接可能已失效' });
  res.json({ ok: true });
});

const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

function safeName(value: unknown) {
  const base = typeof value === 'string' ? value : '生成视频';
  return base.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || '生成视频';
}

async function runFfmpeg(input: string, output: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', ['-y', '-i', input, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', output], { windowsHide: true });
    let errorOutput = '';
    child.stderr.on('data', (chunk) => { errorOutput += String(chunk); });
    child.on('error', (error) => reject(error));
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(errorOutput.slice(-600) || `ffmpeg 退出码 ${code}`)));
  });
}

/** 将画布中的远程视频临时转为 MP3 并下载；不调用任何视频生成服务。 */
mediaRouter.post('/extract-audio', async (req, res) => {
  const videoUrl = typeof req.body?.videoUrl === 'string' ? req.body.videoUrl : '';
  if (!/^https?:\/\//i.test(videoUrl)) return res.status(400).json({ error: '请选择有效的视频链接' });
  const jobDir = path.join(os.tmpdir(), `ai-video-audio-${randomUUID()}`);
  const inputPath = path.join(jobDir, 'input.mp4');
  const outputPath = path.join(jobDir, 'audio.mp3');
  try {
    await fs.mkdir(jobDir, { recursive: true });
    const response = await fetch(videoUrl, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok || !response.body) throw new Error(`视频下载失败（HTTP ${response.status}）`);
    const size = Number(response.headers.get('content-length') || 0);
    if (size > MAX_VIDEO_BYTES) throw new Error('视频超过 500MB，无法在本机分离音频');
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > MAX_VIDEO_BYTES) throw new Error('视频超过 500MB，无法在本机分离音频');
      chunks.push(chunk);
    }
    await fs.writeFile(inputPath, Buffer.concat(chunks));
    await runFfmpeg(inputPath, outputPath);
    const audio = await fs.readFile(outputPath);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName(req.body?.fileName)}-音频.mp3`)}`);
    res.send(audio);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? `音频分离失败：${error.message}` : '音频分离失败' });
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
  }
});
