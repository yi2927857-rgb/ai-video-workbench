export interface TokenPriceEvidence {
  priceCnyPerMillionTokens: number;
  groupRatio: number;
  group: string;
  observedAt: string;
  stale: boolean;
}

/** 开源单机版不依赖私有上游账单日志，统一使用模型配置中的参考估算或上游实时返回。 */
export function observedTokenPrice(_accountLabel: string, _platformModel: string): TokenPriceEvidence | undefined {
  return undefined;
}
