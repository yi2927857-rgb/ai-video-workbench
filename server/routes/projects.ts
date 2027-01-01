import { Router, raw, type Request, type Response } from 'express';
import { createProject, deleteProject, getProject, listProjects, renameProject, saveProject, shareProject } from '../services/project-store.ts';
import { projectAssetFile, storeProjectAsset } from '../services/project-assets.ts';
import { getUserById, listUsers } from '../services/user-store.ts';
import { archiveFilePath, getReadyArchiveByTask } from '../services/video-archive.ts';

export const projectsRouter = Router();

function ownerId(res: Response): string {
  return String(res.locals.user?.id || 'owner');
}

function isTeamMember(id: string): boolean {
  if (id === 'owner') return true;
  const user = getUserById(id);
  return user?.active === true && user.teamMember === true;
}

function teamOwners() {
  return [{ id: 'owner', name: '管理员' }, ...listUsers().filter(user => user.active && user.teamMember)];
}

function readProjectAccess(res: Response, id: string) {
  if (!/^proj-[a-zA-Z0-9-]+$/.test(id)) return undefined;
  const viewer = ownerId(res);
  const owned = getProject(viewer, id);
  if (owned) return { project: owned, owner: viewer, readOnly: false, isOwner: true, ownerName: getUserById(viewer)?.name };
  if (!isTeamMember(viewer)) return undefined;
  for (const member of teamOwners()) {
    if (member.id === viewer || !listProjects(member.id).some(project => project.id === id && project.sharedWithTeam)) continue;
    const project = getProject(member.id, id);
    if (project?.sharedWithTeam) return { project, owner: member.id, readOnly: false, isOwner: false, ownerName: member.name };
  }
}

projectsRouter.get('/', (_req: Request, res: Response) => {
  const viewer = ownerId(res);
  const canShare = isTeamMember(viewer);
  const owned = listProjects(viewer).map(project => ({ ...project, isOwner: true, canShare, ownerName: getUserById(viewer)?.name }));
  const shared = canShare ? teamOwners().filter(member => member.id !== viewer).flatMap(member =>
    listProjects(member.id).filter(project => project.sharedWithTeam).map(project => ({ ...project, readOnly: false, isOwner: false, canShare: false, ownerName: member.name }))) : [];
  res.json({ projects: [...owned, ...shared] });
});

projectsRouter.post('/', (req: Request, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name : '';
  const project = createProject(ownerId(res), name, req.body?.snapshot);
  res.status(201).json({ project });
});

projectsRouter.get('/:id', (req: Request, res: Response) => {
  const access = readProjectAccess(res, req.params.id);
  if (!access) return res.status(404).json({ error: '项目不存在或已删除' });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ project: { ...access.project, readOnly: access.readOnly, isOwner: access.isOwner, ownerName: access.ownerName, canShare: access.isOwner && isTeamMember(access.owner) } });
});

projectsRouter.post('/:id/assets', raw({ type: 'application/octet-stream', limit: '250mb' }), (req: Request, res: Response) => {
  const access = readProjectAccess(res, req.params.id);
  if (!access) return res.status(404).json({ error: '项目不存在或已删除' });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: '缺少素材文件' });
  try {
    const asset = storeProjectAsset(access.owner, req.params.id, req.body, req.header('X-Asset-Mime') || '');
    return res.status(201).json(asset);
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : '素材上传失败' });
  }
});

projectsRouter.get('/:id/assets/:assetId', (req: Request, res: Response) => {
  const access = readProjectAccess(res, req.params.id);
  if (!access) return res.status(404).end();
  res.setHeader('Cache-Control', 'private, no-store');
  const resultNode = /^result-([a-zA-Z0-9_-]+)$/.exec(req.params.assetId);
  if (resultNode) {
    const node = (access.project.snapshot.nodes as Array<{ id?: string; data?: { taskId?: string } }>).find(node => node?.id === resultNode[1]);
    const video = node?.data?.taskId && getReadyArchiveByTask(access.owner, node.data.taskId);
    if (!video) return res.status(404).end();
    return res.type('video/mp4').sendFile(archiveFilePath(access.owner, video));
  }
  const asset = projectAssetFile(access.owner, req.params.id, req.params.assetId);
  if (!asset) return res.status(404).end();
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type(asset.mime);
  return res.sendFile(asset.file);
});

projectsRouter.put('/:id/canvas', (req: Request, res: Response) => {
  try {
    const access = readProjectAccess(res, req.params.id);
    if (!access) return res.status(404).json({ error: '项目不存在或已删除' });
    const project = saveProject(access.owner, req.params.id, req.body?.snapshot, req.body?.expectedRevision);
    if (!project) return res.status(404).json({ error: '项目不存在或已删除' });
    return res.json({ project: { id: project.id, name: project.name, updatedAt: project.updatedAt, nodeCount: project.nodeCount, revision: project.revision } });
  } catch (error) {
    if (error instanceof Error && error.message === 'REVISION_CONFLICT') return res.status(409).json({ error: '项目已在其他页面更新。当前修改未覆盖对方版本，请先备份提示词再刷新。' });
    if (error instanceof Error && error.message === 'INVALID_SNAPSHOT') return res.status(400).json({ error: '画布数据格式错误，原项目未改动' });
    throw error;
  }
});

projectsRouter.patch('/:id', (req: Request, res: Response) => {
  if (typeof req.body?.sharedWithTeam === 'boolean') {
    const viewer = ownerId(res);
    if (!isTeamMember(viewer)) return res.status(403).json({ error: '仅团队成员可共享项目' });
    const project = shareProject(viewer, req.params.id, req.body.sharedWithTeam);
    if (!project) return res.status(404).json({ error: '项目不存在或已删除' });
    const { snapshot: _snapshot, ...metadata } = project;
    return res.json({ project: { ...metadata, canShare: true, ownerName: getUserById(viewer)?.name } });
  }
  const name = typeof req.body?.name === 'string' ? req.body.name : '';
  if (!name.trim()) return res.status(400).json({ error: '项目名称不能为空' });
  const project = renameProject(ownerId(res), req.params.id, name);
  if (!project) return res.status(404).json({ error: '项目不存在或已删除' });
  res.json({ project });
});

projectsRouter.delete('/:id', (req: Request, res: Response) => {
  if (!deleteProject(ownerId(res), req.params.id)) return res.status(404).json({ error: '项目不存在或已删除' });
  res.json({ ok: true });
});
