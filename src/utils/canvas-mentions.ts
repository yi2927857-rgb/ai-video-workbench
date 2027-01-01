export interface MentionableAsset {
  kind: 'text' | 'image' | 'audio' | 'video';
  label: string;
  src?: string;
  data?: string;
  nodeId?: string;
}

export interface CanvasMentionItem<T extends MentionableAsset> {
  asset: T;
  token: string;
  linked: boolean;
}

const KIND_ORDER: Record<'image' | 'audio' | 'video', number> = {
  image: 0,
  audio: 1,
  video: 2,
};

function defaultAssetKey(asset: MentionableAsset): string {
  return `${asset.kind}:${asset.nodeId || asset.src || asset.data || asset.label}`;
}

/**
 * Build and sort @mention candidates for canvas generator nodes:
 * linked assets (已关联) always come first in reference order (图片1..N, 音频1..N, 视频1..N),
 * followed by unlinked canvas assets (选中后关联) in their original canvas order.
 */
export function buildCanvasMentionItems<T extends MentionableAsset>(options: {
  availableAssets: T[];
  references: { images: T[]; audios: T[]; videos: T[] };
  query?: string;
  allowedKinds?: ReadonlyArray<'image' | 'audio' | 'video'>;
  getKey?: (asset: T) => string;
}): Array<CanvasMentionItem<T>> {
  const {
    availableAssets,
    references,
    query = '',
    allowedKinds = ['image', 'audio', 'video'],
    getKey = defaultAssetKey,
  } = options;
  const allowed = new Set<string>(allowedKinds);
  const seen = new Set<string>();
  const normalizedQuery = query.trim().toLocaleLowerCase();

  const items: Array<CanvasMentionItem<T> & { kindRank: number; refIndex: number; order: number }> = [];

  for (const asset of availableAssets) {
    if (!allowed.has(asset.kind) || !(asset.data || asset.src)) continue;
    const key = getKey(asset);
    if (seen.has(key)) continue;
    seen.add(key);

    const kind = asset.kind as 'image' | 'audio' | 'video';
    const bucket = kind === 'image' ? references.images : kind === 'audio' ? references.audios : references.videos;
    const existingIndex = bucket.findIndex((item) => getKey(item) === key);
    const linked = existingIndex >= 0;
    const prefix = kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频';
    const token = `${prefix}${linked ? existingIndex + 1 : bucket.length + 1}`;

    if (normalizedQuery && !`${asset.label} ${token}`.toLocaleLowerCase().includes(normalizedQuery)) {
      continue;
    }

    items.push({
      asset,
      token,
      linked,
      kindRank: KIND_ORDER[kind],
      refIndex: linked ? existingIndex : Number.MAX_SAFE_INTEGER,
      order: items.length,
    });
  }

  items.sort((a, b) => {
    if (a.linked !== b.linked) return a.linked ? -1 : 1;
    if (a.linked && b.linked) {
      return a.kindRank - b.kindRank || a.refIndex - b.refIndex;
    }
    return a.order - b.order;
  });

  return items.map(({ asset, token, linked }) => ({ asset, token, linked }));
}
