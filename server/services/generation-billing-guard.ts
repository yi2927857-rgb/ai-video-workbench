export type GenerationBillingGuardResult =
  | { allowed: true }
  | { allowed: false; status: 402 | 409; message: string };

/**
 * Regular workbench users must have a known positive estimate and enough
 * balance before any upstream generation request. Admin generation remains
 * governed by the existing owner-account behavior.
 */
export function checkGenerationBillingGuard(input: {
  isAdmin: boolean;
  scope?: string;
  estimatedCost?: number;
  balance?: number;
  itemLabel: string;
}): GenerationBillingGuardResult {
  if (input.isAdmin || !input.scope) return { allowed: true };

  if (input.estimatedCost === undefined || !Number.isFinite(input.estimatedCost) || input.estimatedCost <= 0) {
    return {
      allowed: false,
      status: 409,
      message: `${input.itemLabel}价格尚未确认，普通用户暂不可生成；请管理员核价后再开放`,
    };
  }

  const balance = Number.isFinite(input.balance) ? input.balance as number : 0;
  if (balance < input.estimatedCost) {
    return {
      allowed: false,
      status: 402,
      message: `余额不足：本次预估 ¥${input.estimatedCost.toFixed(4)}，当前余额 ¥${balance.toFixed(4)}，请充值后再试`,
    };
  }

  return { allowed: true };
}
