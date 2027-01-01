import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectAssetFile, storeLegacyDataUrl, storeProjectAsset } from './project-assets.ts';

const ROOT = path.resolve(process.cwd(), 'data', 'projects');

export interface ProjectSnapshot {
  nodes: unknown[];
  edges: unknown[];
  viewport?: { x: number; y: number; zoom: number };
}

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  nodeCount: number;
  revision: number;
  sharedWithTeam?: boolean;
  snapshot: ProjectSnapshot;
}

function ownerDirectory(ownerId: string): string {
  const safe = ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'owner';
  return path.join(ROOT, safe);
}

function projectPath(ownerId: string, projectId: string): string {
  if (!/^proj-[a-zA-Z0-9-]+$/.test(projectId)) throw new Error('项目 ID 不合法');
  return path.join(ownerDirectory(ownerId), `${projectId}.json`);
}

function normalizeSnapshot(value: unknown): ProjectSnapshot {
  if (!value || typeof value !== 'object') return { nodes: [], edges: [] };
  const data = value as { nodes?: unknown; edges?: unknown; viewport?: unknown };
  const viewport = data.viewport && typeof data.viewport === 'object'
    ? data.viewport as { x?: unknown; y?: unknown; zoom?: unknown }
    : undefined;
  return {
    nodes: Array.isArray(data.nodes) ? data.nodes : [],
    edges: Array.isArray(data.edges) ? data.edges : [],
    viewport: viewport && typeof viewport.x === 'number' && typeof viewport.y === 'number' && typeof viewport.zoom === 'number'
      ? { x: viewport.x, y: viewport.y, zoom: Math.min(2.5, Math.max(0.15, viewport.zoom)) }
      : undefined,
  };
}

function writeAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value), 'utf8');
  fs.renameSync(temp, filePath);
}

function readProject(ownerId: string, projectId: string): ProjectRecord | undefined {
  const filePath = projectPath(ownerId, projectId);
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ProjectRecord>;
    const snapshot = normalizeSnapshot(parsed.snapshot);
    return {
      id: projectId,
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : '未命名项目',
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      nodeCount: snapshot.nodes.length,
      revision: typeof parsed.revision === 'number' && Number.isSafeInteger(parsed.revision) ? parsed.revision : 0,
      sharedWithTeam: parsed.sharedWithTeam === true,
      snapshot,
    };
  } catch {
    return undefined;
  }
}

export function listProjects(ownerId: string): Omit<ProjectRecord, 'snapshot'>[] {
  const directory = ownerDirectory(ownerId);
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory)
    .filter((name) => /^proj-[a-zA-Z0-9-]+\.json$/.test(name))
    .map((name) => readProject(ownerId, name.slice(0, -5)))
    .filter((item): item is ProjectRecord => !!item)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(({ snapshot: _snapshot, ...meta }) => meta);
}

export function createProject(ownerId: string, name: string, snapshot?: unknown): ProjectRecord {
  const now = new Date().toISOString();
  const normalized = normalizeSnapshot(snapshot);
  const record: ProjectRecord = {
    id: `proj-${Date.now()}-${randomUUID().slice(0, 8)}`,
    name: name.trim().slice(0, 80) || '未命名项目',
    createdAt: now,
    updatedAt: now,
    nodeCount: normalized.nodes.length,
    revision: 0,
    snapshot: normalized,
  };
  // A copied project must own its media. Otherwise deleting its source would
  // leave apparently valid thumbnails that fail at generation time.
  const relocate = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const asset = value as Record<string, unknown>;
    const url = typeof asset.src === 'string' ? asset.src : typeof asset.data === 'string' ? asset.data : '';
    const match = /^\/api\/projects\/(proj-[a-zA-Z0-9-]+)\/assets\/([a-f0-9]{64}\.[a-z0-9]+)$/.exec(url);
    if (!match || match[1] === record.id) return;
    const source = projectAssetFile(ownerId, match[1], match[2]);
    if (!source) throw new Error('复制项目失败：源素材文件缺失，原项目未改动');
    const copied = storeProjectAsset(ownerId, record.id, fs.readFileSync(source.file), source.mime);
    asset.src = copied.url;
    delete asset.data;
  };
  for (const node of normalized.nodes) {
    if (!node || typeof node !== 'object') continue;
    const data = (node as { data?: unknown }).data;
    relocate(data);
    if (!data || typeof data !== 'object') continue;
    const refs = (data as { references?: unknown }).references;
    if (Array.isArray(refs)) refs.forEach(relocate);
    else if (refs && typeof refs === 'object') {
      for (const key of ['images', 'audios', 'videos']) {
        const items = (refs as Record<string, unknown>)[key];
        if (Array.isArray(items)) items.forEach(relocate);
      }
    }
  }
  writeAtomic(projectPath(ownerId, record.id), record);
  return record;
}

