import { useId, useState } from 'react';
import type { CashFlowAllocationPeriod } from '../api/cashFlows.ts';
import { canEditAllocation, cashFlowShareFields, formatShareUnits, validateCashFlowDraft } from '../financial/cashFlowAllocation.ts';
import type { CashFlowShareField } from '../financial/cashFlowAllocation.ts';
import type { CashFlowEditor } from '../hooks/useCashFlows.ts';
import { CashFlowResultsTable } from './CashFlowResultsTable.tsx';
import { CashFlowChart } from './CashFlowChart.tsx';
import { currentCashFlowPeriods } from '../financial/cashFlowChart.ts';

const primaryButton = 'rounded-lg bg-sky-700 px-4 py-2 text-sm text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50';
const secondaryButton = 'rounded-lg border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50 disabled:opacity-50';
const shareNames = { costShare: 'Доля затрат', revenueShare: 'Доля поступлений' };
const allocationTitles = { not_configured: 'Годовые доли ещё не сохранены.', configured: 'Распределение сохранено.',
  reconfiguration_required: 'Распределение требует повторного подтверждения.', unsupported_duration: 'Срок вне диапазона годовых потоков.' };
const resultTitles = { not_calculated: 'Потоки ещё не рассчитаны.', current: 'Результат потоков актуален.',
  stale: 'Результат потоков устарел. Требуется пересчёт.' };
const missingLabels: Record<string, string> = { constructionResidentialArea: 'строительная жилая площадь',
  constructionCommercialArea: 'строительная коммерческая площадь' };
const yearForms = new Intl.PluralRules('ru');
function durationLabel(years: number) {
  const form = yearForms.select(years);
  return `${years} ${form === 'one' ? 'год' : form === 'few' ? 'года' : 'лет'}`;
}

function SharePreview({ title, rows, saved = false }: { title: string; rows: CashFlowAllocationPeriod[]; saved?: boolean }) {
  return <div className="min-w-0">
    <h4 className="mb-2 text-sm font-medium">{title}</h4>
    {!rows.length ? <p className="text-sm text-slate-500">Данных о долях нет.</p> :
      <div className="max-h-64 max-w-full overflow-auto rounded-lg border border-slate-200" tabIndex={0} role="region" aria-label={title}>
        <table className="w-full text-left text-sm" data-cash-flow-preview={saved ? 'saved' : 'draft'}>
          <thead className="bg-slate-100"><tr><th scope="col" className="px-3 py-2">Год</th>
            {cashFlowShareFields.map(field => <th scope="col" key={field} className="px-3 py-2">{shareNames[field]}, %</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-200">{rows.map(row => <tr key={row.periodNumber}>
            <th scope="row" className="px-3 py-2 font-medium">{row.periodNumber}</th>
            {cashFlowShareFields.map(field => <td key={field} className="px-3 py-2 break-all">{saved ? formatShareUnits(BigInt(row[field].replace('.', ''))) : row[field] || '—'}</td>)}</tr>)}</tbody>
        </table>
      </div>}
  </div>;
}

