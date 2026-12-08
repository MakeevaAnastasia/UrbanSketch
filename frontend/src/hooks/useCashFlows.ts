import { useCallback, useEffect, useRef, useState } from 'react';
import { calculateCashFlows, getCashFlows, saveCashFlowAllocation } from '../api/cashFlows.ts';
import type { CashFlowAllocationPeriod, CashFlowResponse, SaveCashFlowAllocationRequest } from '../api/cashFlows.ts';
import { ApiError, isAbortError } from '../api/http.ts';
import { allocationDraft, canEditAllocation, fitAllocationDraft, sameAllocationDraft, validateCashFlowDraft } from '../financial/cashFlowAllocation.ts';
import type { CashFlowShareField } from '../financial/cashFlowAllocation.ts';

type Operation = { kind: 'load' } | { kind: 'save'; input: SaveCashFlowAllocationRequest } | { kind: 'calculate'; revision: string };
interface State {
  modelId: string | null;
  data: CashFlowResponse | null;
  draft: CashFlowAllocationPeriod[];
  baseline: CashFlowAllocationPeriod[];
  operation: Operation['kind'] | null;
  error: string;
  fieldErrors: Record<string, string[]>;
  needsReview: boolean;
  needsRefresh: boolean;
  confirmReconfiguration: boolean;
  notice: string;
}
const empty = (modelId: string | null): State => ({ modelId, data: null, draft: [], baseline: [],
  operation: modelId ? 'load' : null, error: '', fieldErrors: {}, needsReview: false, needsRefresh: false,
  confirmReconfiguration: false, notice: '' });
const isDirty = (state: State) => !sameAllocationDraft(state.draft, state.baseline);

function fromServer(state: State, data: CashFlowResponse, requireReview = false): State {
  const changed = state.data !== null && (state.data.allocationRevision !== data.allocationRevision
    || state.data.projectDuration !== data.projectDuration || state.data.allocationState !== data.allocationState);
  const needsReview = requireReview || state.needsReview || (changed && isDirty(state));
  const baseline = needsReview ? state.baseline : allocationDraft(data);
  const draft = needsReview || isDirty(state) ? state.draft : baseline;
  return { ...state, data, draft, baseline, needsReview, needsRefresh: false,
    confirmReconfiguration: !needsReview && !changed && state.confirmReconfiguration };
}

const problemMessages: Record<string, string> = {
  duration_conflict: 'Срок проекта изменился на сервере.',
  allocation_revision_conflict: 'На сервере уже сохранена другая ревизия распределения.',
  concurrency_conflict: 'Другой запрос изменяет данные этой модели.',
  reconfiguration_required: 'Распределение необходимо повторно подтвердить.',
  allocation_not_configured: 'Сначала сохраните распределение.',
  financial_calculation_required: 'Сначала выполните основной финансовый расчёт.',
  financial_calculation_stale: 'Обновите основной финансовый расчёт.',
  financial_inputs_incomplete: 'Для основного расчёта не хватает строительных площадей.',
  unsupported_duration: 'Годовые потоки поддерживаются для проектов сроком от 1 до 100 лет.',
  legacy_allocation_too_large: 'Сохранённое распределение превышает допустимое число лет.',
  cash_flow_calculation_failed: 'Не удалось рассчитать денежные потоки из сохранённых итогов.',
  body_too_large: 'Размер распределения превышает допустимый предел запроса.',
};

