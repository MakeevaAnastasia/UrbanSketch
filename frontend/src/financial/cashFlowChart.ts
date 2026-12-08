import type { CashFlowPeriodResult, CashFlowResponse } from '../api/cashFlows.ts';
import { formatResultMoney } from './formatResult.ts';

export const cashFlowChartSeries = [
  { field: 'periodCosts', label: 'Затраты' },
  { field: 'periodRevenue', label: 'Поступления' },
  { field: 'netCashFlow', label: 'Чистый поток' },
  { field: 'cumulativeCashFlow', label: 'Накопленный поток' },
] as const;
export type CashFlowChartField = typeof cashFlowChartSeries[number]['field'];
export const cashFlowChartHeight = 236;
export const cashFlowChartBottom = cashFlowChartHeight - 36;
const chartTop = 15;
const plotPadding = 12;
const minYearWidth = 52;
const units = [
  { value: 1e9, label: 'млрд ₽' }, { value: 1e6, label: 'млн ₽' }, { value: 1e3, label: 'тыс. ₽' }, { value: 1, label: '₽' },
];
const tickFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

export function currentCashFlowPeriods(data: CashFlowResponse | null, blocked: boolean): CashFlowPeriodResult[] | null {
  if (blocked || data?.resultState !== 'current') return null;
  const periods = data.result?.periods;
  return periods?.length ? periods : null;
}

export function formatCashFlowChartValue(field: CashFlowChartField, exact: string): string {
  const money = formatResultMoney(exact);
  return (field === 'netCashFlow' || field === 'cumulativeCashFlow') && !money.startsWith('-') && money !== '0 ₽'
    ? `+${money}` : money;
}

function tickStep(span: number): number {
  const target = span / 4;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const factor = [1, 2, 2.5, 5, 10].find(candidate => target <= candidate * magnitude) ?? 10;
  return Math.max(0.01, factor * magnitude);
}

export function buildCashFlowChart(periods: readonly CashFlowPeriodResult[], viewportWidth: number,
  visible: readonly CashFlowChartField[] = cashFlowChartSeries.map(series => series.field)) {
  // Only diagram geometry uses floating point. Exact strings remain attached to their periods.
  const values = periods.map(period => cashFlowChartSeries.map(({ field }) => {
    const coordinate = Number(period[field]);
    if (!Number.isFinite(coordinate) || Math.abs(coordinate) > 1e18) throw new RangeError('Invalid cash flow chart value');
    return coordinate;
  }));
  let low = 0, high = 0;
  for (const row of values) for (const [index, { field }] of cashFlowChartSeries.entries()) {
    if (!visible.includes(field)) continue;
    low = Math.min(low, row[index]);
    high = Math.max(high, row[index]);
  }
  const unit = units.find(candidate => Math.max(-low, high) >= candidate.value) ?? units[units.length - 1];
  const step = tickStep(high === low ? 1 : high - low);
  const firstTick = Math.floor(low / step);
  const lastTick = high === low ? 4 : Math.ceil(high / step);
  const y = (value: number) => chartTop + (lastTick - value / step) / (lastTick - firstTick) * (cashFlowChartBottom - chartTop);
  const ticks = Array.from({ length: lastTick - firstTick + 1 }, (_, index) => {
    const value = (firstTick + index) * step;
    return { value, y: y(value), label: tickFormat.format(value / unit.value) };
  });
  const zeroY = y(0);
  const width = Math.max(Number.isFinite(viewportWidth) ? viewportWidth : 0, periods.length * minYearWidth + 2 * plotPadding);
  const yearWidth = (width - 2 * plotPadding) / Math.max(1, periods.length);
  const barFields = cashFlowChartSeries.slice(0, 3).map(({ field }, fieldIndex) => ({ field, fieldIndex }))
    .filter(({ field }) => visible.includes(field));
  const showCumulative = visible.includes('cumulativeCashFlow');
  const barWidth = Math.min(24, (yearWidth - 8) / Math.max(1, barFields.length) - 4);
  const barsWidth = barFields.length * (barWidth + 4) - 4;
  const years = periods.map((period, index) => {
    const x = plotPadding + (index + 0.5) * yearWidth;
    const bars = barFields.map(({ field, fieldIndex }, barIndex) => {
      const valueY = y(values[index][fieldIndex]);
      return { field, x: x - barsWidth / 2 + barIndex * (barWidth + 4), y: Math.min(zeroY, valueY), height: Math.abs(valueY - zeroY) };
    });
    return { period, x, bars, cumulativeY: showCumulative ? y(values[index][3]) : zeroY,
      showLabel: periods.length <= 12 || index % 5 === 0 || index === periods.length - 1 };
  });
  return { width, yearWidth, barWidth, zeroY, ticks, unit: unit.label, years, showCumulative };
}
