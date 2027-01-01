import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDirectory } from './data-directory.ts';

export type BillingTransactionType = 'recharge' | 'expense' | 'refund' | 'unpriced';

export interface BillingTransaction {
  id: string;
  type: BillingTransactionType;
  amount: number;
  balanceAfter: number;
  note: string;
  taskId?: string;
  modelId?: string;
  modelLabel?: string;
  /** 任务提交时的本地预估额；Token 任务完成后会写入 actualAmount。 */
  estimatedAmount?: number;
  /** 提交时采用的每百万 Token 估算价；防止后来分组价格变化影响旧任务结算。 */
  estimatedPricePerMillionTokens?: number;
  /** NewToken 返回 usage.total_tokens 后按实际 Token 价格折算的金额。 */
  actualAmount?: number;
  /** 任务输出时长，用于把真实任务费换算成真实每秒价格。 */
  durationSeconds?: number;
  actualCostPerSecond?: number;
  billingSource?: 'manual' | 'local-estimate' | 'zongheng-estimate' | 'newtoken-usage' | 'mediakit-calculated';
  /** 交易在上游平台真实发生的时间；createdAt 仍表示本地登记时间。 */
  occurredAt?: string;
  /** 上游订单号、充值单号或人工核对凭证。 */
  reference?: string;
  settledAt?: string;
  createdAt: string;
}

interface BillingLedger {
  version: 1;
  balance: number;
  transactions: BillingTransaction[];
}

const dataDir = dataDirectory();
const heldLocks = new Set<string>();
export class WalletError extends Error {
  status: number;
  constructor(message: string, status = 409) { super(message); this.status = status; }
}
function withLedgerLock<T>(scope: string | undefined, work: () => T): T {
  const lock = `${ledgerPathFor(scope)}.lock`;
  if (heldLocks.has(lock)) return work(); // Synchronous nested bookkeeping only.
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try {
    const saved = JSON.parse(fs.readFileSync(lock, 'utf8'));
    if (!Number.isInteger(saved.pid) || saved.pid <= 0 || typeof saved.token !== 'string') throw new WalletError('账本锁异常，已停止写入以保护记录');
    let running = true; try { process.kill(saved.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') running = false; }
    if (running) throw new WalletError('额度正在更新，请稍后重试；本次未向上游提交');
    fs.unlinkSync(lock);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error instanceof WalletError ? error : new WalletError('账本锁不可读取，原文件已保留'); }
  const token = randomUUID();
  try { fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 }); }
  catch { throw new WalletError('额度正在更新，请稍后重试；本次未向上游提交'); }
  heldLocks.add(lock);
  try { return work(); }
  finally { heldLocks.delete(lock); try { if (JSON.parse(fs.readFileSync(lock, 'utf8')).token === token) fs.unlinkSync(lock); } catch { /* Preserve a replacement or damaged lock. */ } }
}

/** 账本作用域：owner（管理员）用主账本；普通用户用独立钱包文件，实现「每人独立计费」。 */
function ledgerPathFor(scope?: string): string {
  if (!scope) return path.join(dataDir, 'billing-ledger.json');
  const safe = scope.replace(/[^A-Za-z0-9_-]/g, '');
  return path.join(dataDir, 'wallets', `${safe}.json`);
}

function safeScope(scope?: string): string {
  return scope ? scope.replace(/[^A-Za-z0-9_-]/g, '') : 'owner';
}

