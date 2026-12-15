import { useLayoutEffect, useRef, useState } from 'react';
import { getFinancialCsv, startCsvDownload } from '../api/financialExport.ts';
import { ApiError, isAbortError } from '../api/http.ts';

type Recovery = 'missing-model' | 'refresh-calculation';

export function useFinancialExport(modelId: string | null, blocked: boolean, recover: (action: Recovery) => Promise<void>) {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    setError('');
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [modelId]);

  useLayoutEffect(() => {
    if (blocked || !modelId) {
      pending.current?.abort();
      pending.current = null;
    }
    setBusy(pending.current !== null);
  }, [blocked, modelId]);

  async function download() {
    if (!modelId || blocked || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    const ownsRequest = () => pending.current === controller && !controller.signal.aborted;
    try {
      const file = await getFinancialCsv(modelId, controller.signal);
      if (!ownsRequest()) return;
      startCsvDownload(file);
    } catch (failure: unknown) {
      if (!ownsRequest() || isAbortError(failure)) return;
      if (failure instanceof ApiError && failure.status === 404) {
        setError('Финансовая модель больше недоступна. Список моделей обновляется.');
        await recover('missing-model');
      } else if (failure instanceof ApiError && failure.status === 409
        && (failure.code === 'calculation_stale' || failure.code === 'calculation_not_calculated')) {
        setError(failure.code === 'calculation_stale'
          ? 'Сохранённый результат устарел. Выполните основной расчёт повторно.'
          : 'Сохранённого результата нет. Сначала выполните основной расчёт.');
        await recover('refresh-calculation');
      } else {
        setError(failure instanceof ApiError ? failure.message : 'Не удалось передать CSV браузеру. Повторите попытку.');
      }
    } finally {
      if (ownsRequest()) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return { busy, error, download, clearError: () => setError('') };
}
