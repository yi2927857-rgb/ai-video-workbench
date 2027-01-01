import type { VirtualPersonAsset } from '../types/video';
import { removeAssetAndRenumber } from './assets';

/** AI 人物库：localStorage 持久化（第一版不搭数据库） */

const KEY = 'ai-video-workbench:person-library';

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `person-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function loadPersons(): VirtualPersonAsset[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? (list as VirtualPersonAsset[]) : [];
  } catch {
    return [];
  }
}

function savePersons(list: VirtualPersonAsset[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* 存储不可用时静默忽略 */
  }
}

/** 新增一条本地人物记录（未提交状态，seq=当前最大+1，独立于图片/音频编号） */
export function createPersonDraft(name: string, preview: string): VirtualPersonAsset {
  const list = loadPersons();
  const seq = list.reduce((max, p) => Math.max(max, p.seq), 0) + 1;
  const now = Date.now();
  const person: VirtualPersonAsset = {
    id: nextId(),
    seq,
    displayName: `人物${seq}`,
    name,
    preview,
    assetId: null,
    status: 'idle',
    createdAt: now,
    updatedAt: now,
  };
  savePersons([...list, person]);
  return person;
}

export function updatePerson(id: string, patch: Partial<VirtualPersonAsset>): VirtualPersonAsset[] {
  const list = loadPersons().map((p) =>
    p.id === id ? { ...p, ...patch, updatedAt: Date.now() } : p,
  );
  savePersons(list);
  return list;
}

export function removePerson(id: string): VirtualPersonAsset[] {
  const list = loadPersons().filter((p) => p.id !== id);
  savePersons(list);
  return list;
}

/**
 * 本地移除人物并同步安全改写 Prompt（与图片/音频同规则）：
 * 被引用的删除 → 【已删除人物N】；其余人物重新连续编号并平移引用。
 */
export function removePersonAndRewrite(
  persons: VirtualPersonAsset[],
  id: string,
  prompt: string,
): { persons: VirtualPersonAsset[]; prompt: string; changed: boolean } {
  const r = removeAssetAndRenumber(
    persons.map((p) => ({ id: p.id, displayName: p.displayName, type: 'person' as const })),
    id,
    prompt,
  );
  // 把重编号后的 displayName 同步回原对象
  const byId = new Map(r.assets.map((a) => [a.id, a.displayName]));
  const next = persons
    .filter((p) => p.id !== id)
    .map((p) => ({ ...p, displayName: byId.get(p.id) ?? p.displayName }));
  savePersons(next);
  return { persons: next, prompt: r.prompt, changed: r.changed };
}
