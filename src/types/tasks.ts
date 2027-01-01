export type TaskKind = 'video' | 'image';
/** Metadata follows the exact arrays submitted to the local API, never a current canvas lookup. */
export interface ReferenceInputMetadata {
  images?: Array<{ id?: string; name?: string }>;
  audios?: Array<{ id?: string; name?: string }>;
  videos?: Array<{ id?: string; name?: string }>;
}
export interface TaskReferenceManifestEntry {
  kind: 'image' | 'audio' | 'video';
  index: number;
  marker: string;
  name: string;
  assetId?: string;
  contentHash?: string;
  source: 'inline' | 'local' | 'remote' | 'unknown';
  mime?: string;
  byteLength?: number;
  duration?: number;
  /** Absent on legacy manifests. A content hash alone never means a file was saved. */
  snapshot?: { status: 'ready'; hash: string } | {
    status: 'unavailable';
    reason: 'remote-not-fetched' | 'unsupported-source' | 'invalid-inline' | 'unsupported-media';
  };
}
export type TaskState = 'submitting' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown' | 'uncertain' | 'rejected';
export type TaskArchiveState = 'none' | 'pending' | 'saving' | 'ready' | 'failed' | 'missing';
export type TaskBillingState = 'unknown' | 'estimated' | 'pending' | 'settled' | 'refunded';

export interface TaskBillingEvent {
  id: string;
  type: 'expense' | 'refund' | 'unpriced';
  amount: number;
  note: string;
  createdAt: string;
  source?: string;
}

export interface TaskCenterItem {
  id: string;
  kind: TaskKind;
  taskId?: string;
  submissionId?: string;
  status: TaskState;
  modelId?: string;
  modelLabel: string;
  accountLabel?: string;
  prompt: string;
  projectId?: string;
  projectName?: string;
  nodeId?: string;
  createdAt: number;
  updatedAt: number;
  parameters: Record<string, string | number | boolean>;
  archive: { status: TaskArchiveState; id?: string; url?: string; error?: string; size?: number };
  billing: {
    status: TaskBillingState;
    estimated?: number;
    actual?: number;
    netLocal?: number;
    /** Exact upstream charge from NewToken /api/log/token (other.actual_quota / platform refund). */
    platformActual?: number;
    platformGroup?: string;
    /** Best-available per-task cost used for display and totaling (platformActual > netLocal). */
    effectiveCost?: number;
    costSource?: 'platform' | 'usage-settled' | 'local-estimate' | 'unknown';
    eventCount: number;
  };
  error?: string;
  queryError?: string;
  snapshotAvailable: boolean;
}

export type TaskCenterLocateTarget = Pick<TaskCenterItem, 'projectId' | 'nodeId' | 'taskId'>;

export interface TaskCenterDetail extends TaskCenterItem {
  resultUrl?: string;
  submission?: {
    id: string;
    state: string;
    requestHash: string;
    referenceCounts?: { images: number; audios: number; videos: number };
    references?: TaskReferenceManifestEntry[];
    createdAt: number;
  };
  billingEvents: TaskBillingEvent[];
}

export interface TaskCenterCostSummary {
  totalCost: number;
  platformSettledCost: number;
  platformSettledCount: number;
  localOnlyCost: number;
  localOnlyCount: number;
  zeroCostCount: number;
  unknownCostCount: number;
}

export interface TaskCenterPage {
  items: TaskCenterItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: { video: number; image: number; active: number; uncertain: number; succeeded: number; failed: number };
  costSummary?: TaskCenterCostSummary;
}

export interface TaskCenterFilters {
  kind?: 'all' | TaskKind;
  status?: 'all' | 'active' | 'uncertain' | 'succeeded' | 'failed';
  query?: string;
  projectId?: string;
  from?: number;
  to?: number;
  page?: number;
  pageSize?: number;
}
