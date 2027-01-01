import type { HistoryEntry } from '../types/video';

const KEY = 'ai-video-workbench:history';
const MAX_ITEMS = 50;

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? (list as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

function saveHistory(list: HistoryEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX_ITEMS)));
  } catch {
    /* 存储不可用时静默忽略 */
  }
}

/** 服务端历史同步后的本地缓存；仅用于断网回退，不再作为唯一数据源。 */
export function replaceHistory(list: HistoryEntry[]): HistoryEntry[] {
  const normalized = [...list]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_ITEMS);
  saveHistory(normalized);
  return normalized;
}

export function addHistory(entry: HistoryEntry): HistoryEntry[] {
  const list = [entry, ...loadHistory()].slice(0, MAX_ITEMS);
  saveHistory(list);
  return list;
}

/**
 * 按任务 ID 保存历史。轮询中的任务也必须立刻落盘，避免页面刷新或
 * 前端轮询超时后丢失可用于向上游补查的 taskId。
 */
export function upsertHistory(entry: HistoryEntry): HistoryEntry[] {
  const existing = loadHistory();
  const index = existing.findIndex((item) => item.taskId === entry.taskId);
  const list = index === -1
    ? [entry, ...existing]
    : existing.map((item, itemIndex) => itemIndex === index ? { ...item, ...entry } : item);
  const trimmed = list.slice(0, MAX_ITEMS);
  saveHistory(trimmed);
  return trimmed;
}

export function updateHistory(taskId: string, patch: Partial<HistoryEntry>): HistoryEntry[] {
  const list = loadHistory().map((e) => (e.taskId === taskId ? { ...e, ...patch } : e));
  saveHistory(list);
  return list;
}

export function clearHistory(): void {
  localStorage.removeItem(KEY);
}
