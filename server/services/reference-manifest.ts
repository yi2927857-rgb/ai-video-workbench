import { createHash } from 'node:crypto';
import type { TaskReferenceManifestEntry } from '../../src/types/tasks.ts';

/** No network or file reads: remote URLs are fingerprinted, never fetched or stored verbatim. */
export function buildReferenceManifest(body: Record<string, unknown>): TaskReferenceManifestEntry[] {
  const metadata = body.referenceMetadata && typeof body.referenceMetadata === 'object' && !Array.isArray(body.referenceMetadata)
    ? body.referenceMetadata as Record<string, unknown> : {};
  const entries: TaskReferenceManifestEntry[] = [];
  for (const [bucket, kind, prefix] of [['images', 'image', '图片'], ['audios', 'audio', '音频'], ['videos', 'video', '视频']] as const) {
    const values: unknown[] = Array.isArray(body[bucket]) ? body[bucket] as unknown[] : [];
    const labels: unknown[] = Array.isArray(metadata[bucket]) ? metadata[bucket] as unknown[] : [];
    values.forEach((value, offset) => {
      const audio = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
      const input = typeof value === 'string' ? value : typeof audio?.dataUrl === 'string' ? audio.dataUrl : '';
      const label = labels[offset] && typeof labels[offset] === 'object' ? labels[offset] as Record<string, unknown> : {};
      const marker = `${prefix}${offset + 1}`;
      const text = (v: unknown, max: number) => typeof v === 'string' && v.trim() ? v.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max) : undefined;
      const row: TaskReferenceManifestEntry = {
        kind, index: offset + 1, marker, name: text(label.name, 250) || marker, assetId: text(label.id, 200),
        source: input.startsWith('data:') ? 'inline' : input.startsWith('/api/') ? 'local' : /^https?:\/\//i.test(input) ? 'remote' : 'unknown',
      };
      // Hash the actual decoded bytes for inline input, independent of Base64 whitespace.
      const inline = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]*)$/i.exec(input);
      if (inline) {
        const encoded = inline[2].replace(/\s/g, '');
        const bytes = Buffer.from(encoded, 'base64');
        if (bytes.length && bytes.toString('base64') === encoded) {
          row.mime = inline[1].toLowerCase(); row.byteLength = bytes.length;
          row.contentHash = createHash('sha256').update(bytes).digest('hex');
        }
      } else if (input && row.source !== 'inline') {
        row.contentHash = createHash('sha256').update(input).digest('hex');
      }
      if (kind === 'audio' && typeof audio?.duration === 'number' && Number.isFinite(audio.duration) && audio.duration >= 0) row.duration = audio.duration;
      entries.push(row);
    });
  }
  return entries;
}
