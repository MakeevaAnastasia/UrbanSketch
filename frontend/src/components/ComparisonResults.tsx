import { useState } from 'react';
import { comparisonCriteria, isPercentageCriterion } from '../api/comparison.ts';
import type { CalculationState, CompareResponse, ComparisonCriterion } from '../api/comparison.ts';
import { formatResultMoney, formatResultPercent } from '../financial/formatResult.ts';

const calculationLabels: Record<CalculationState, string> = {
  current: 'Актуальный расчёт',
  stale: 'Расчёт устарел',
  not_calculated: 'Расчёт отсутствует',
};
const sticky = 'sticky left-0 z-10 w-32 min-w-32 bg-slate-50 p-2 text-left text-xs sm:w-44 sm:min-w-44 sm:p-3 sm:text-sm';
const criteria = Object.keys(comparisonCriteria) as ComparisonCriterion[];

export function ComparisonResults({ result, modelLabels, onResults }: {
  result: CompareResponse;
  modelLabels: Map<string, string>;
  onResults: () => void;
}) {
  const [exactPercentages, setExactPercentages] = useState(false);
  const winners = new Set(result.winnerModelIds.map(id => id.toLowerCase()));
  const winningNames = result.items.filter(item => winners.has(item.modelId.toLowerCase())).map(item => item.conceptName);
  const needsCalculation = result.items.some(item => item.calculationState !== 'current');
  const criterionName = comparisonCriteria[result.criterion];
  const percentage = (value: string | null, exact = exactPercentages) => formatResultPercent(value, exact ? 4 : 2);

  return <section className="panel mt-6 min-w-0 !p-4 sm:!p-6" aria-labelledby="comparison-results-title">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h2 id="comparison-results-title" className="font-semibold">Результаты сравнения</h2>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={exactPercentages} onChange={event => setExactPercentages(event.target.checked)} />
        Проценты до 4 знаков
      </label>
    </div>
    <p className="mb-2 text-xs text-slate-600 sm:hidden">Прокрутите таблицу, чтобы увидеть все модели.</p>
    <div className="comparison-table overflow-x-auto rounded-lg border border-slate-200 focus-visible:outline-2 focus-visible:outline-sky-600"
      tabIndex={0} role="region" aria-label="Сравнительная таблица финансовых показателей">
      <table className="w-full border-separate border-spacing-0 text-left text-sm">
        <thead className="bg-slate-50 align-top">
          <tr>
            <th scope="col" className={sticky}>Показатель</th>
            {result.items.map(item => <th key={item.modelId} scope="col" className="min-w-40 border-l border-slate-200 p-3 sm:min-w-44">
              <span className="block wrap-anywhere">{item.conceptName}</span>
              <span className="mt-1 block font-normal text-xs text-slate-600">{modelLabels.get(item.modelId.toLowerCase()) ?? item.modelId}</span>
            </th>)}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className={sticky + ' border-t border-slate-200'}>Финансовый расчёт</th>
            {result.items.map(item => <td key={item.modelId} className="border-t border-l border-slate-200 p-3 align-top">
              <span className={item.calculationState === 'current' ? 'text-emerald-800' : 'font-medium text-amber-900'}>
                {calculationLabels[item.calculationState]}
              </span>
            </td>)}
          </tr>
          {criteria.map(criterion => <tr key={criterion} data-comparison-metric={criterion}>
            <th scope="row" className={sticky + ' border-t border-slate-200 wrap-anywhere'}>{comparisonCriteria[criterion]}</th>
            {result.items.map(item => {
              const best = criterion === result.criterion && winners.has(item.modelId.toLowerCase());
              const value = item.metrics?.[criterion] ?? null;
              return <td key={item.modelId} data-winner={best || undefined}
                className={'border-t border-l border-slate-200 p-3 align-top ' + (best ? 'bg-emerald-50 font-semibold text-emerald-950' : '')}>
                <span className="whitespace-nowrap tabular-nums">{item.metrics === null ? '—'
                  : isPercentageCriterion(criterion) ? percentage(value) : formatResultMoney(value)}</span>
                {best && <span className="mt-1 block text-xs text-emerald-800">Лучшее значение</span>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
    <div className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-800" role="status">
      <p className="font-semibold">{criterionName}{' · '}{result.direction === 'minimize' ? 'меньше — лучше' : 'больше — лучше'}</p>
      {result.state === 'insufficient_comparable_data'
        ? <p className="mt-1">Недостаточно сопоставимых данных. Нужно актуальное значение хотя бы у двух концепций.</p>
        : <p className="mt-1 wrap-anywhere">
          {winningNames.length === 1 ? 'Лучший вариант по этому критерию' : 'Равнозначные варианты по этому критерию'}
          {' — '}{winningNames.join(', ')}{' · '}
          {isPercentageCriterion(result.criterion) ? percentage(result.bestValue, true) : formatResultMoney(result.bestValue)}
        </p>}
      {result.comparableCount < result.items.length && <p className="mt-1">
        Доступны сопоставимые значения для {result.comparableCount} из {result.items.length} моделей. В сравнении учитываются только эти значения.
      </p>}
    </div>
    {needsCalculation && <div className="mt-4 text-sm text-slate-700">
      <p>Для отсутствующих и устаревших результатов выберите соответствующую концепцию и модель, затем выполните расчёт на экране результатов.</p>
      <button type="button" className="mt-2 font-semibold text-sky-800 underline" onClick={onResults}>Перейти к результатам расчёта</button>
    </div>}
  </section>;
}