function AllocationEditor({ editor, validation, disabled }: { editor: CashFlowEditor;
  validation: ReturnType<typeof validateCashFlowDraft>; disabled: boolean }) {
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const inputPrefix = useId();
  const fieldKey = (index: number, field: CashFlowShareField) => `periods[${index}].${field}`;
  return <div className="mt-5 min-w-0">
    <h3 className="mb-2 font-semibold" id="cash-flow-edit-title">Годовые доли</h3>
    <p className="mb-3 text-sm text-slate-600">Заполните обе колонки, включая нулевые доли. Сумма каждой колонки должна равняться 100%.</p>
    <div className="max-w-full overflow-x-auto rounded-lg border border-slate-200 focus-visible:outline-sky-700" tabIndex={0} role="region" aria-labelledby="cash-flow-edit-title">
      <table className="w-full text-left text-sm" data-cash-flow-draft>
        <thead className="bg-slate-100"><tr><th scope="col" className="px-3 py-2">Год</th>
          {cashFlowShareFields.map(field => <th scope="col" key={field} className="px-3 py-2">{shareNames[field]}, %</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-200">{editor.draft.map((row, index) => <tr key={row.periodNumber}>
          <th scope="row" className="px-3 py-2 align-top font-medium">{row.periodNumber}</th>
          {cashFlowShareFields.map(field => {
            const key = fieldKey(index, field);
            const error = editor.fieldErrors[key]?.join(' ') || ((row[field] || touched.has(key)) ? validation.fields[key] : '');
            return <td key={field} className="min-w-24 px-3 py-2 align-top">
              <input type="text" inputMode="decimal" maxLength={24} className="w-full rounded-lg border border-slate-300 px-2 py-2 text-base tabular-nums aria-invalid:border-rose-600 disabled:bg-slate-50"
                aria-label={`${shareNames[field]}, год ${row.periodNumber}`} aria-invalid={Boolean(error)}
                aria-describedby={error ? `${inputPrefix}-${index}-${field}` : undefined}
                data-cash-flow-share={field} data-period={row.periodNumber} value={row[field]} disabled={disabled}
                onBlur={() => setTouched(previous => new Set(previous).add(key))}
                onChange={event => editor.changeShare(row.periodNumber, field, event.currentTarget.value)} />
              {error && <p id={`${inputPrefix}-${index}-${field}`} className="mt-1 break-words text-xs text-rose-800">{error}</p>}
            </td>;
          })}</tr>)}</tbody>
        <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold"><tr><th scope="row" className="px-3 py-2">Сумма</th>
          {cashFlowShareFields.map(field => <td key={field} data-cash-flow-share-total={field} className="px-3 py-2 tabular-nums whitespace-nowrap">
            {formatShareUnits(validation.totals[field])}%{!validation.complete[field] && <span className="sr-only"> (заполненные корректные доли)</span>}
          </td>)}</tr></tfoot>
      </table>
    </div>
    {validation.columnErrors.length > 0 && <ul className="mt-2 text-sm text-rose-800" aria-live="polite">
      {validation.columnErrors.map(issue => <li key={issue}>{issue}</li>)}</ul>}
  </div>;
}

