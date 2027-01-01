export type PromptSegmentKind = 'text' | 'valid-ref' | 'invalid-ref' | 'removed-ref';

export interface PromptSegment {
  text: string;
  kind: PromptSegmentKind;
}

const REF_PATTERN = /(【已移除(?:图片|音频|视频)\d+】|@?(?:图片|音频|视频)\d+(?!\d))/g;
const REF_DETAIL_PATTERN = /^@?(图片|音频|视频)(\d+)$/;

/**
 * Split a video/image prompt into plain text and reference tokens so the editor
 * backdrop can highlight valid linked references vs unlinked/removed ones
 * without altering character widths or IME behavior.
 */
export function parsePromptRefSegments(
  prompt: string,
  counts: { images: number; audios: number; videos: number },
): PromptSegment[] {
  if (!prompt) return [];
  const segments: PromptSegment[] = [];
  let lastIndex = 0;

  for (const match of prompt.matchAll(REF_PATTERN)) {
    const token = match[0];
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ text: prompt.slice(lastIndex, index), kind: 'text' });
    }

    if (token.startsWith('【已移除')) {
      segments.push({ text: token, kind: 'removed-ref' });
    } else {
      const detail = REF_DETAIL_PATTERN.exec(token);
      if (!detail) {
        segments.push({ text: token, kind: 'text' });
      } else {
        const [, label, rawNum] = detail;
        const n = Number(rawNum);
        const max = label === '图片' ? counts.images : label === '音频' ? counts.audios : counts.videos;
        segments.push({
          text: token,
          kind: n >= 1 && n <= max ? 'valid-ref' : 'invalid-ref',
        });
      }
    }
    lastIndex = index + token.length;
  }

  if (lastIndex < prompt.length) {
    segments.push({ text: prompt.slice(lastIndex), kind: 'text' });
  }
  return segments;
}
