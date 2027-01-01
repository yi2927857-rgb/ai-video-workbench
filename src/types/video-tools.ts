export type VideoToolMode = 'enhance' | 'frames' | 'clip' | 'crop' | 'depth';
export type FrameChoice = 'current' | 'first' | 'last';
export interface VideoToolSource {
  id: string; taskId: string; label: string; localUrl: string; enhancementSourceId?: string;
  width: number; height: number; duration: number; fps: number; variableFrameRate: boolean;
}
export interface VideoToolOutput {
  id: string; sourceId: string; kind: 'frame' | 'clip' | 'crop' | 'audio'; url: string;
  mime: 'image/png' | 'video/mp4' | 'audio/mpeg'; width: number; height: number; duration?: number;
}
export interface VideoCrop { x: number; y: number; width: number; height: number; }
