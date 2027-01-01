import type { BillingSummary } from '../types/billing';
import type { BillingImportSnapshot } from '../utils/billing-import';

async function readResponse(res: Response): Promise<BillingSummary> {
  const data = await res.json().catch(() => null) as (BillingSummary & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error || `账本请求失败 (HTTP ${res.status})`);
  if (!data) throw new Error('账本返回数据无效');
  return data;
}

export async function fetchBillingSummary(): Promise<BillingSummary> {
  let res: Response;
  try {
    res = await fetch('/api/billing');
  } catch {
    throw new Error('无法连接本地积分账本');
  }
  return readResponse(res);
}

export async function calibratePlatformWallet(balanceCny: number, note?: string): Promise<BillingSummary> {
  let res: Response;
  try {
    res = await fetch('/api/billing/platform-wallet/anchor', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ balanceCny, note }),
    });
  } catch {
    throw new Error('无法连接本地平台余额服务');
  }
  const data = await res.json().catch(() => null) as { summary?: BillingSummary; error?: string } | null;
  if (!res.ok) throw new Error(data?.error || `平台余额校准失败 (HTTP ${res.status})`);
  if (!data?.summary) throw new Error('平台余额服务返回数据无效');
  return data.summary;
}

export async function refreshPlatformWallet(): Promise<BillingSummary> {
  let res: Response;
  try {
    res = await fetch('/api/billing/platform-wallet/refresh', { method: 'POST' });
  } catch {
    throw new Error('无法连接本地平台余额服务');
  }
  const data = await res.json().catch(() => null) as { summary?: BillingSummary; error?: string } | null;
  if (!res.ok) throw new Error(data?.error || `平台余额刷新失败 (HTTP ${res.status})`);
  if (!data?.summary) throw new Error('平台余额服务返回数据无效');
  return data.summary;
}

export async function addBillingTransaction(
  type: 'recharge' | 'expense',
  amount: number,
  note: string,
  metadata?: {
    occurredAt?: string;
    reference?: string;
    taskId?: string;
    modelId?: string;
    modelLabel?: string;
  },
): Promise<BillingSummary> {
  let res: Response;
  try {
    res = await fetch('/api/billing/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, amount, note, ...metadata }),
    });
  } catch {
    throw new Error('无法连接本地积分账本');
  }
  const data = await res.json().catch(() => null) as { summary?: BillingSummary; error?: string } | null;
  if (!res.ok) throw new Error(data?.error || `保存账目失败 (HTTP ${res.status})`);
  if (!data?.summary) throw new Error('账本返回数据无效');
  return data.summary;
}

async function readImportResponse(res: Response): Promise<BillingImportSnapshot | null> {
  const data = await res.json().catch(() => null) as { snapshot?: BillingImportSnapshot | null; error?: string } | null;
  if (!res.ok) throw new Error(data?.error || `账单存档请求失败 (HTTP ${res.status})`);
  return data?.snapshot || null;
}

export async function fetchBillingImport(): Promise<BillingImportSnapshot | null> {
  try {
    return readImportResponse(await fetch('/api/billing/import'));
  } catch (error) {
    if (error instanceof Error && !/Failed to fetch|NetworkError/i.test(error.message)) throw error;
    throw new Error('无法连接本地账单存档服务');
  }
}

export async function saveBillingImport(snapshot: BillingImportSnapshot): Promise<BillingImportSnapshot> {
  let res: Response;
  try {
    res = await fetch('/api/billing/import', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(snapshot),
    });
  } catch {
    throw new Error('无法连接本地账单存档服务');
  }
  const saved = await readImportResponse(res);
  if (!saved) throw new Error('账单存档返回数据无效');
  return saved;
}

export async function syncLocalNewTokenArchive(): Promise<BillingImportSnapshot> {
  let res: Response;
  try {
    res = await fetch('/api/billing/import/local-archive', { method: 'POST' });
  } catch {
    throw new Error('无法连接本地账单存档服务');
  }
  const saved = await readImportResponse(res);
  if (!saved) throw new Error('本机平台日志同步返回数据无效');
  return saved;
}

export async function refreshNewTokenBillingArchive(): Promise<BillingImportSnapshot> {
  let res: Response;
  try {
    res = await fetch('/api/billing/import/refresh-platform-logs', { method: 'POST' });
  } catch {
    throw new Error('无法连接本地账单存档服务');
  }
  const saved = await readImportResponse(res);
  if (!saved) throw new Error('平台消费日志刷新返回数据无效');
  return saved;
}

export async function deleteBillingImport(): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/billing/import', { method: 'DELETE' });
  } catch {
    throw new Error('无法连接本地账单存档服务');
  }
  const data = await res.json().catch(() => null) as { error?: string } | null;
  if (!res.ok) throw new Error(data?.error || `清除账单存档失败 (HTTP ${res.status})`);
}