export function useCashFlows(modelId: string | null) {
  const [state, setState] = useState<State>(() => empty(modelId));
  const visible = state.modelId === modelId ? state : empty(modelId);
  const current = useRef(visible);
  current.current = visible;
  const owner = useRef(modelId);
  owner.current = modelId;
  const pending = useRef<{ id: string; kind: Operation['kind']; controller: AbortController } | null>(null);

  const run = useCallback(async (id: string, operation: Operation) => {
    if (owner.current !== id || (pending.current?.id === id && pending.current.kind !== 'load')) return;
    pending.current?.controller.abort();
    const request = { id, kind: operation.kind, controller: new AbortController() };
    pending.current = request;
    const signal = request.controller.signal;
    const applies = () => owner.current === id && pending.current === request && !signal.aborted;
    const update = (transform: (previous: State) => State) => {
      if (applies()) setState(previous => transform(previous.modelId === id ? previous : empty(id)));
    };
    update(previous => ({ ...previous, operation: operation.kind, notice: '', error: '', fieldErrors: {} }));
    try {
      const data = await (operation.kind === 'load' ? getCashFlows(id, signal)
        : operation.kind === 'save' ? saveCashFlowAllocation(id, operation.input, signal)
        : calculateCashFlows(id, { expectedAllocationRevision: operation.revision }, signal));
      update(previous => {
        if (operation.kind === 'load') return { ...fromServer(previous, data), operation: null };
        const draft = allocationDraft(data);
        return { ...empty(id), data, draft, baseline: draft, operation: null,
          notice: operation.kind === 'save' && previous.data?.allocationRevision === data.allocationRevision
            ? 'Доли уже соответствуют сохранённому распределению.' : '' };
      });
    } catch (error) {
      if (!applies() || isAbortError(error)) return;
      const apiError = error instanceof ApiError ? error : null;
      const message = (apiError?.code && Object.hasOwn(problemMessages, apiError.code) ? problemMessages[apiError.code] : '')
        || apiError?.message || 'Не удалось получить данные денежных потоков.';
      const conflict = apiError?.status === 409;
      const uncertain = operation.kind !== 'load' && (apiError?.kind === 'network' || apiError?.kind === 'invalid-response');
      const shouldReview = operation.kind === 'save' && (conflict || uncertain);
      const restrictionChanged = operation.kind !== 'load' && (apiError?.status === 404
        || apiError?.code === 'unsupported_duration' || apiError?.code === 'legacy_allocation_too_large');
      if (conflict || uncertain || restrictionChanged) {
        const explanation = uncertain ? `${message} Исход запроса не подтверждён.` : message;
        try {
          const data = await getCashFlows(id, signal);
          update(previous => ({ ...fromServer(previous, data, shouldReview), operation: null, error: explanation }));
        } catch (refreshError) {
          if (!isAbortError(refreshError)) update(previous => ({ ...previous, operation: null, needsRefresh: true,
            needsReview: previous.needsReview || shouldReview, error: `${explanation} Не удалось обновить состояние с сервера.` }));
        }
      } else {
        update(previous => ({ ...previous, operation: null, error: message,
          needsRefresh: operation.kind === 'load' || previous.needsRefresh, fieldErrors: apiError?.validationErrors ?? {} }));
      }
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, []);

  useEffect(() => {
    if (modelId) void run(modelId, { kind: 'load' });
    else setState(empty(null));
    return () => {
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [modelId, run]);

  const dirty = isDirty(visible);
  const writing = visible.operation === 'save' || visible.operation === 'calculate';
  useEffect(() => {
    if (!dirty && !writing) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, writing]);

  const review = (keepDraft: boolean) => {
    if (!modelId || !current.current.data || current.current.needsRefresh || pending.current) return;
    if (!keepDraft && isDirty(current.current) && !window.confirm('Заменить несохранённый черновик сохранёнными долями?')) return;
    setState(previous => {
      if (previous.modelId !== modelId || !previous.data) return previous;
      const baseline = allocationDraft(previous.data);
      return { ...previous, baseline, draft: keepDraft ? fitAllocationDraft(previous.data, previous.draft) : baseline,
        needsReview: false, error: '', fieldErrors: {}, confirmReconfiguration: false };
    });
  };
  return { ...visible, dirty, writing, review,
    canLeave: () => !modelId || (!(pending.current?.id === modelId && pending.current.kind !== 'load')
      && (!isDirty(current.current) || window.confirm('Доли денежных потоков не сохранены. Выйти без сохранения?'))),
    refresh: () => modelId ? run(modelId, { kind: 'load' }) : Promise.resolve(),
    changeShare: (periodNumber: number, field: CashFlowShareField, value: string) => {
      if (pending.current) return;
      setState(previous => previous.modelId !== modelId || previous.needsReview ? previous : { ...previous, notice: '',
        draft: previous.draft.map(row => row.periodNumber === periodNumber ? { ...row, [field]: value } : row),
        fieldErrors: {}, error: '' });
    },
    confirm: (value: boolean) => setState(previous => previous.modelId === modelId
      ? { ...previous, confirmReconfiguration: value } : previous),
    save: () => {
      const { data, draft, needsReview, needsRefresh, confirmReconfiguration } = current.current;
      if (!modelId || pending.current || !data || !canEditAllocation(data) || needsReview || needsRefresh
        || (data.allocationState === 'reconfiguration_required' && !confirmReconfiguration)) return;
      const { periods } = validateCashFlowDraft(draft);
      if (periods) void run(modelId, { kind: 'save', input: { periods, confirmReconfiguration,
        expectedAllocationRevision: data.allocationRevision, expectedDurationYears: data.projectDuration } });
    },
    calculate: () => {
      const value = current.current;
      const data = value.data;
      if (!modelId || pending.current || !data?.allocationRevision || data.allocationState !== 'configured'
        || data.financialCalculationState !== 'current' || data.restrictionCode || isDirty(value)
        || value.needsReview || value.needsRefresh) return;
      void run(modelId, { kind: 'calculate', revision: data.allocationRevision });
    },
  };
}

export type CashFlowEditor = ReturnType<typeof useCashFlows>;
