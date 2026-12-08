import { cashFlowMaxPeriods } from '../api/cashFlows.ts';
import type { CashFlowAllocationPeriod, CashFlowPeriodResult, CashFlowResponse } from '../api/cashFlows.ts';

export const cashFlowShareFields = ['costShare', 'revenueShare'] as const;
export type CashFlowShareField = typeof cashFlowShareFields[number];
const fullShare = 1_000_000n;
const columnNames = { costShare: 'затрат', revenueShare: 'поступлений' };

export function formatShareUnits(units: bigint): string {
  const whole = units / 10_000n;
  const fraction = (units % 10_000n).toString().padStart(4, '0').replace(/0+$/, '');
  return fraction ? `${whole},${fraction}` : whole.toString();
}

export function parseCashFlowShare(text: string): { units: bigint } | { error: string } {
  const value = text.trim();
  if (!value) return { error: 'Укажите долю.' };
  if (!/^(?:\d+(?:[.,]\d{1,4})?|[.,]\d{1,4})$/.test(value))
    return { error: 'Введите неотрицательное число с точностью до четырёх знаков.' };
  const [whole, fraction = ''] = value.split(/[.,]/);
  const units = BigInt((whole || '0') + fraction.padEnd(4, '0'));
  return units <= fullShare ? { units } : { error: 'Доля должна быть от 0 до 100%.' };
}

export function canEditAllocation(data: CashFlowResponse): boolean {
  return data.restrictionCode === null && data.allocationState !== 'unsupported_duration'
    && data.projectDuration >= 1 && data.projectDuration <= Math.min(data.maxPeriods, cashFlowMaxPeriods);
}

export function allocationDraft(data: CashFlowResponse): CashFlowAllocationPeriod[] {
  if (!canEditAllocation(data)) return [];
  const saved = new Map(data.periods.map(period => [period.periodNumber, period]));
  return Array.from({ length: data.projectDuration }, (_, index) => {
    const periodNumber = index + 1;
    const row = saved.get(periodNumber);
    return { periodNumber, costShare: row ? formatShareUnits(BigInt(row.costShare.replace('.', ''))) : '',
      revenueShare: row ? formatShareUnits(BigInt(row.revenueShare.replace('.', ''))) : '' };
  });
}

export function fitAllocationDraft(data: CashFlowResponse, draft: CashFlowAllocationPeriod[]): CashFlowAllocationPeriod[] {
  const prior = new Map(draft.map(row => [row.periodNumber, row]));
  return allocationDraft(data).map(row => prior.get(row.periodNumber) ?? row);
}

export function sameAllocationDraft(left: CashFlowAllocationPeriod[], right: CashFlowAllocationPeriod[]) {
  return left.length === right.length && left.every((row, index) => row.periodNumber === right[index].periodNumber
    && row.costShare === right[index].costShare && row.revenueShare === right[index].revenueShare);
}

export function validateCashFlowDraft(draft: CashFlowAllocationPeriod[]) {
  const fields: Record<string, string> = {};
  const totals = { costShare: 0n, revenueShare: 0n };
  const complete = { costShare: true, revenueShare: true };
  const periods = draft.map((row, index) => {
    const clean = { ...row };
    for (const field of cashFlowShareFields) {
      const parsed = parseCashFlowShare(row[field]);
      if ('error' in parsed) {
        fields[`periods[${index}].${field}`] = parsed.error;
        complete[field] = false;
      } else {
        totals[field] += parsed.units;
        clean[field] = formatShareUnits(parsed.units).replace(',', '.');
      }
    }
    return clean;
  });
  const columnErrors = cashFlowShareFields.filter(field => complete[field] && totals[field] !== fullShare)
    .map(field => `Сумма долей ${columnNames[field]} должна равняться 100%.`);
  return { fields, totals, complete, columnErrors,
    periods: draft.length > 0 && !Object.keys(fields).length && !columnErrors.length ? periods : null };
}

export function cashFlowDisplayTotals(periods: CashFlowPeriodResult[]): Omit<CashFlowPeriodResult, 'periodNumber'> {
  const cents = (text: string) => BigInt(text.replace('.', ''));
  const text = (value: bigint) => {
    const digits = (value < 0n ? -value : value).toString().padStart(3, '0');
    return `${value < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
  };
  let costs = 0n, revenue = 0n, net = 0n;
  for (const period of periods) {
    costs += cents(period.periodCosts);
    revenue += cents(period.periodRevenue);
    net += cents(period.netCashFlow);
  }
  return { periodCosts: text(costs), periodRevenue: text(revenue), netCashFlow: text(net),
    cumulativeCashFlow: periods.at(-1)?.cumulativeCashFlow ?? '0.00' };
}
