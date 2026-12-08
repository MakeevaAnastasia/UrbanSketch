import { useCallback, useEffect, useState } from 'react';
import { getProjectVariants } from '../api/client.ts';
import { comparisonCriteria, comparisonDirection, isComparisonCriterion, MAX_COMPARISON_MODELS } from '../api/comparison.ts';
import type { ComparisonCriterion } from '../api/comparison.ts';
import { getFinancialModels } from '../api/financial.ts';
import type { FinancialModelResponse } from '../api/financialTypes.ts';
import { ApiError } from '../api/http.ts';
import type { ConceptVariantSummaryResponse, ProjectResponse } from '../api/types.ts';
import type { Resource } from '../hooks/useConceptSelection.ts';
import { useComparison } from '../hooks/useComparison.ts';
import { ComparisonResults } from './ComparisonResults.tsx';

type Choice = { conceptId: string; modelId: string };
type Options<T> = { data: T | null; error: string };
type Draft = { choices: Choice[]; criterion: ComparisonCriterion };
const input = 'block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100';
const action = 'rounded-lg bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:bg-slate-200 disabled:text-slate-600';
const link = 'text-sm font-semibold text-sky-800 underline';
const failureMessage = (error: unknown) => error instanceof ApiError ? error.message : 'Не удалось загрузить данные.';
const modelLabel = (model: FinancialModelResponse, index: number) => `Модель ${index + 1} · ${model.id.slice(0, 8)}…${model.id.slice(-4)}`;

function ModelPicker({ conceptId, modelId, epoch, options, publish, onChoose, onParameters }: {
  conceptId: string;
  modelId: string;
  epoch: number;
  options: Options<FinancialModelResponse[]> | undefined;
  publish: (id: string, value: Options<FinancialModelResponse[]>) => void;
  onChoose: (id: string) => void;
  onParameters: () => void;
}) {
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    publish(conceptId, { data: null, error: '' });
    getFinancialModels(conceptId, controller.signal).then(data => {
      if (!controller.signal.aborted) publish(conceptId, { data, error: '' });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) publish(conceptId, { data: null, error: failureMessage(error) });
    });
    return () => controller.abort();
  }, [conceptId, epoch, attempt, publish]);

  if (options?.error) return <div className="text-sm">
    <p role="alert" className="text-rose-800">{options.error}</p>
    <button type="button" className={link} onClick={() => retry(n => n + 1)}>Повторить загрузку моделей</button>
  </div>;
  if (!options?.data) return <p role="status" className="text-sm text-slate-600">Загрузка финансовых моделей…</p>;
  const selected = options.data.some(model => model.id === modelId);
  return <div className="min-w-0">
    {modelId && !selected && <p className="mb-2 text-sm text-amber-900">Ранее выбранная модель больше недоступна.</p>}
    {options.data.length === 0 ? <div className="text-sm text-slate-700">
      <p>У концепции нет финансовых моделей. Создайте модель в финансовых параметрах.</p>
      <button type="button" className={link} onClick={onParameters}>Перейти к финансовым параметрам</button>
    </div> : <label className="block text-sm font-medium">
      Финансовая модель
      <select id={`comparison-model-${conceptId}`} className={input + ' mt-1'} value={selected ? modelId : ''}
        onChange={event => onChoose(event.target.value)}>
        <option value="">Выберите модель</option>
        {options.data.map((model, index) => <option key={model.id} value={model.id}>{modelLabel(model, index)}</option>)}
      </select>
    </label>}
  </div>;
}

interface ScreenProps {
  active: boolean;
  projectId: string | null;
  projects: Resource<ProjectResponse[]>;
  onProject: (id: string | null) => void;
  onRetryProjects: () => void;
  onParameters: (id: string) => void;
  onResults: () => void;
}

