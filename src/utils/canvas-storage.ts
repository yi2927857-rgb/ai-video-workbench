import type { Edge, Node, Viewport } from '@xyflow/react';

const LEGACY_KEY = 'ai-video-workbench:infinite-canvas:v2';
const LEGACY_DATABASE = 'ai-video-workbench-canvas';
const LEGACY_STORE = 'snapshots';

export interface CanvasSnapshot {
  nodes: Array<Node<Record<string, unknown>>>;
  edges: Edge[];
  viewport?: Viewport;
}

function normalizeSnapshot(value: Partial<CanvasSnapshot>): CanvasSnapshot {
  const restoreMedia = (data: Record<string, unknown>) => {
    if (typeof data.data === 'string' && data.data.startsWith('data:')) data.src = data.data;
    return data;
  };
  const nodes = (Array.isArray(value.nodes) ? value.nodes : []).filter((node) => node && typeof node.id === 'string').map((node) => {
      const data = restoreMedia({ ...node.data });
      if (data.references && typeof data.references === 'object') {
        if (node.type === 'imageGenerator') {
          // Image nodes use a flat reference-image array. Older normalization
          // accidentally converted it into the video's three-bucket shape;
          // recover those saved projects from the images bucket as well.
          const saved = Array.isArray(data.references)
            ? data.references
            : (data.references as Record<string, Array<Record<string, unknown>>>).images || [];
          data.references = saved.map((asset) => restoreMedia({ ...asset }));
        } else {
          const references = data.references as Record<string, Array<Record<string, unknown>>>;
          data.references = Object.fromEntries(['images', 'audios', 'videos'].map((key) => [key, (references[key] || []).map((asset) => restoreMedia({ ...asset }))]));
        }
      }
      return { ...node, data };
    });
  const edges = Array.isArray(value.edges) ? value.edges.map((edge) => ({ ...edge, type: 'canvas-curve', animated: false })) : [];

  // Recover references lost by the short-lived flat-array normalization bug.
  // The edge is the authoritative link and the source asset still contains the
  // original image, so no user material needs to be discarded.
  for (const node of nodes) {
    if (node.type !== 'imageGenerator' || (Array.isArray(node.data.references) && node.data.references.length > 0)) continue;
    node.data.references = edges
      .filter((edge) => edge.target === node.id)
      .map((edge) => nodes.find((candidate) => candidate.id === edge.source)?.data)
      .filter((data): data is Record<string, unknown> => !!data && data.kind === 'image')
      .map((data) => restoreMedia({ ...data }));
  }

  return {
    nodes,
    edges,
    viewport: value.viewport && Number.isFinite(value.viewport.x) && Number.isFinite(value.viewport.y) && Number.isFinite(value.viewport.zoom)
      ? { x: value.viewport.x, y: value.viewport.y, zoom: Math.min(2.5, Math.max(0.15, value.viewport.zoom)) }
      : undefined,
  };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || `项目保存失败（HTTP ${response.status}）`);
  return body as T;
}

export async function loadCanvasSnapshot(projectId: string): Promise<CanvasSnapshot> {
  const body = await request<{ project: { snapshot?: CanvasSnapshot; revision?: number } }>(`/api/projects/${encodeURIComponent(projectId)}`);
  projectRevisions.set(projectId, body.project.revision ?? 0);
  return normalizeSnapshot(body.project.snapshot || {});
}

interface SaveBatch {
  nodes: Node<Record<string, unknown>>[];
  edges: Edge[];
  viewport?: Viewport;
  waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }>;
}
const projectRevisions = new Map<string, number>();
const saveQueues = new Map<string, { active: boolean; pending?: SaveBatch }>();

async function drain(projectId: string, queue: { active: boolean; pending?: SaveBatch }) {
  if (queue.active) return;
  queue.active = true;
  try {
    while (queue.pending) {
      const batch = queue.pending;
      queue.pending = undefined;
      try {
        const snapshot = normalizeSnapshot(JSON.parse(JSON.stringify({ nodes: batch.nodes, edges: batch.edges, viewport: batch.viewport }, (key, value) =>
          typeof value === 'function' || ['models', 'modelOptions'].includes(key) ? undefined : value)));
        const body = await request<{ project: { revision: number } }>(`/api/projects/${encodeURIComponent(projectId)}/canvas`, {
          method: 'PUT', body: JSON.stringify({ snapshot, expectedRevision: projectRevisions.get(projectId) ?? 0 }),
        });
        projectRevisions.set(projectId, body.project.revision);
        batch.waiters.forEach((waiter) => waiter.resolve());
      } catch (error) {
        batch.waiters.forEach((waiter) => waiter.reject(error));
      }
    }
  } finally {
    queue.active = false;
    if (queue.pending) void drain(projectId, queue);
  }
}

export function saveCanvasSnapshot(projectId: string, nodes: Node<Record<string, unknown>>[], edges: Edge[], viewport?: Viewport): Promise<void> {
  const queue = saveQueues.get(projectId) || { active: false, pending: undefined as SaveBatch | undefined };
  saveQueues.set(projectId, queue);
  return new Promise<void>((resolve, reject) => {
    if (queue.pending) {
      queue.pending.nodes = nodes;
      queue.pending.edges = edges;
      queue.pending.viewport = viewport;
      queue.pending.waiters.push({ resolve, reject });
    } else queue.pending = { nodes, edges, viewport, waiters: [{ resolve, reject }] };
    void drain(projectId, queue);
  });
}

function openLegacyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LEGACY_DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(LEGACY_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开旧画布存储'));
  });
}

/** 首次升级项目系统时读取旧版单画布，交给项目中心迁移一次。 */
export async function loadLegacyCanvasSnapshot(): Promise<CanvasSnapshot> {
  try {
    const database = await openLegacyDatabase();
    try {
      const saved = await new Promise<CanvasSnapshot | undefined>((resolve, reject) => {
        const request = database.transaction(LEGACY_STORE, 'readonly').objectStore(LEGACY_STORE).get('canvas-1');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (saved) return normalizeSnapshot(saved);
    } finally { database.close(); }
  } catch { /* 继续尝试 localStorage */ }
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    return normalizeSnapshot(raw ? JSON.parse(raw) : {});
  } catch {
    return { nodes: [], edges: [] };
  }
}
