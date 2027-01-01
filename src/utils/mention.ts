/** 素材 @ 提及的纯逻辑（可本地单测）：检测 / 过滤 / 插入 */

export interface MentionQuery {
  /** '@' 在文本中的下标 */
  start: number;
  /** '@' 到光标之间的查询串（可为空） */
  query: string;
}

/** @ 菜单条目（图片 / 音频 / 人物 通用） */
export interface MentionItem {
  id: string;
  displayName: string;
  type: 'image' | 'audio' | 'person';
  /** 次要信息（文件名 / 人物名），用于展示与匹配 */
  fileName?: string;
  /** 是否可选择（人物未认证 Active 时不可选） */
  selectable?: boolean;
}

/**
 * 检测光标前是否存在未闭合的 @ 提及：
 * 从光标向前扫描，遇到 '@' 即命中；遇到空白或常见标点（，。、；：！？,.!?;: 等）
 * 视为提及已闭合。
 * 例如「使用 @人物1」光标在 '1' 后 → { start: 3, query: '人物1' }。
 */
export function detectMentionAt(text: string, caret: number): MentionQuery | null {
  const breaker = /[\s，。、；：！？,.!?;:）)】》]/;
  let i = caret - 1;
  while (i >= 0) {
    const ch = text[i];
    if (ch === '@') {
      return { start: i, query: text.slice(i + 1, caret) };
    }
    if (breaker.test(ch)) break;
    i--;
  }
  return null;
}

/**
 * 按查询串过滤可提及条目：
 * - 空查询 → 全部
 * - 以「人」开头 → 仅人物（人物1 优先精确匹配）
 * - 以「图」开头 → 仅图片（图片2 优先精确匹配）
 * - 以「音」开头 → 仅音频
 * - 其余 → 按显示名前缀或文件名包含匹配
 */
export function filterMentionAssets(items: MentionItem[], query: string): MentionItem[] {
  const q = query.trim();
  return items.filter((a) => {
    const name = a.displayName;
    if (q === '') return true;
    if (q.startsWith('人')) {
      return a.type === 'person' && (q === '人' || name.startsWith(q));
    }
    if (q.startsWith('图')) {
      return a.type === 'image' && (q === '图' || name.startsWith(q));
    }
    if (q.startsWith('音')) {
      return a.type === 'audio' && (q === '音' || name.startsWith(q));
    }
    return name.startsWith(q) || (a.fileName ?? '').toLowerCase().includes(q.toLowerCase());
  });
}

/** 在文本的 [start, end) 区间插入文本（用于光标处插入） */
export function insertAt(text: string, start: number, end: number, insertion: string): string {
  return text.slice(0, start) + insertion + text.slice(end);
}
