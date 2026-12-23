export interface HrOffboardingBonusInput {
  mode: "auto" | "manual";
  sourceHash: string;
  adjustmentReason?: string;
  resolveDeferred?: boolean;
}
export interface HrOffboardingBonusItem {
  policyId: string;
  policyVersionId: string;
  policyMemberId: string;
  policyName: string;
  bonusKind: "team_performance" | "individual_performance";
  performancePeriod: "current_month" | "previous_month";
  sourceMonth: string;
  sourceStart: string;
  sourceEnd: string;
  scopeIds: string[];
  status: "calculated" | "deferred" | "already_settled" | "manual";
  automaticMinor: number | null;
  reason: string;
  formulaDetail: string;
  revenueMinor: number;
  revenueByScopeMinor: Record<string, number>;
  poolAmountMinor: number;
  ratePpm: number;
  guaranteeMinor: number;
  weightUnits: number;
  weightedTotal: number;
  scheduledDays: number | null;
  covered: boolean;
  settledIn: Array<{ runId: string; periodKey: string }>;
}
export interface HrOffboardingBonusEstimate {
  version: "hr-offboarding-bonus-v1";
  employmentId: string;
  lastDay: string;
  periodKey: string;
  sourceHash: string;
  calculatedMinor: number;
  automaticMinor: number | null;
  deferredCount: number;
  items: HrOffboardingBonusItem[];
  warnings: string[];
}
export interface HrOffboardingBonusSnapshot extends HrOffboardingBonusEstimate {
  mode: "auto" | "manual";
  finalMinor: number;
  adjustmentReason: string;
  resolveDeferred: boolean;
  legacyInput: boolean;
}
