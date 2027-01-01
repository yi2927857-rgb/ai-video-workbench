/** 删除引用并重排编号，避免图片2悄悄接管已删除的图片1。 */
export function rewriteRemovedCanvasReference(prompt: string, prefix: string, removedIndex: number): string {
  return prompt.replace(new RegExp(`(?<!【已移除)(@?)${prefix}(\\d+)(?!\\d)`, 'g'), (match, at: string, number: string) => {
    const index = Number(number) - 1;
    if (index === removedIndex) return `【已移除${prefix}${number}】`;
    return index > removedIndex ? `${at}${prefix}${index}` : match;
  });
}