export function ConceptComparisonScreen({ active, projectId, projects, onProject, onRetryProjects, onParameters, onResults }: ScreenProps) {
  const [draft, setDraft] = useState<Draft>({ choices: [], criterion: 'profit' });
  if (!active) return null;
  return <>
    <section className="panel mt-6" aria-label="Проект для сравнения">
      {projects.status === 'loading' && <p role="status">Загрузка проектов…</p>}
      {projects.status === 'error' && <div>
        <p role="alert" className="text-rose-800">{projects.error}</p>
        <button type="button" className={link} onClick={onRetryProjects}>Повторить загрузку проектов</button>
      </div>}
      {projects.data?.length === 0 && <p>В базе пока нет проектов.</p>}
      {!!projects.data?.length && <label className="block max-w-md text-sm font-medium">
        Проект
        <select id="comparison-project" className={input + ' mt-1'} value={projectId ?? ''}
          onChange={event => onProject(event.target.value || null)}>
          <option value="">Выберите проект</option>
          {projects.data.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>}
    </section>
    {projectId && <ComparisonWorkspace projectId={projectId} draft={draft} setDraft={setDraft}
      onParameters={onParameters} onResults={onResults} />}
  </>;
}

function ComparisonWorkspace({ projectId, draft, setDraft, onParameters, onResults }: {
  projectId: string;
  draft: Draft;
  setDraft: (draft: Draft) => void;
  onParameters: (id: string) => void;
  onResults: () => void;
}) {
  const [concepts, setConcepts] = useState<Options<ConceptVariantSummaryResponse[]>>({ data: null, error: '' });
  const [modelOptions, setModelOptions] = useState<Record<string, Options<FinancialModelResponse[]>>>({});
  const [epoch, setEpoch] = useState(0);
  const [candidate, setCandidate] = useState('');
  const comparison = useComparison();
  const publish = useCallback((id: string, value: Options<FinancialModelResponse[]>) =>
    setModelOptions(previous => ({ ...previous, [id]: value })), []);

  useEffect(() => {
    const controller = new AbortController();
    getProjectVariants(projectId, controller.signal).then(data => {
      if (!controller.signal.aborted) setConcepts({ data, error: '' });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setConcepts({ data: null, error: failureMessage(error) });
    });
    return () => controller.abort();
  }, [projectId, epoch]);

  const refresh = () => {
    setConcepts({ data: null, error: '' });
    setModelOptions({});
    setCandidate('');
    setEpoch(n => n + 1);
  };
  const { choices, criterion } = draft;
  const update = (next: Draft) => {
    comparison.clear();
    setDraft(next);
  };
  const available = concepts.data?.filter(concept => !choices.some(choice => choice.conceptId === concept.id)) ?? [];
  const canAdd = choices.length < MAX_COMPARISON_MODELS && available.some(concept => concept.id === candidate);
  const canCompare = choices.length >= 2 && choices.every(({ conceptId, modelId }) =>
    concepts.data?.some(concept => concept.id === conceptId) && modelOptions[conceptId]?.data?.some(model => model.id === modelId));
  const modelLabels = new Map(choices.flatMap(({ conceptId }) => (modelOptions[conceptId]?.data ?? [])
    .map((model, index) => [model.id.toLowerCase(), modelLabel(model, index)] as const)));

  return <>
    <section className="panel mt-6 min-w-0 !p-4 sm:!p-6" aria-labelledby="comparison-choices-title">
      <h2 id="comparison-choices-title" className="font-semibold">Участники сравнения</h2>
      {concepts.error && <div className="mt-3">
        <p role="alert" className="text-sm text-rose-800">{concepts.error}</p>
        <button type="button" className={link} onClick={refresh}>Повторить загрузку концепций</button>
      </div>}
      {!concepts.data && !concepts.error && <p role="status" className="mt-3 text-sm text-slate-600">Загрузка концепций…</p>}
      {concepts.data && <>
        {concepts.data.length < 2 && <p className="mt-3 text-sm text-slate-700">В проекте меньше двух концепций. Для сравнения нужны минимум две.</p>}
        {(concepts.data.length >= 2 || choices.length > 0) && <>
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            {choices.map(({ conceptId, modelId }) => {
              const concept = concepts.data?.find(item => item.id === conceptId);
              return <li key={conceptId} className="min-w-0 rounded-lg border border-slate-200 p-3">
                <div className="mb-2 flex items-start justify-between gap-3">
                  <h3 className="min-w-0 font-semibold wrap-anywhere">{concept?.name ?? 'Концепция недоступна'}</h3>
                  <button type="button" className={link} aria-label={`Удалить из сравнения: ${concept?.name ?? 'недоступная концепция'}`}
                    onClick={() => {
                      publish(conceptId, { data: null, error: '' });
                      update({ ...draft, choices: choices.filter(choice => choice.conceptId !== conceptId) });
                    }}>Удалить</button>
                </div>
                {concept && <ModelPicker conceptId={conceptId} modelId={modelId} epoch={epoch} options={modelOptions[conceptId]}
                  publish={publish} onParameters={() => onParameters(conceptId)}
                  onChoose={id => update({ ...draft, choices: choices.map(choice => choice.conceptId === conceptId ? { ...choice, modelId: id } : choice) })} />}
              </li>;
            })}
          </ul>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="block w-full max-w-sm text-sm font-medium">
              Концепция
              <select id="comparison-candidate" className={input + ' mt-1'} value={candidate}
                disabled={!available.length || choices.length === MAX_COMPARISON_MODELS} onChange={event => setCandidate(event.target.value)}>
                <option value="">Выберите концепцию</option>
                {available.map(concept => <option key={concept.id} value={concept.id}>{concept.name}</option>)}
              </select>
            </label>
            <button type="button" className={action} disabled={!canAdd} onClick={() => {
              if (!canAdd) return;
              update({ ...draft, choices: [...choices, { conceptId: candidate, modelId: '' }] });
              setCandidate('');
            }}>Добавить концепцию</button>
          </div>
          <p className="mt-2 text-sm text-slate-600">{choices.length} из {MAX_COMPARISON_MODELS} участников. Выберите модель для каждой из минимум двух концепций.</p>
          <div className="mt-5 flex flex-wrap items-center gap-4 border-t border-slate-200 pt-4">
            <label className="block w-full max-w-sm text-sm font-medium">
              Критерий сравнения
              <select id="comparison-criterion" className={input + ' mt-1'} value={criterion} onChange={event => {
                const next = event.target.value;
                if (isComparisonCriterion(next)) update({ ...draft, criterion: next });
              }}>
                {Object.entries(comparisonCriteria).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
              </select>
            </label>
            <span className="text-sm text-slate-600">{comparisonDirection(criterion) === 'minimize' ? 'Меньше — лучше' : 'Больше — лучше'}</span>
          </div>
          <button id="comparison-submit" type="button" className={action + ' mt-4'} disabled={!canCompare || comparison.busy}
            onClick={() => void comparison.run({ projectId, criterion, modelIds: choices.map(choice => choice.modelId) }, refresh)}>
            {comparison.result ? 'Обновить сравнение' : 'Сравнить'}
          </button>
        </>}
      </>}
      {comparison.busy && <p role="status" className="mt-3 text-sm text-slate-600">Выполняется сравнение…</p>}
      {comparison.error && <p role="alert" className="mt-3 text-sm text-rose-800">{comparison.error}</p>}
    </section>
    {comparison.result && <ComparisonResults result={comparison.result} modelLabels={modelLabels} onResults={onResults} />}
  </>;
}
