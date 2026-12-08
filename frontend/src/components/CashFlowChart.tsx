import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CashFlowPeriodResult } from '../api/cashFlows.ts';
import { buildCashFlowChart, cashFlowChartBottom, cashFlowChartHeight, cashFlowChartSeries,
  formatCashFlowChartValue } from '../financial/cashFlowChart.ts';
import type { CashFlowChartField } from '../financial/cashFlowChart.ts';

const colors = {
  periodCosts: '#92400e', periodRevenue: '#0369a1', netCashFlow: '#5b21b6', cumulativeCashFlow: '#047857',
};
const swatches: Record<CashFlowChartField, string> = {
  periodCosts: 'border border-amber-800 bg-[repeating-linear-gradient(135deg,#fef3c7_0px,#fef3c7_3px,#d97706_3px,#d97706_4px)]',
  periodRevenue: 'bg-sky-700', netCashFlow: 'border-2 border-violet-800 bg-violet-100',
  cumulativeCashFlow: 'h-0 border-t-2 border-dashed border-emerald-700',
};

export function CashFlowChart({ periods }: { periods: readonly CashFlowPeriodResult[] }) {
  const headingId = useId();
  const helpId = useId();
  const costPattern = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [selectedPeriod, setSelectedPeriod] = useState<number | null>(null);
  const [visible, setVisible] = useState<CashFlowChartField[]>(() => cashFlowChartSeries.map(series => series.field));
  const hasPeriods = periods.length > 0;
  const chart = useMemo(() => buildCashFlowChart(periods, viewportWidth, visible), [periods, viewportWidth, visible]);

  useLayoutEffect(() => {
    const region = plot.current;
    if (!region) return;
    const measure = () => setViewportWidth(region.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(region);
    return () => observer.disconnect();
  }, [hasPeriods]);

  if (!hasPeriods) return null;

  const selected = chart.years.find(year => year.period.periodNumber === selectedPeriod) ?? chart.years[0];
  const axisWidth = Math.max(50, Math.max(...chart.ticks.map(tick => tick.label.length)) * 7 + 12);
  const scrollable = viewportWidth > 0 && chart.width > viewportWidth;

  function chooseYear(value: string) {
    const year = chart.years.find(item => String(item.period.periodNumber) === value);
    if (!year) return;
    setSelectedPeriod(year.period.periodNumber);
    const region = plot.current;
    if (region && (year.x - chart.yearWidth / 2 < region.scrollLeft
      || year.x + chart.yearWidth / 2 > region.scrollLeft + region.clientWidth)) {
      region.scrollLeft = year.x - region.clientWidth / 2;
    }
  }

  function toggle(field: CashFlowChartField) {
    setVisible(current => current.includes(field)
      ? current.length > 1 ? current.filter(item => item !== field) : current
      : [...current, field]);
  }

  return <figure className="mt-7 min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-5"
    aria-labelledby={headingId} aria-describedby={helpId} data-cash-flow-chart>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 id={headingId} className="font-semibold">График денежных потоков</h3>
        <p className="mt-1 text-sm text-slate-600" data-chart-unit>Шкала · {chart.unit}</p>
      </div>
      <label className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
        Год для подсказки
        <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-slate-900 focus-visible:outline-sky-700"
          value={selected.period.periodNumber} onChange={event => chooseYear(event.currentTarget.value)}>
          {periods.map(period => <option key={period.periodNumber} value={period.periodNumber}>{period.periodNumber}</option>)}
        </select>
      </label>
    </div>
    <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Ряды графика">
      {cashFlowChartSeries.map(({ field, label }) => {
        const shown = visible.includes(field);
        return <button key={field} type="button" aria-pressed={shown} aria-disabled={shown && visible.length === 1}
          onClick={() => toggle(field)} className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs sm:text-sm focus-visible:outline-sky-700 ${
            shown ? 'border-slate-300 bg-slate-50 text-slate-800' : 'border-slate-200 bg-white text-slate-500 line-through'}`}>
          <span aria-hidden="true" className={`w-4 shrink-0 rounded-sm ${field === 'cumulativeCashFlow' ? '' : 'h-3'} ${swatches[field]}`} />
          {label}
        </button>;
      })}
    </div>
    <p id={helpId} className="mt-3 text-xs text-slate-600">Выберите год в списке или нажмите на него на графике.
      {scrollable && ' Область графика прокручивается по горизонтали.'}
    </p>
    <div className="mt-2 grid min-w-0 rounded-lg border border-slate-200" style={{ gridTemplateColumns: `${axisWidth}px minmax(0, 1fr)` }}>
      <svg width={axisWidth} height={cashFlowChartHeight} aria-hidden="true" className="block border-r border-slate-200 bg-slate-50 text-slate-700">
        {chart.ticks.map(tick => <text key={tick.value} x={axisWidth - 8} y={tick.y} textAnchor="end"
          dominantBaseline="middle" fill="currentColor" fontSize="11">{tick.label}</text>)}
        <text x={axisWidth - 8} y={cashFlowChartBottom + 23} textAnchor="end" fill="currentColor" fontSize="11">Год</text>
      </svg>
      <div ref={plot} tabIndex={scrollable ? 0 : undefined} role="region" aria-label="Область графика по годам"
        data-cash-flow-plot className="min-w-0 overflow-x-auto focus-visible:outline-sky-700">
        <svg width={chart.width} height={cashFlowChartHeight} aria-hidden="true" className="block max-w-none">
          <defs><pattern id={costPattern} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="#fef3c7" /><path d="M0 0 V5" stroke="#d97706" strokeWidth="1.5" />
          </pattern></defs>
          <rect x={selected.x - chart.yearWidth / 2} y="0" width={chart.yearWidth} height={cashFlowChartHeight} fill="#f1f5f9" />
          {chart.ticks.map(tick => <line key={tick.value} x1={0} x2={chart.width} y1={tick.y} y2={tick.y}
            stroke={tick.value === 0 ? '#475569' : '#e2e8f0'} strokeWidth={tick.value === 0 ? 1.5 : 1}
            data-chart-zero={tick.value === 0 ? '' : undefined} />)}
          {chart.years.map(({ period, x, bars, showLabel }) => <g key={period.periodNumber} data-chart-period={period.periodNumber}>
            {bars.map(bar => bar.height < 1
              ? <line key={bar.field} x1={bar.x} x2={bar.x + chart.barWidth} y1={bar.y} y2={bar.y}
                stroke={colors[bar.field]} strokeWidth="2" data-chart-series={bar.field} />
              : <rect key={bar.field} x={bar.x} y={bar.y} width={chart.barWidth} height={bar.height}
                fill={bar.field === 'periodCosts' ? `url(#${costPattern})` : bar.field === 'netCashFlow' ? '#ede9fe' : colors.periodRevenue}
                stroke={colors[bar.field]} data-chart-series={bar.field} />)}
            {showLabel && <text x={x} y={cashFlowChartBottom + 23} textAnchor="middle" fontSize="11"
              fontWeight={period === selected.period ? 700 : 400} fill="#334155" data-chart-year-label>{period.periodNumber}</text>}
          </g>)}
          {chart.showCumulative && <g stroke={colors.cumulativeCashFlow} data-chart-series="cumulativeCashFlow">
            <polyline points={chart.years.map(year => `${year.x},${year.cumulativeY}`).join(' ')} fill="none"
              strokeWidth="2.5" strokeDasharray="5 3" />
            {chart.years.map(year => <circle key={year.period.periodNumber} cx={year.x} cy={year.cumulativeY}
              r={year === selected ? 4.5 : 3} strokeWidth="2" fill="white" />)}
          </g>}
          {chart.years.map(year => <rect key={year.period.periodNumber} x={year.x - chart.yearWidth / 2} y="0"
            width={chart.yearWidth} height={cashFlowChartHeight} fill="transparent" className="cursor-pointer"
            data-chart-target={year.period.periodNumber}
            onPointerEnter={event => { if (event.pointerType === 'mouse') setSelectedPeriod(year.period.periodNumber); }}
            onClick={() => setSelectedPeriod(year.period.periodNumber)} />)}
        </svg>
      </div>
    </div>
    <div className="mt-3 rounded-lg bg-slate-50 p-3" aria-live="polite" data-chart-exact-year={selected.period.periodNumber}>
      <h4 className="text-sm font-semibold">Год {selected.period.periodNumber}</h4>
      <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2 xl:grid-cols-4">
        {cashFlowChartSeries.map(({ field, label }) => <div key={field} className="min-w-0">
          <dt className="text-slate-600">{label}</dt>
          <dd className="break-words font-medium tabular-nums" data-chart-exact-value={field}>{formatCashFlowChartValue(field, selected.period[field])}</dd>
        </div>)}
      </dl>
    </div>
  </figure>;
}
