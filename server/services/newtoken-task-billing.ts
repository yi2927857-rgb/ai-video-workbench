import { findNewTokenModel } from '../config/newtoken-models.ts';
import { getExpenseByTaskId, settleTaskUsage } from './billing-store.ts';

/** 官方任务完成后，用实际 usage 校准原预扣；settleTaskUsage 自带幂等保护。 */
export function settleNewTokenTaskUsage(taskId: string, totalTokens: number, scope?: string | null): void {
  if (!Number.isFinite(totalTokens) || totalTokens <= 0) return;
  const expense = getExpenseByTaskId(taskId, scope || undefined);
  const model = expense?.modelId ? findNewTokenModel(expense.modelId) : undefined;
  if (!expense || !model || model.billingMode !== 'per-million-tokens') return;
  const price = expense.estimatedPricePerMillionTokens ?? model.priceCnyPerMillionTokens;
  if (price === undefined) return;
  const actualAmount = Math.round((price * totalTokens / 1_000_000 + Number.EPSILON) * 10_000) / 10_000;
  settleTaskUsage(taskId, actualAmount, {
    note: `NewToken usage 实际结算 ${totalTokens.toLocaleString('en-US')} Token`,
    modelId: model.id,
    modelLabel: model.label,
  }, scope || undefined);
}
