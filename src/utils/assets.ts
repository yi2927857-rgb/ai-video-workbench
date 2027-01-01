import type { ReferenceAsset } from '../types/video';

/**
 * 参考素材工具：统一编号、data URL 读取、音频时长测量、删除安全重写。
 *
 * 编号规则（与火山方舟一致）：
 * - Prompt 里的「图片N / 音频N」= 素材在请求 content 中同类素材的排序（从 1 开始），
 *   因此编号必须始终连续、无空洞；删除中间素材后其余素材重新连续编号。
 * - 删除「被 Prompt 引用」的素材时：引用改为失效标记「【已删除图片N】」，
 *   再重编号并同步改写其余引用，绝不静默让编号被其他素材接管。
 * - 内部 id（UUID）保持稳定，仅展示名与 Prompt 引用按当前顺序变化。
 */

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `asset-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 解析 displayName（如 "图片3"）中的序号；无法解析返回 0 */
function parseSeq(displayName: string): number {
  const m = /(\d+)$/.exec(displayName);
  return m ? Number(m[1]) : 0;
}

/** 同类素材的下一个序号（追加时使用；删除后会自动重新连续编号） */
export function nextSeq(assets: ReferenceAsset[]): number {
  let max = 0;
  for (const a of assets) max = Math.max(max, parseSeq(a.displayName));
  return max + 1;
}

/** 素材的显示前缀（图片/音频/人物/素材） */
export function assetPrefix(type: ReferenceAsset['type'] | 'person'): string {
  return type === 'image' ? '图片' : type === 'audio' ? '音频' : type === 'person' ? '人物' : '素材';
}

/** 可参与编号/引用重写的素材结构（图片/音频/人物通用） */
export interface NameableAsset {
  id: string;
  displayName: string;
  type: 'image' | 'audio' | 'person';
}

/** 从 displayName（如 "图片3"）解析序号；无法解析返回 0 */
function nameSeq(displayName: string): number {
  return parseSeq(displayName);
}

/** 判断 Prompt 是否引用了指定素材（支持「图片N」「@图片N」「音频N」「@音频N」「人物N」「@人物N」写法，含边界保护） */
export function referencesAsset(prompt: string, displayName: string): boolean {
  const m = /^(图片|音频|人物|素材)(\d+)$/.exec(displayName);
  if (!m) return false;
  const [, prefix, num] = m;
  return new RegExp(`(@?)(${prefix})(${num})(?!\\d)`).test(prompt);
}

/** 判断 Prompt 中是否存在失效引用标记（【已删除图片N】/【已删除音频N】/【已删除人物N】） */
export function hasDeletedMarker(prompt: string): boolean {
  return /【已删除(图片|音频|人物|素材)\d+】/.test(prompt);
}

/**
 * 创建素材占位对象（编号同步分配、稳定不变；data 为空表示仍在读取，
 * 读取完成后由组件按 id 回填，数组顺序不会因异步完成顺序而改变）。
 */
export function createAssetStub(file: File, type: ReferenceAsset['type'], seq: number): ReferenceAsset {
  const prefix = type === 'image' ? '图片' : type === 'audio' ? '音频' : '素材';
  return {
    id: nextId(),
    displayName: `${prefix}${seq}`,
    type,
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    data: '',
  };
}

/** 读取 File 为 base64 data URL */
export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

/** 测量音频 data URL 的时长（秒）；失败返回 undefined */
export function measureAudioDuration(dataUrl: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.preload = 'metadata';
    const timer = setTimeout(() => {
      audio.src = '';
      resolve(undefined);
    }, 8000);
    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      const d = Number(audio.duration);
      audio.src = '';
      resolve(Number.isFinite(d) && d > 0 ? d : undefined);
    };
    audio.onerror = () => {
      clearTimeout(timer);
      audio.src = '';
      resolve(undefined);
    };
    audio.src = dataUrl;
  });
}

/**
 * 连续重编号 + 安全改写 Prompt。
 *
 * 火山方舟规则：Prompt 里的「图片N / 音频N」序号 = 素材在请求 content 中同类素材的排序（从 1 开始）。
 * API 不会收到前端自定义名称，因此编号必须始终连续、无空洞。
 * - 删除中间素材后，其余素材重新连续编号（图片1、图片2…）；
 * - 同步改写 Prompt 中已存在的引用（例如删掉图片2 后，「参考图片3」→「参考图片2」）；
 * - 内部 id（UUID）保持稳定，仅展示名与 Prompt 引用按当前顺序重排。
 */
export function renumberAndRewrite<T extends NameableAsset>(
  assets: T[],
  prompt: string,
): { assets: T[]; prompt: string; changed: boolean } {
  const type = assets[0]?.type ?? 'image';
  const prefix = type === 'image' ? '图片' : type === 'audio' ? '音频' : '素材';

  const renumbered = assets.map((a, i) => ({ ...a, displayName: `${prefix}${i + 1}` }));

  // 旧名 → 新名 映射（仅记录确实发生变化的）
  const oldToNew = new Map<string, string>();
  assets.forEach((a, i) => {
    if (a.displayName !== renumbered[i].displayName) {
      oldToNew.set(a.displayName, renumbered[i].displayName);
    }
  });

  if (oldToNew.size === 0) {
    return { assets: renumbered, prompt, changed: false };
  }

  // 安全改写：先替换成临时占位符，再统一替换为新值，避免「图片1→图片2」与「图片2→图片3」互相污染；
  // 用 (?!\d) 防止把「图片10」里的「图片1」误匹配；@ 前缀单独分组保留。
  const pattern = new RegExp(`(@?)(${prefix})(\\d+)(?!\\d)`, 'g');
  const placeholders: Array<[string, string]> = [];
  let counter = 0;
  const staged = prompt.replace(pattern, (match, atSign, _p, num) => {
    const replacement = oldToNew.get(`${prefix}${num}`);
    const token = `\u0000REF${counter++}\u0000`;
    placeholders.push([token, replacement ? `${atSign}${replacement}` : match]);
    return token;
  });
  let rewritten = staged;
  for (const [token, replacement] of placeholders) {
    rewritten = rewritten.split(token).join(replacement);
  }

  return { assets: renumbered, prompt: rewritten, changed: rewritten !== prompt };
}

/**
 * 删除一个素材并安全重写 Prompt（返回新列表 + 改写后的 Prompt）。
 *
 * 安全规则：
 * 1. 被删除素材在 Prompt 中的引用（图片N / @图片N）→ 失效标记「【已删除图片N】」，
 *    绝不静默让编号被其他素材接管（例如删图片2 后，原「图片2」引用不得指向新图片2）；
 * 2. 剩余素材重新连续编号（图片1、图片2…）；
 * 3. 其余引用同步平移（删图片2 后，「参考图片3」→「参考图片2」）。
 * 单遍正则替换即可保证安全：String.replace 不会对替换结果二次匹配，
 * 因此「【已删除图片2】」标记与平移后的「图片2」不会互相污染。
 */
export function removeAssetAndRenumber<T extends NameableAsset>(
  assets: T[],
  id: string,
  prompt: string,
): { assets: T[]; prompt: string; changed: boolean } {
  const target = assets.find((a) => a.id === id);
  const next = assets.filter((a) => a.id !== id);
  if (!target || next.length === assets.length) {
    return { assets: next, prompt, changed: false };
  }

  const prefix = assetPrefix(target.type);
  const deletedNum = nameSeq(target.displayName);

  // 剩余素材重新连续编号
  const renumbered = next.map((a, i) => ({ ...a, displayName: `${prefix}${i + 1}` }));

  // 旧名 → 新名（仅记录确实发生平移的）
  const oldToNew = new Map<string, string>();
  next.forEach((a, i) => {
    if (a.displayName !== renumbered[i].displayName) {
      oldToNew.set(a.displayName, renumbered[i].displayName);
    }
  });

  const pattern = new RegExp(`(@?)(${prefix})(\\d+)(?!\\d)`, 'g');
  let changed = false;
  const rewritten = prompt.replace(pattern, (match, atSign, _p, num) => {
    const n = Number(num);
    if (n === deletedNum) {
      // 被删除素材的引用 → 失效标记
      changed = true;
      return `【已删除${prefix}${n}】`;
    }
    const replacement = oldToNew.get(`${prefix}${num}`);
    if (replacement) {
      changed = true;
      return `${atSign}${replacement}`;
    }
    return match;
  });

  return { assets: renumbered, prompt: rewritten, changed };
}

/** 已就绪（data 已读取完成）的素材列表 */
export function readyAssets(assets: ReferenceAsset[]): ReferenceAsset[] {
  return assets.filter((a) => a.data.length > 0);
}