export function CashFlowSection({ editor, primaryBusy }: { editor: CashFlowEditor; primaryBusy: boolean }) {
  const { data, draft, operation, dirty, modelId, needsReview, needsRefresh, confirmReconfiguration } = editor;
  const busy = Boolean(operation) || primaryBusy;
  const currentPeriods = currentCashFlowPeriods(data, busy || needsReview || needsRefresh || dirty);
  const editable = data !== null && canEditAllocation(data);
  const reconfiguration = data?.allocationState === 'reconfiguration_required' && editable;
  const validation = validateCashFlowDraft(draft);
  const canSave = editable && validation.periods !== null && !busy && !needsReview && !needsRefresh
    && (!reconfiguration || confirmReconfiguration);
  const canCalculate = !busy && !dirty && !needsReview && !needsRefresh && data?.allocationState === 'configured'
    && data.financialCalculationState === 'current' && Boolean(data.allocationRevision) && !data.restrictionCode;
  const deletedYears = reconfiguration ? data.periods.filter(row => row.periodNumber > data.projectDuration).map(row => row.periodNumber) : [];
  const generalValidation = Object.entries(editor.fieldErrors).filter(([field]) => !/^periods\[\d+\]\.(costShare|revenueShare)$/.test(field))
    .flatMap(([, errors]) => errors);
  return <section className="panel mt-6 min-w-0" aria-labelledby="cash-flow-title" aria-busy={Boolean(operation)}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 id="cash-flow-title" className="text-lg font-semibold">Денежные потоки</h2>
        {data && <p className="mt-1 text-sm text-slate-600">Срок проекта · {durationLabel(data.projectDuration)}</p>}</div>
      {modelId && <button className={secondaryButton} type="button" disabled={busy} onClick={() => void editor.refresh()}>Обновить потоки</button>}
    </div>
    {!modelId && <p className="mt-4 text-sm text-slate-600">Выберите сохранённую финансовую модель, чтобы настроить потоки.</p>}
    {operation && <p className="mt-4 text-sm" role="status">{{ load: 'Загрузка денежных потоков…', save: 'Сохранение распределения…',
      calculate: 'Расчёт денежных потоков…' }[operation]}</p>}
    {editor.error && <div role="alert" className="mt-4 break-words rounded-lg bg-rose-50 p-3 text-sm text-rose-900">
      <p>{editor.error}</p>{generalValidation.length > 0 && <ul className="mt-1 list-disc pl-5">{generalValidation.map((text, index) => <li key={index}>{text}</li>)}</ul>}
    </div>}
    {editor.notice && <p className="mt-4 text-sm text-emerald-800" role="status">{editor.notice}</p>}
    {data && <>
      <div className="mt-4 grid gap-2 text-sm sm:grid-cols-2" aria-live="polite">
        <p data-cash-flow-allocation={data.allocationState}>{allocationTitles[data.allocationState]}</p>
        <p data-cash-flow-result-state={data.resultState}>{needsRefresh ? 'Обновите данные для проверки актуальности.'
          : data.resultState === 'current' && (dirty || needsReview) ? 'Сохранённые результаты относятся к прежнему набору долей.' : resultTitles[data.resultState]}</p>
      </div>
      {(data.restrictionCode === 'unsupported_duration' || data.allocationState === 'unsupported_duration') &&
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Годовые денежные потоки поддерживаются для проектов продолжительностью от 1 до {data.maxPeriods} лет.</p>}
      {data.restrictionCode === 'legacy_allocation_too_large' && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Сохранённый набор содержит слишком много периодов. Редактирование распределения недоступно.</p>}
      {!editable && !needsReview && data.periods.length > 0 && <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">Сохранённые доли</summary>
        <div className="mt-2"><SharePreview title="Сохранённое распределение" rows={data.periods} saved /></div>
      </details>}
      {data.financialCalculationState !== 'current' && editable && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        {data.financialCalculationState === 'stale' ? 'Основной финансовый расчёт устарел.' : 'Основной финансовый расчёт ещё не выполнен.'}{' '}
        {data.missingInputs.length > 0 && <>Заполните данные: {data.missingInputs.map(field => missingLabels[field] ?? field).join(', ')}. </>}
        Воспользуйтесь кнопкой основного расчёта выше.
      </p>}
      {needsReview && <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm" data-cash-flow-review>
        <p className="mb-3 font-medium">Сверьте черновик с сохранённым распределением перед следующей попыткой.</p>
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          <SharePreview title="Ваш черновик" rows={draft} />
          <SharePreview title="Сохранённые доли" rows={data.periods} saved />
        </div>
        <p className="mt-3">Текущий срок: {durationLabel(data.projectDuration)}. В новый черновик попадут только годы в пределах этого срока.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {editable && <button className={secondaryButton} type="button" disabled={busy || needsRefresh} onClick={() => editor.review(true)}>Продолжить с моим черновиком</button>}
          <button className={secondaryButton} type="button" disabled={busy || needsRefresh} onClick={() => editor.review(false)}>Загрузить сохранённые доли</button>
        </div>
      </div>}
      {reconfiguration && !needsReview && <div className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        <p>Проверьте доли для текущего срока. При сохранении будет заменено прежнее распределение.</p>
        {deletedYears.length > 0 && <p className="mt-1 break-words">Годы, которые будут удалены при сохранении: {deletedYears.join(', ')}.</p>}
        <details className="mt-2"><summary className="cursor-pointer font-medium">Прежние доли{data.configuredDuration !== null ? ` · ${durationLabel(data.configuredDuration)}` : ''}</summary>
          <div className="mt-2"><SharePreview title="Прежнее распределение" rows={data.periods} saved /></div>
        </details>
      </div>}
      {editable && !needsReview && <>
        <AllocationEditor key={`${data.modelId}:${data.allocationRevision ?? ''}:${data.projectDuration}`} editor={editor} validation={validation} disabled={busy || needsRefresh} />
        {reconfiguration && <label className="mt-4 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-sky-700" checked={confirmReconfiguration} disabled={busy || needsRefresh}
            onChange={event => editor.confirm(event.currentTarget.checked)} /> Подтверждаю замену распределения для текущего срока
        </label>}
        {dirty && <p className="mt-3 text-sm text-amber-900">Доли изменены. Сначала сохраните распределение.</p>}
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="button" className={primaryButton} disabled={!canSave} onClick={editor.save}>Сохранить распределение</button>
          <button type="button" className={secondaryButton} disabled={!canCalculate} onClick={editor.calculate}>
            {data.resultState === 'not_calculated' ? 'Рассчитать денежные потоки' : 'Пересчитать денежные потоки'}
          </button>
        </div>
      </>}
      {currentPeriods && <><CashFlowResultsTable periods={currentPeriods} /><CashFlowChart periods={currentPeriods} /></>}
    </>}
  </section>;
}
