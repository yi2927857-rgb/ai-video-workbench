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
  estimatedAmount?: number;
  actualAmount?: number;
  durationSeconds?: number;
  actualCostPerSecond?: number;
  billingSource?: 'manual' | 'local-estimate' | 'zongheng-estimate' | 'newtoken-usage' | 'mediakit-calculated';
  occurredAt?: string;
  reference?: string;
  settledAt?: string;
  createdAt: string;
}

export interface BillingSummary {
  balance: number;
  totalRecharged: number;
  totalSpent: number;
  totalRefunded: number;
  lastAutomaticSettlement?: string;
  reconciliation: {
    computedBalance: number;
    balanceDifference: number;
    netSpent: number;
    ledgerHealthy: boolean;
    rechargeCount: number;
    usageSettledTaskCount: number;
    estimateOnlyTaskCount: number;
    refundRecordCount: number;
    unpricedRecordCount: number;
    legacyUnlinkedRecordCount: number;
  };
  backup: {
    enabled: boolean;
    snapshotCount: number;
    lastBackupAt?: string;
  };
  platformAccountWallet?: { status: 'not-configured' | 'available' | 'error'; balanceCny?: number; usedCny?: number; checkedAt?: string; error?: string };
  platformWallet?: {
    balanceCny: number;
    anchorBalanceCny: number;
    anchorAt: string;
    note: string;
    source: 'manual-anchor';
    updatedAt: string;
    lastRefreshAt?: string;
    lastRefreshError?: string;
    spentSinceAnchorCny: number;
    refundedSinceAnchorCny: number;
    netSpentSinceAnchorCny: number;
    eventCountSinceAnchor: number;
    automaticTopUpSync: false;
  };
  transactions: BillingTransaction[];
}
