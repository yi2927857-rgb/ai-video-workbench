import { Router, raw } from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getProject } from '../services/project-store.ts';
import { projectAssetFile } from '../services/project-assets.ts';
import { archiveFilePath, getVideoArchive, getReadyArchiveByTask } from '../services/video-archive.ts';
import { getVideoToolSource, listVideoToolOutputs, processVideoTool, registerVideoToolSource, videoToolOutputFile, videoToolSourceFile, VIDEO_TOOL_MAX_BYTES } from '../services/video-tools.ts';

export const videoToolsRouter = Router();
videoToolsRouter.use((req, res, next) => {
  if (req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.get('host')) return res.status(403).json({ error: '请从工作台页面操作' }); }
    catch { return res.status(403).json({ error: '请求来源无效' }); }
  }
  next();
});
videoToolsRouter.post('/resolve', async (req, res) => {
  const owner = res.locals.user.id;
  try {
    const { archiveId, taskId, videoUrl, label } = req.body || {};
    let file: string | undefined, originalTask = '', enhancementSourceId: string | undefined;
    if (typeof archiveId === 'string' || typeof taskId === 'string') {
      const archive = typeof archiveId === 'string' ? getVideoArchive(owner, archiveId) : getReadyArchiveByTask(owner, taskId);
      if (archive?.status === 'ready' && (!taskId || archive.taskId === taskId)) { file = archiveFilePath(owner, archive); originalTask = archive.taskId; enhancementSourceId = archive.id; }
    }
    if (!file && typeof videoUrl === 'string') {
      const project = /^\/api\/projects\/(proj-[a-zA-Z0-9-]+)\/assets\/([a-f0-9]{64}\.[a-z0-9]+)$/.exec(videoUrl);
      const archive = /^\/api\/media\/archive\/([a-f0-9]{24})\/file$/.exec(videoUrl);
      const tool = /^\/api\/video-tools\/sources\/([a-f0-9]{24})\/file$/.exec(videoUrl);
      const output = /^\/api\/video-tools\/outputs\/([a-f0-9]{24})\/([a-f0-9]{32})\/file$/.exec(videoUrl);
      if (project && getProject(owner, project[1])) { const asset = projectAssetFile(owner, project[1], project[2]); if (asset?.mime.startsWith('video/')) file = asset.file; }
      else if (archive) { const entry = getVideoArchive(owner, archive[1]); if (entry?.status === 'ready') { file = archiveFilePath(owner, entry); originalTask = entry.taskId; enhancementSourceId = entry.id; } }
      else if (tool && getVideoToolSource(owner, tool[1])) return res.json({ source: getVideoToolSource(owner, tool[1]) });
      else if (output) { const item = videoToolOutputFile(owner, output[1], output[2]); if (item.meta.mime === 'video/mp4') file = item.file; }
    }
    if (!file) return res.status(409).json({ error: '原视频尚未保存或不属于此账号，请等待归档完成；不支持任意外部网址下载' });
    res.json({ source: { ...await registerVideoToolSource(owner, file, typeof label === 'string' ? label : '当前视频', originalTask), enhancementSourceId } });
  } catch (error) { res.status(400).json({ error: (error as Error).message }); }
});
videoToolsRouter.post('/upload', raw({ type: 'application/octet-stream', limit: VIDEO_TOOL_MAX_BYTES }), async (req, res) => {
  const temporary = path.join(os.tmpdir(), `workbench-video-tools-${randomUUID()}`);
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length || req.body.length > VIDEO_TOOL_MAX_BYTES) throw new Error('上传视频为空或超过200MiB');
    const mime = req.get('X-Video-Mime') || '';
    const extension = ({ 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi' } as Record<string, string>)[mime];
    if (!extension) throw new Error('请上传MP4、WebM、MOV、MKV或AVI视频');
    await fs.mkdir(temporary); const file = path.join(temporary, `input.${extension}`); await fs.writeFile(file, req.body);
    res.json({ source: await registerVideoToolSource(res.locals.user.id, file, '导入视频') });
  } catch (error) { res.status(400).json({ error: (error as Error).message }); }
  finally { await fs.rm(temporary, { recursive: true, force: true }).catch(() => {}); }
});
videoToolsRouter.get('/sources/:id/file', (req, res) => {
  try { res.sendFile(videoToolSourceFile(res.locals.user.id, req.params.id)); }
  catch { res.status(404).json({ error: '视频不存在或不属于此账号' }); }
});
videoToolsRouter.post('/sources/:id/process', async (req, res) => {
  try { res.json({ output: await processVideoTool(res.locals.user.id, req.params.id, req.body || {}) }); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); }
});
videoToolsRouter.get('/sources/:id/outputs', (req, res) => {
  try { res.json({ outputs: listVideoToolOutputs(res.locals.user.id, req.params.id) }); }
  catch { res.status(400).json({ error: '处理结果暂时无法读取，未改动原文件' }); }
});
videoToolsRouter.get('/outputs/:id/:outputId/file', (req, res) => {
  try { const output = videoToolOutputFile(res.locals.user.id, req.params.id, req.params.outputId); res.type(output.meta.mime); res.sendFile(output.file); }
  catch { res.status(404).json({ error: '处理结果不存在或不属于此账号' }); }
});
