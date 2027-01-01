/**
 * Prompt 引用规范化：UI 中使用「@人物N / @图片N / @音频N」方便编辑，
 * 发给火山方舟前做统一映射（不依赖模型对 @ 的特殊语义）：
 * - @人物N → 图片P：人物资产以 asset:// 形式加入 content（image 类型），
 *   在提示词中按官方「素材类型+序号」规则以图片序号引用（apiyi 官方示例亦如此）；
 * - @图片M → 图片(M + 引用人物数)：人物占用了前面的图片序号位；
 * - @音频K → 音频K。
 */

export interface PersonRef {
  displayName: string;
  assetId: string;
}

/**
 * 提取 Prompt 中引用的人物序号（跳过【已删除人物N】失效标记内的文本）。
 * 返回升序、去重；超出 personCount 的引用不返回（由调用方决定是否报错）。
 */
export function extractPersonRefs(prompt: string, personCount: number): number[] {
  const clean = prompt.replace(/【已删除(?:图片|音频|人物|素材)\d+】/g, '');
  const out: number[] = [];
  const re = /@?(人物)(\d+)(?!\d)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const n = Number(m[2]);
    if (n >= 1 && n <= personCount && !out.includes(n)) out.push(n);
  }
  return out.sort((a, b) => a - b);
}

/**
 * 规范化 @ 引用。persons 按「人物1..人物N」顺序传入（仅包含 Active 资产）。
 */
export function normalizePromptRefs(
  prompt: string,
  imageCount: number,
  audioCount: number,
  persons: PersonRef[] = [],
): string {
  const personCount = persons.length;
  // 被引用的人物（升序）→ 其占用的图片序号位（从 1 开始）
  const refs = extractPersonRefs(prompt, personCount);
  const posMap = new Map<number, number>();
  refs.forEach((n, i) => posMap.set(n, i + 1));

  const pattern = /@(人物|图片|音频)(\d+)(?!\d)/g;
  const placeholders: Array<[string, string]> = [];
  let counter = 0;
  const staged = prompt.replace(pattern, (match, prefix: '人物' | '图片' | '音频', num: string) => {
    const n = Number(num);
    const token = `\u0000REF${counter++}\u0000`;
    let repl = match;
    if (prefix === '人物') {
      const pos = posMap.get(n);
      if (pos !== undefined) repl = `图片${pos}`;
    } else if (prefix === '图片') {
      if (n >= 1 && n <= imageCount) repl = `图片${n + refs.length}`;
    } else if (prefix === '音频') {
      if (n >= 1 && n <= audioCount) repl = `音频${n}`;
    }
    placeholders.push([token, repl]);
    return token;
  });
  let rewritten = staged;
  for (const [token, replacement] of placeholders) {
    rewritten = rewritten.split(token).join(replacement);
  }
  return rewritten;
}
