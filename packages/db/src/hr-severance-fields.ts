export interface HrSeveranceInput {
  regime: "new" | "old" | "mixed";
  newSystemStartOn?: string | null;
  monthlyAverageWageMinor?: number | null;
  averageWageBasis?: string;
  entitled?: boolean;
  mode: "auto" | "manual";
  adjustmentReason?: string;
}
export interface HrSeveranceService { years: number; months: number; days: number }
export interface HrSeveranceEstimate {
  version: "tw-severance-v1";
  serviceStartOn: string;
  lastDay: string;
  regime: HrSeveranceInput["regime"];
  newSystemStartOn: string | null;
  entitled: boolean;
  averagePeriod: { start: string; endExclusive: string };
  wageMonths: Array<{ periodKey: string; runId: string | null; wageMinor: number | null; issue: string | null }>;
  monthlyAverageWageMinor: number | null;
  averageWageFraction: { numeratorMinor: number; denominator: number } | null;
  averageWageSource: "payroll" | "manual" | "not_applicable";
  averageWageBasis: string;
  oldService: HrSeveranceService;
  newService: HrSeveranceService;
  oldBaseTwelfths: number;
  newBase720ths: number;
  automaticMinor: number | null;
  formula: string;
  warnings: string[];
}
export interface HrSeveranceSnapshot extends HrSeveranceEstimate {
  finalMinor: number;
  mode: "auto" | "manual";
  adjustmentReason: string;
}
