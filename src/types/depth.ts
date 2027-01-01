export type DepthPreset = 'quality' | 'balanced' | 'low-memory';
export interface DepthPresetInfo { id: DepthPreset; label: string; model: string; ready: boolean; maxSeconds: number; sampleFps: number; maxLongEdge: number; inputSize: number; temporalConditioning: boolean; }
export interface DepthSettings { ready: boolean; canSubmit: boolean; model: string; maxSeconds: number; sampleFps: number; maxLongEdge: number; message?: string; gpu?: string; presets?: DepthPresetInfo[]; }
export interface DepthJob {
  id: string; sourceId: string; label: string; preset: DepthPreset;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  stage: string; progress: number; createdAt: string; updatedAt: string;
  processedFrames?: number; totalFrames?: number;
  error?: string; videoUrl?: string; rawUrl?: string;
  result?: { width: number; height: number; fps: number; frameCount: number; duration: number; elapsedSeconds: number; peakGpuMiB: number; inputSize: number; modelSha256: string; depthStd: number; nearIsWhite: boolean; model?: string; temporalConditioning?: boolean; };
}
export interface DepthFeedback { kind: 'ready' | 'busy' | 'blocked' | 'success' | 'error'; title: string; detail: string; progress?: number; }
