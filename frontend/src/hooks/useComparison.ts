import { useEffect, useRef, useState } from 'react';
import { compareFinancialModels } from '../api/comparison.ts';
import type { CompareRequest, CompareResponse } from '../api/comparison.ts';
import { ApiError } from '../api/http.ts';

export function useComparison() {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CompareResponse | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  const clear = () => {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setResult(null);
    setError('');
  };
  const run = async (request: CompareRequest, onMissing: () => void) => {
    clear();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const response = await compareFinancialModels(request, controller.signal);
      if (pending.current === controller) setResult(response);
    } catch (failure: unknown) {
      if (pending.current !== controller || controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 404) {
        setError('Проект или одна из выбранных моделей больше недоступны. Списки обновляются. Проверьте выбор.');
        onMissing();
      } else {
        setError(failure instanceof ApiError
          ? [failure.message, ...Object.values(failure.validationErrors).flat()].join(' ')
          : 'Не удалось выполнить сравнение. Повторите попытку.');
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  return { result, error, busy, clear, run };
}