export function getProject(ownerId: string, projectId: string): ProjectRecord | undefined {
  const record = readProject(ownerId, projectId);
  if (!record) return undefined;
  let changed = false;
  const convertAsset = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const asset = value as Record<string, unknown>;
    const dataUrl = typeof asset.data === 'string' && asset.data.startsWith('data:') ? asset.data
      : typeof asset.src === 'string' && asset.src.startsWith('data:') ? asset.src : '';
    if (!dataUrl) return;
    const url = storeLegacyDataUrl(ownerId, projectId, dataUrl);
    if (!url) return;
    asset.src = url;
    delete asset.data;
    changed = true;
  };
  for (const node of record.snapshot.nodes) {
    if (!node || typeof node !== 'object') continue;
    const data = (node as { data?: unknown }).data;
    convertAsset(data);
    if (!data || typeof data !== 'object') continue;
    const references = (data as { references?: unknown }).references;
    if (Array.isArray(references)) references.forEach(convertAsset);
    else if (references && typeof references === 'object') {
      const groups = references as Record<string, unknown>;
      for (const key of ['images', 'audios', 'videos']) if (Array.isArray(groups[key])) groups[key].forEach(convertAsset);
    }
  }
  if (changed) {
    const file = projectPath(ownerId, projectId);
    // Keep the exact legacy JSON even if a later write or asset read fails.
    const backup = `${file}.legacy.bak`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    writeAtomic(file, record);
  }
  return record;
}

export function saveProject(ownerId: string, projectId: string, snapshot: unknown, expectedRevision: number): ProjectRecord | undefined {
  const current = getProject(ownerId, projectId);
  if (!current) return undefined;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== current.revision) throw new Error('REVISION_CONFLICT');
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray((snapshot as ProjectSnapshot).nodes) || !Array.isArray((snapshot as ProjectSnapshot).edges)) throw new Error('INVALID_SNAPSHOT');
  const normalized = normalizeSnapshot(snapshot);
  if (JSON.stringify(normalized) === JSON.stringify(current.snapshot)) return current;
  const record = {
    ...current,
    revision: current.revision + 1,
    updatedAt: new Date().toISOString(),
    nodeCount: normalized.nodes.length,
    snapshot: normalized,
  };
  writeAtomic(projectPath(ownerId, projectId), record);
  return record;
}

export function renameProject(ownerId: string, projectId: string, name: string): ProjectRecord | undefined {
  const current = readProject(ownerId, projectId);
  if (!current) return undefined;
  const record = { ...current, name: name.trim().slice(0, 80) || current.name, updatedAt: new Date().toISOString() };
  writeAtomic(projectPath(ownerId, projectId), record);
  return record;
}

export function shareProject(ownerId: string, projectId: string, sharedWithTeam: boolean): ProjectRecord | undefined {
  const current = readProject(ownerId, projectId);
  if (!current) return undefined;
  const record = { ...current, sharedWithTeam };
  writeAtomic(projectPath(ownerId, projectId), record);
  return record;
}

export function deleteProject(ownerId: string, projectId: string): boolean {
  const filePath = projectPath(ownerId, projectId);
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);
  return true;
}
