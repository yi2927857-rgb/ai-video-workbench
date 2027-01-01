import type { ArchivedVideo } from '../services/media-api';

export interface EnhancementTarget {
  taskId?: string;
  archiveId?: string;
  videoUrl?: string;
  label?: string;
}

/** Match only exact identifiers from the current user's archive, never names. */
export function findEnhancementSource(videos: ArchivedVideo[], target: EnhancementTarget): ArchivedVideo | undefined {
  if (target.archiveId) return videos.find(video => video.id === target.archiveId && (!target.taskId || video.taskId === target.taskId));
  if (target.taskId) return videos.find(video => video.taskId === target.taskId);
  const match = /^\/api\/media\/archive\/([a-f0-9]{24})\/file(?:\?[^#]*)?$/.exec(target.videoUrl || '');
  return match ? videos.find(video => video.id === match[1]) : undefined;
}
