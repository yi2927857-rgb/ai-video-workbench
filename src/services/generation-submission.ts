export type GenerationKind = 'video' | 'image';

export class SubmissionPendingError extends Error {
  readonly submissionPending = true;

  constructor(message: string) {
    super(message);
    this.name = 'SubmissionPendingError';
  }
}

export class GenerationApiError extends Error {
  readonly code?: string;
  readonly fallbackModelId?: string;

  constructor(message: string, payload: Record<string, unknown>) {
    super(message);
    this.name = 'GenerationApiError';
    this.code = typeof payload.code === 'string' ? payload.code : undefined;
    this.fallbackModelId = typeof payload.fallbackModelId === 'string' ? payload.fallbackModelId : undefined;
  }
}

interface CachedSubmission { id: string; fingerprint: string }

function storageKey(kind: GenerationKind): string {
  return `ai-video-workbench:pending-submissions:${kind}`;
}

async function fingerprint(payload: Record<string, unknown>): Promise<string> {
  // Stream through the request object instead of JSON-stringifying large base64
  // references a second time. The server independently verifies a SHA-256 hash;
  // a local-fingerprint collision therefore becomes a safe 409, never a replay.
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  let length = 0;
  const feed = (value: string) => {
    length += value.length;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      first = Math.imul(first ^ code, 0x01000193);
      second = Math.imul(second ^ code, 0x85ebca6b);
    }
  };
  const visit = (value: unknown): void => {
    if (value === null) { feed('null;'); return; }
    if (typeof value === 'string') { feed(`s${value.length}:`); feed(value); feed(';'); return; }
    if (typeof value === 'number') { feed(`n${String(value)};`); return; }
    if (typeof value === 'boolean') { feed(value ? 'b1;' : 'b0;'); return; }
    if (Array.isArray(value)) { feed('['); value.forEach(visit); feed(']'); return; }
    if (value && typeof value === 'object') {
      feed('{');
      const object = value as Record<string, unknown>;
      for (const key of Object.keys(object).filter((key) => object[key] !== undefined).sort()) {
        feed(`k${key.length}:`); feed(key);
        visit(object[key]);
      }
      feed('}');
      return;
    }
    feed(`${typeof value};`);
  };
  visit(payload);
  return `${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}-${length.toString(16)}`;
}

function newSubmissionId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
}

function readCache(kind: GenerationKind): Record<string, CachedSubmission> {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(kind)) || '{}') as Record<string, CachedSubmission>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function cachedId(kind: GenerationKind, body: Record<string, unknown>): Promise<CachedSubmission> {
  const { submissionId: _ignored, ...payload } = body;
  const key = await fingerprint(payload);
  const cache = readCache(kind);
  const existing = cache[key];
  if (existing?.id) return existing;
  const created = { id: newSubmissionId(), fingerprint: key };
  cache[key] = created;
  const bounded = Object.fromEntries(Object.entries(cache).slice(-100));
  try { localStorage.setItem(storageKey(kind), JSON.stringify(bounded)); } catch { /* storage may be disabled by browser policy */ }
  return created;
}

function clearCached(kind: GenerationKind, entry: CachedSubmission): void {
  const cache = readCache(kind);
  if (cache[entry.fingerprint]?.id !== entry.id) return;
  delete cache[entry.fingerprint];
  try { localStorage.setItem(storageKey(kind), JSON.stringify(cache)); } catch { /* best effort */ }
}

async function parseResponse(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

async function readStatus(kind: GenerationKind, id: string): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/${kind}/submissions/${encodeURIComponent(id)}`);
  const body = await parseResponse(response);
  if (!response.ok && response.status !== 202) {
    throw new SubmissionPendingError('暂时无法确认原提交状态；提交编号已保留，不会再次创建任务。稍后可重新点击查询。');
  }
  return body;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Submit once, then only GET while the server says the original is still processing. */
export async function submitGeneration<T>(
  kind: GenerationKind,
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const cached = await cachedId(kind, body);
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, submissionId: cached.id }),
    });
  } catch {
    throw new SubmissionPendingError('本机连接中断，尚不能确认任务是否已提交。提交编号已保留；再次操作会查询原提交，不会重复创建。');
  }

  const payload = await parseResponse(response);
  if (!response.ok) {
    if (payload.submissionFinal === true) clearCached(kind, cached);
    if (payload.submissionFinal !== true) {
      throw new SubmissionPendingError(String(payload.error || '提交结果暂时无法确认；请勿重复创建任务。'));
    }
    throw new GenerationApiError(String(payload.error || `请求失败 (HTTP ${response.status})`), payload);
  }

  if (payload.submissionPending !== true) {
    clearCached(kind, cached);
    return payload as T;
  }

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (payload.status === 'uncertain') {
      const taskId = typeof payload.taskId === 'string' ? ` 上游任务 ID：${payload.taskId}。` : '';
      throw new SubmissionPendingError(`${String(payload.message || '上游结果待核实；请勿重复提交。')}${taskId}`);
    }
    await wait(2500);
    let status: Record<string, unknown>;
    try {
      status = await readStatus(kind, cached.id);
    } catch (error) {
      if (error instanceof SubmissionPendingError) continue;
      throw error;
    }
    if (status.status === 'created' && status.result && typeof status.result === 'object') {
      clearCached(kind, cached);
      return status.result as T;
    }
    if (status.status === 'rejected') {
      clearCached(kind, cached);
      throw new Error(String(status.error || '提交未成功'));
    }
    if (status.status === 'uncertain') {
      const taskId = typeof status.taskId === 'string' ? ` 上游任务 ID：${status.taskId}。` : '';
      throw new SubmissionPendingError(`${String(status.message || '上游结果待核实；请勿重复提交。')}${taskId}`);
    }
  }

  throw new SubmissionPendingError('原始提交仍在处理中或状态待确认。提交编号已保留；稍后再次操作只查询原提交，不会重发上游请求。');
}
