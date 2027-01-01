import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDirectory } from './data-directory.ts';
import type { TaskReferenceManifestEntry } from '../../src/types/tasks.ts';

export type GenerationKind = 'video' | 'image';
export type GenerationSubmissionState = 'processing' | 'uncertain' | 'created' | 'rejected';

export interface GenerationSubmissionSummary {
  model?: string;
  mode?: string;
  prompt?: string;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  ratio?: string;
  resolution?: string;
  quality?: string;
  parameters?: Record<string, string | number | boolean>;
  referenceCounts: { images: number; audios: number; videos: number };
  references?: TaskReferenceManifestEntry[];
}

export interface GenerationSubmission {
  ownerId: string;
  kind: GenerationKind;
  submissionId: string;
  requestHash: string;
  summary?: GenerationSubmissionSummary;
  state: GenerationSubmissionState;
  taskId?: string;
  createdAt: number;
  updatedAt: number;
  responseStatus?: number;
  responseBody?: Record<string, unknown>;
}

const root = path.join(dataDirectory(), 'generation-submissions');

function filePath(ownerId: string, kind: GenerationKind, submissionId: string): string {
  const ownerHash = createHash('sha256').update(ownerId).digest('hex');
  const idHash = createHash('sha256').update(submissionId).digest('hex');
  return path.join(root, ownerHash, kind, `${idHash}.json`);
}

function read(ownerId: string, kind: GenerationKind, submissionId: string): GenerationSubmission | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(filePath(ownerId, kind, submissionId), 'utf8')) as GenerationSubmission;
    if (!value || value.ownerId !== ownerId || value.kind !== kind || value.submissionId !== submissionId) {
      throw new Error('生成提交记录内容与索引不匹配');
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function write(submission: GenerationSubmission): void {
  const target = filePath(submission.ownerId, submission.kind, submission.submissionId);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(submission, null, 2), 'utf8');
  fs.renameSync(temp, target);
}

export function hashGenerationRequest(body: Record<string, unknown>): string {
  const hash = createHash('sha256');
  const updateValue = (value: unknown): void => {
    if (value === null) { hash.update('null;'); return; }
    if (typeof value === 'string') {
      hash.update(`s${Buffer.byteLength(value, 'utf8')}:`);
      hash.update(value, 'utf8');
      hash.update(';');
      return;
    }
    if (typeof value === 'number') { hash.update(`n${String(value)};`); return; }
    if (typeof value === 'boolean') { hash.update(value ? 'b1;' : 'b0;'); return; }
    if (Array.isArray(value)) {
      hash.update('[');
      for (const item of value) updateValue(item);
      hash.update(']');
      return;
    }
    if (value && typeof value === 'object') {
      hash.update('{');
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        hash.update(`k${key.length}:`);
        hash.update(key);
        updateValue((value as Record<string, unknown>)[key]);
      }
      hash.update('}');
      return;
    }
    hash.update(`${typeof value};`);
  };
  const { submissionId: _submissionId, ...payload } = body;
  updateValue(payload);
  return hash.digest('hex');
}

export function getGenerationSubmission(
  ownerId: string,
  kind: GenerationKind,
  submissionId: string,
): GenerationSubmission | undefined {
  return read(ownerId, kind, submissionId);
}

/** Owner-scoped enumeration for the task center; never enumerate another user's folder. */
export function listGenerationSubmissions(ownerId: string): GenerationSubmission[] {
  const ownerHash = createHash('sha256').update(ownerId).digest('hex');
  const rows: GenerationSubmission[] = [];
  for (const kind of ['video', 'image'] as const) {
    const directory = path.join(root, ownerHash, kind);
    if (!fs.existsSync(directory)) continue;
    for (const name of fs.readdirSync(directory).filter((file) => file.endsWith('.json'))) {
      const row = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')) as GenerationSubmission;
      if (row.ownerId !== ownerId || row.kind !== kind || !row.submissionId) throw new Error('提交记录归属或格式不正确');
      rows.push(row);
    }
  }
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export function reserveGenerationSubmission(input: Omit<GenerationSubmission, 'state' | 'createdAt' | 'updatedAt'>):
  { created: true; submission: GenerationSubmission } | { created: false; submission: GenerationSubmission } {
  const existing = read(input.ownerId, input.kind, input.submissionId);
  if (existing) return { created: false, submission: existing };
  const now = Date.now();
  const submission: GenerationSubmission = { ...input, state: 'processing', createdAt: now, updatedAt: now };
  const target = filePath(input.ownerId, input.kind, input.submissionId); fs.mkdirSync(path.dirname(target), { recursive: true });
  try { fs.writeFileSync(target, JSON.stringify(submission, null, 2), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; const winner = read(input.ownerId, input.kind, input.submissionId); if (!winner) throw new Error('Concurrent submission could not be read'); return { created: false, submission: winner }; }
  return { created: true, submission };
}

export function updateGenerationSubmission(
  ownerId: string,
  kind: GenerationKind,
  submissionId: string,
  patch: Partial<Pick<GenerationSubmission, 'state' | 'taskId' | 'responseStatus' | 'responseBody'>>,
): GenerationSubmission | undefined {
  const current = read(ownerId, kind, submissionId);
  if (!current) return undefined;
  // Once a response is known, late middleware/error paths must not erase the result.
  if (current.state === 'created' || current.state === 'rejected') return current;
  const next: GenerationSubmission = { ...current, ...patch, updatedAt: Date.now() };
  write(next);
  return next;
}

/** Only the winning, still-processing submission may attach verified snapshots.
 * Final/legacy task metadata is never rewritten using today's canvas assets. */
export function saveGenerationReferenceSnapshots(
  ownerId: string, kind: GenerationKind, submissionId: string, requestHash: string, references: TaskReferenceManifestEntry[],
): GenerationSubmission {
  const current = read(ownerId, kind, submissionId);
  if (!current?.summary || current.state !== 'processing' || current.requestHash !== requestHash) throw new Error('Submission cannot accept reference snapshots');
  const next: GenerationSubmission = { ...current, summary: { ...current.summary, references }, updatedAt: Date.now() };
  write(next);
  // Do not let the provider call begin until the manifest is readable as well.
  const verified = read(ownerId, kind, submissionId);
  if (JSON.stringify(verified?.summary?.references) !== JSON.stringify(references)) throw new Error('Reference snapshot manifest write check failed');
  return next;
}

/** Avoid persisting large inline image bytes; the local archive is the durable copy. */
export function safeSubmissionResponse(kind: GenerationKind, value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const body = { ...(value as Record<string, unknown>) };
  if (kind === 'image' && typeof body.imageUrl === 'string' && body.imageUrl.startsWith('data:')) {
    body.imageUrl = typeof body.localImageUrl === 'string' ? body.localImageUrl : undefined;
  }
  return body;
}
