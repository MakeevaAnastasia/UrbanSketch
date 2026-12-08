import type { CashFlowPeriodResult } from '../api/cashFlows.ts';
import { cashFlowDisplayTotals } from '../financial/cashFlowAllocation.ts';
import { formatResultMoney } from '../financial/formatResult.ts';

const columns = [
  ['periodCosts', 'Затраты'], ['periodRevenue', 'Поступления'],
  ['netCashFlow', 'Чистый поток'], ['cumulativeCashFlow', 'Накопленный поток'],
] as const;

export function CashFlowResultsTable({ periods }: { periods: CashFlowPeriodResult[] }) {
  const totals = cashFlowDisplayTotals(periods);
  function cells(row: typeof totals) {
    return columns.map(([field]) => {
      const value = row[field];
      const signed = field === 'netCashFlow' || field === 'cumulativeCashFlow';
      const tone = signed && value !== '0.00' ? value.startsWith('-') ? 'text-rose-800' : 'text-emerald-800' : '';
      const prefix = tone === 'text-emerald-800' ? '+' : '';
      return <td key={field} data-cash-flow-value={field} className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${tone}`}>
        {prefix}{formatResultMoney(value)}
      </td>;
    });
  }
  return <div className="mt-7 min-w-0">
    <h3 className="mb-3 font-semibold" id="cash-flow-result-title">Годовые результаты</h3>
    <p className="mb-2 text-sm text-slate-600 sm:hidden">Прокрутите таблицу вправо, чтобы увидеть потоки.</p>
    <div role="region" aria-labelledby="cash-flow-result-title" tabIndex={0} className="max-w-full overflow-x-auto rounded-lg border border-slate-200 focus-visible:outline-sky-700">
      <table className="w-full text-sm" data-cash-flow-results>
        <thead className="bg-slate-100"><tr><th scope="col" className="sticky left-0 z-10 bg-slate-100 px-3 py-3 text-left">Год</th>
          {columns.map(([field, label]) => <th key={field} scope="col" className="px-3 py-3 text-right">{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-200">{periods.map(period => <tr key={period.periodNumber} data-cash-flow-year={period.periodNumber}>
          <th scope="row" className="sticky left-0 z-10 bg-white px-3 py-2 text-left font-medium">{period.periodNumber}</th>{cells(period)}</tr>)}</tbody>
        <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold"><tr><th scope="row" className="sticky left-0 z-10 bg-slate-50 px-3 py-3 text-left">Итого</th>{cells(totals)}</tr></tfoot>
      </table>
    </div>
  </div>;
}