function backupDirFor(scope?: string): string {
  return scope
    ? path.join(dataDir, 'billing-backups', 'wallets', safeScope(scope))
    : path.join(dataDir, 'billing-backups');
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

function emptyLedger(): BillingLedger {
  return { version: 1, balance: 0, transactions: [] };
}

function readLedger(scope?: string): BillingLedger {
  const ledgerPath = ledgerPathFor(scope);
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as Partial<BillingLedger>;
    if (!Number.isFinite(parsed.balance) || !Array.isArray(parsed.transactions)) throw new Error('账本格式损坏，已停止写入以保护原记录');
    return {
      version: 1,
      balance: round(Number(parsed.balance)),
      transactions: parsed.transactions as BillingTransaction[],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyLedger();
    throw error;
  }
}

function writeLedger(ledger: BillingLedger, scope?: string): void {
  const ledgerPath = ledgerPathFor(scope);
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  // 每个账本在覆盖前保存「上一份可用版本」和每日首份快照；主账本、多人钱包都保护。
  if (fs.existsSync(ledgerPath)) {
    const backupDir = backupDirFor(scope);
    fs.mkdirSync(backupDir, { recursive: true });
    const prefix = scope ? `wallet-${safeScope(scope)}` : 'billing-ledger';
    const dailyPath = path.join(backupDir, `${prefix}-${new Date().toISOString().slice(0, 10)}.json`);
    if (!fs.existsSync(dailyPath)) fs.copyFileSync(ledgerPath, dailyPath);
    fs.copyFileSync(ledgerPath, path.join(backupDir, `${prefix}-last-good.json`));
  }
  const tempPath = `${ledgerPath}.${randomUUID()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(ledger, null, 2), 'utf8');
  fs.renameSync(tempPath, ledgerPath);
}

function addTransaction(
  type: BillingTransactionType,
  amount: number,
  details: Omit<BillingTransaction, 'id' | 'type' | 'amount' | 'balanceAfter' | 'createdAt'>,
  scope?: string,
): BillingTransaction {
  return withLedgerLock(scope, () => {
  const ledger = readLedger(scope);
  const normalized = round(amount);
  if (!Number.isFinite(normalized) || normalized < 0) throw new Error('积分金额必须是有效的非负数');
  if (scope && type === 'expense' && ledger.balance < normalized) throw new WalletError(`可用额度不足：本次预扣 ¥${normalized.toFixed(4)}，当前 ¥${ledger.balance.toFixed(4)}，请联系管理员发放额度`, 402);
  if (type === 'recharge' || type === 'refund') ledger.balance = round(ledger.balance + normalized);
  if (type === 'expense') ledger.balance = round(ledger.balance - normalized);
  const transaction: BillingTransaction = {
    id: randomUUID(),
    type,
    amount: normalized,
    balanceAfter: ledger.balance,
    note: details.note.trim(),
    taskId: details.taskId,
    modelId: details.modelId,
    modelLabel: details.modelLabel,
    estimatedAmount: details.estimatedAmount,
    estimatedPricePerMillionTokens: details.estimatedPricePerMillionTokens,
    actualAmount: details.actualAmount,
    durationSeconds: details.durationSeconds,
    actualCostPerSecond: details.actualCostPerSecond,
    billingSource: details.billingSource,
    occurredAt: details.occurredAt,
    reference: details.reference,
    settledAt: details.settledAt,
    createdAt: new Date().toISOString(),
  };
  ledger.transactions = [transaction, ...ledger.transactions];
  writeLedger(ledger, scope);
  return transaction;
  });
}

export function getBillingSummary(scope?: string) {
  const ledger = readLedger(scope);
  const totalRecharged = round(ledger.transactions
    .filter((item) => item.type === 'recharge')
    .reduce((sum, item) => sum + item.amount, 0));
  const totalSpent = round(ledger.transactions
    .filter((item) => item.type === 'expense')
    .reduce((sum, item) => sum + item.amount, 0));
  const totalRefunded = round(ledger.transactions
    .filter((item) => item.type === 'refund')
    .reduce((sum, item) => sum + item.amount, 0));
  const lastAutomaticSettlement = ledger.transactions
    .map((item) => item.settledAt)
    .filter((value): value is string => !!value)
    .sort()
    .at(-1);
  const refundedTaskIds = new Set(ledger.transactions
    .filter((item) => item.type === 'refund' && item.taskId)
    .map((item) => item.taskId as string));
  const baseExpenses = ledger.transactions.filter((item) =>
    item.type === 'expense'
    && !!item.taskId
    && (item.estimatedAmount !== undefined || item.billingSource === 'local-estimate'));
  const usageSettledTaskCount = new Set(baseExpenses
    .filter((item) => item.actualAmount !== undefined && item.billingSource === 'newtoken-usage')
    .map((item) => item.taskId as string)).size;
  const estimateOnlyTaskCount = new Set(baseExpenses
    .filter((item) => (item.actualAmount === undefined || item.billingSource === 'mediakit-calculated') && !refundedTaskIds.has(item.taskId as string))
    .map((item) => item.taskId as string)).size;
  const computedBalance = round(totalRecharged + totalRefunded - totalSpent);
  const balanceDifference = round(ledger.balance - computedBalance);
  const reconciliation = {
    computedBalance,
    balanceDifference,
    netSpent: round(totalSpent - totalRefunded),
    ledgerHealthy: Math.abs(balanceDifference) < 0.0001,
    rechargeCount: ledger.transactions.filter((item) => item.type === 'recharge').length,
    usageSettledTaskCount,
    estimateOnlyTaskCount,
    refundRecordCount: ledger.transactions.filter((item) => item.type === 'refund').length,
    unpricedRecordCount: ledger.transactions.filter((item) => item.type === 'unpriced').length,
    legacyUnlinkedRecordCount: ledger.transactions.filter((item) =>
      (item.type === 'expense' || item.type === 'refund' || item.type === 'unpriced') && !item.taskId).length,
  };
  const backupDir = backupDirFor(scope);
  const prefix = scope ? `wallet-${safeScope(scope)}` : 'billing-ledger';
  const backupFiles = fs.existsSync(backupDir)
    ? fs.readdirSync(backupDir).filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
    : [];
  const lastGoodPath = path.join(backupDir, `${prefix}-last-good.json`);
  const backup = {
    enabled: true,
    snapshotCount: backupFiles.length,
    lastBackupAt: fs.existsSync(lastGoodPath) ? fs.statSync(lastGoodPath).mtime.toISOString() : undefined,
  };
  return {
    balance: ledger.balance,
    totalRecharged,
    totalSpent,
    totalRefunded,
    lastAutomaticSettlement,
    reconciliation,
    backup,
    transactions: ledger.transactions,
  };
}

/** 只读查询当前余额（用于生成前的余额门控）。 */
export function getBalance(scope?: string): number {
  return readLedger(scope).balance;
}

export function recordRecharge(
  amount: number,
  note: string,
  scope?: string,
  metadata?: { occurredAt?: string; reference?: string },
): BillingTransaction {
  if (amount <= 0) throw new Error('充值积分必须大于 0');
  return addTransaction('recharge', amount, {
    note: note || '手动充值',
    billingSource: 'manual',
    occurredAt: metadata?.occurredAt,
    reference: metadata?.reference,
  }, scope);
}

export function recordExpense(
  amount: number,
  details: {
    note: string;
    taskId?: string;
    modelId?: string;
    modelLabel?: string;
    estimatedAmount?: number;
    estimatedPricePerMillionTokens?: number;
    durationSeconds?: number;
    billingSource?: BillingTransaction['billingSource'];
    occurredAt?: string;
    reference?: string;
  },
  scope?: string,
): BillingTransaction {
  if (amount <= 0) throw new Error('支出积分必须大于 0');
  return addTransaction('expense', amount, details, scope);
}

export function recordRefund(
  amount: number,
  details: { note: string; taskId?: string; modelId?: string; modelLabel?: string; billingSource?: BillingTransaction['billingSource'] },
  scope?: string,
): BillingTransaction {
  if (amount <= 0) throw new Error('退款积分必须大于 0');
  return addTransaction('refund', amount, details, scope);
}

export function recordUnpricedTask(details: {
  note: string;
  taskId: string;
  modelId: string;
  modelLabel: string;
}, scope?: string): BillingTransaction {
  return addTransaction('unpriced', 0, details, scope);
}

export function attachTaskId(transactionId: string, taskId: string, scope?: string): void {
  withLedgerLock(scope, () => {
  const ledger = readLedger(scope);
  const target = ledger.transactions.find((item) => item.id === transactionId);
  if (!target) return;
  target.taskId = taskId;
  writeLedger(ledger, scope);
  });
}

/** Idempotent enhancement reservation, sharing the same wallet as generation. */
export function reserveScopedExpense(amount: number, details: Parameters<typeof recordExpense>[1] & { taskId: string }, scope: string): BillingTransaction {
  return withLedgerLock(scope, () => {
    const ledger = readLedger(scope), existing = ledger.transactions.find(item => item.type === 'expense' && item.taskId === details.taskId);
    if (existing) {
      if (ledger.transactions.some(item => item.type === 'refund' && item.taskId === details.taskId)) throw new WalletError('此任务的预扣已退回，不能据旧记录再次提交，请联系管理员核对');
      if (existing.amount !== round(amount)) throw new WalletError('原任务预扣金额与当前估价不同，已停止提交');
      return existing;
    }
    return recordExpense(amount, details, scope);
  });
}

/** 读取某个任务的原始支出记录，不修改账本。 */
export function getExpenseByTaskId(taskId: string, scope?: string): BillingTransaction | undefined {
  const expenses = readLedger(scope).transactions.filter((item) => item.type === 'expense' && item.taskId === taskId);
  // 校准差额本身也可能是一笔 expense；始终优先返回最初的预扣记录，避免重复校准。
  return expenses.find((item) => item.estimatedAmount !== undefined || item.billingSource === 'local-estimate')
    || expenses[expenses.length - 1];
}

/**
 * 用 NewToken 官方任务返回的 usage.total_tokens 校准本地预扣。
 * 只处理一次：actualAmount/settledAt 是幂等标记；差额另记一笔补扣或退款，保持审计轨迹。
 */
export function settleTaskUsage(
  taskId: string,
  actualAmount: number,
  details: { note: string; modelId?: string; modelLabel?: string; billingSource?: 'newtoken-usage' | 'mediakit-calculated' },
  scope?: string,
): BillingTransaction | undefined {
  return withLedgerLock(scope, () => {
  const ledger = readLedger(scope);
  const expenses = ledger.transactions.filter((item) => item.type === 'expense' && item.taskId === taskId);
  const expense = expenses.find((item) => item.estimatedAmount !== undefined || item.billingSource === 'local-estimate')
    || expenses[expenses.length - 1];
  if (!expense || !Number.isFinite(actualAmount) || actualAmount < 0) return undefined;

  const inferredDuration = expense.durationSeconds
    ?? Number(/(?:·|•)\s*(\d+(?:\.\d+)?)\s*秒/.exec(expense.note)?.[1]);
  // 兼容第一次上线前已校准的旧记录：补写时长和真实每秒价格，但不重复记账。
  if (expense.actualAmount !== undefined) {
    let changed = false;
    if (Number.isFinite(inferredDuration) && inferredDuration > 0 && expense.durationSeconds === undefined) {
      expense.durationSeconds = inferredDuration;
      changed = true;
    }
    if (expense.actualCostPerSecond === undefined && expense.durationSeconds && expense.durationSeconds > 0) {
      expense.actualCostPerSecond = round(expense.actualAmount / expense.durationSeconds);
      changed = true;
    }
    if (changed) writeLedger(ledger, scope);
    return expense;
  }

  const actual = round(actualAmount);
  const estimated = round(expense.estimatedAmount ?? expense.amount);
  if (Number.isFinite(inferredDuration) && inferredDuration > 0) expense.durationSeconds = inferredDuration;
  expense.estimatedAmount = estimated;
  expense.actualAmount = actual;
  expense.actualCostPerSecond = expense.durationSeconds && expense.durationSeconds > 0
    ? round(actual / expense.durationSeconds)
    : undefined;
  expense.billingSource = details.billingSource || 'newtoken-usage';
  expense.settledAt = new Date().toISOString();

  const delta = round(actual - estimated);
  if (delta === 0) {
    writeLedger(ledger, scope);
    return expense;
  }

  const adjustmentType: BillingTransactionType = delta > 0 ? 'expense' : 'refund';
  const adjustmentAmount = Math.abs(delta);
  ledger.balance = round(ledger.balance + (adjustmentType === 'refund' ? adjustmentAmount : -adjustmentAmount));
  const adjustment: BillingTransaction = {
    id: randomUUID(),
    type: adjustmentType,
    amount: adjustmentAmount,
    balanceAfter: ledger.balance,
    note: `${details.note}：预扣 ¥${estimated.toFixed(4)}，实际 ¥${actual.toFixed(4)}（按 ${adjustmentType === 'expense' ? '差额补扣' : '差额退回'}）`,
    taskId,
    modelId: details.modelId || expense.modelId,
    modelLabel: details.modelLabel || expense.modelLabel,
    billingSource: details.billingSource || 'newtoken-usage',
    createdAt: new Date().toISOString(),
  };
  ledger.transactions = [adjustment, ...ledger.transactions];
  writeLedger(ledger, scope);
  return adjustment;
  });
}

/** 幂等退回失败任务的本地预扣积分；不代表上游平台实际退款。 */
export function refundFailedTask(taskId: string, scope?: string): BillingTransaction | undefined {
  return withLedgerLock(scope, () => {
  const ledger = readLedger(scope);
  const expense = getExpenseByTaskId(taskId, scope);
  if (!expense) return undefined;
  const alreadyRefunded = ledger.transactions.some((item) => item.type === 'refund' && item.taskId === taskId);
  if (alreadyRefunded) return undefined;
  return recordRefund(expense.amount, {
    note: `任务失败，本地预扣积分已退回（不代表上游平台退款）：${expense.modelLabel || expense.modelId || taskId}`,
    taskId,
    modelId: expense.modelId,
    modelLabel: expense.modelLabel,
  }, scope);
  });
}
