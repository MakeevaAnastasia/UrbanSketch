import { exactDecimal, JsonNumber, parseExactJson } from '../financial/exactJson.ts';
import { ApiError, invalidResponse, isGuid, requestJson } from './http.ts';

export const MAX_COMPARISON_MODELS = 20;
export const comparisonCriteria = {
  totalCosts: 'Общие затраты',
  totalRevenue: 'Потенциальная выручка',
  profit: 'Прибыль',
  roi: 'ROI',
  salesProfitability: 'Рентабельность продаж',
} as const;

export type ComparisonCriterion = keyof typeof comparisonCriteria;
export type ComparisonDirection = 'minimize' | 'maximize';
export type ComparisonMetrics = Record<ComparisonCriterion, string | null>;
export type CalculationState = 'current' | 'stale' | 'not_calculated';

export interface CompareRequest {
  projectId: string;
  modelIds: string[];
  criterion: ComparisonCriterion;
}

export interface ComparisonItem {
  conceptId: string;
  conceptName: string;
  modelId: string;
  calculationState: CalculationState;
  metrics: ComparisonMetrics | null;
}

export interface CompareResponse {
  projectId: string;
  criterion: ComparisonCriterion;
  direction: ComparisonDirection;
  state: 'ready' | 'insufficient_comparable_data';
  comparableCount: number;
  bestValue: string | null;
  winnerModelIds: string[];
  items: ComparisonItem[];
}

export const isComparisonCriterion = (value: string): value is ComparisonCriterion => Object.hasOwn(comparisonCriteria, value);
export const comparisonDirection = (criterion: ComparisonCriterion): ComparisonDirection => criterion === 'totalCosts' ? 'minimize' : 'maximize';
export const isPercentageCriterion = (criterion: ComparisonCriterion) => criterion === 'roi' || criterion === 'salesProfitability';

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidResponse();
  return value as Record<string, unknown>;
}

function decimal(value: unknown, criterion: ComparisonCriterion): string | null {
  if (value === null) return null;
  if (!(value instanceof JsonNumber)) throw invalidResponse();
  return isPercentageCriterion(criterion) ? exactDecimal(value.raw, 12, 4, false)
    : exactDecimal(value.raw, 20, 2, criterion !== 'profit');
}

function decodeItem(value: unknown): ComparisonItem {
  const { conceptId, conceptName, modelId, calculationState, metrics } = record(value);
  if (!isGuid(conceptId) || typeof conceptName !== 'string' || !isGuid(modelId)
    || (calculationState !== 'current' && calculationState !== 'stale' && calculationState !== 'not_calculated')
    || (calculationState !== 'current' && metrics !== null)) throw invalidResponse();
  if (calculationState !== 'current') return { conceptId, conceptName, modelId, calculationState, metrics: null };
  const m = record(metrics);
  return { conceptId, conceptName, modelId, calculationState, metrics: {
    totalCosts: decimal(m.totalCosts, 'totalCosts'),
    totalRevenue: decimal(m.totalRevenue, 'totalRevenue'),
    profit: decimal(m.profit, 'profit'),
    roi: decimal(m.roi, 'roi'),
    salesProfitability: decimal(m.salesProfitability, 'salesProfitability'),
  } };
}

function decodeResponse(raw: string, request: CompareRequest): CompareResponse {
  const value = record(parseExactJson(raw));
  const { criterion } = request;
  const direction = comparisonDirection(criterion);
  const { state, items, winnerModelIds } = value;
  if (!isGuid(value.projectId) || value.projectId.toLowerCase() !== request.projectId
    || value.criterion !== criterion || value.direction !== direction
    || (state !== 'ready' && state !== 'insufficient_comparable_data')
    || !Array.isArray(items) || items.length !== request.modelIds.length
    || !Array.isArray(winnerModelIds) || !winnerModelIds.every(isGuid)
    || !(value.comparableCount instanceof JsonNumber) || !/^\d{1,2}$/.test(value.comparableCount.raw)) throw invalidResponse();
  const decodedItems = items.map(decodeItem);
  const comparableCount = Number(value.comparableCount.raw);
  const bestValue = decimal(value.bestValue, criterion);
  const winners = new Set(winnerModelIds.map(id => id.toLowerCase()));
  if (decodedItems.some((item, index) => item.modelId.toLowerCase() !== request.modelIds[index])
    || new Set(decodedItems.map(item => item.conceptId.toLowerCase())).size !== decodedItems.length
    || comparableCount !== decodedItems.filter(item => item.metrics?.[criterion] != null).length
    || winners.size !== winnerModelIds.length
    || [...winners].some(id => !decodedItems.some(item => item.modelId.toLowerCase() === id && item.metrics?.[criterion] != null))
    || (state === 'ready'
      ? comparableCount < 2 || bestValue === null || winners.size === 0
      : comparableCount >= 2 || bestValue !== null || winners.size !== 0)) throw invalidResponse();
  return { projectId: value.projectId, criterion, direction, state, comparableCount, bestValue, winnerModelIds, items: decodedItems };
}

const isNonemptyId = (id: string) => isGuid(id) && id !== '00000000-0000-0000-0000-000000000000';
export async function compareFinancialModels(data: CompareRequest, signal?: AbortSignal): Promise<CompareResponse> {
  const modelIds = data.modelIds.map(id => id.toLowerCase());
  if (!isNonemptyId(data.projectId) || modelIds.length < 2 || modelIds.length > MAX_COMPARISON_MODELS
    || !modelIds.every(isNonemptyId) || new Set(modelIds).size !== modelIds.length || !isComparisonCriterion(data.criterion))
    throw new ApiError('invalid-request', 'Выберите от 2 до 20 разных моделей и критерий сравнения.');
  const request = { projectId: data.projectId.toLowerCase(), modelIds, criterion: data.criterion };
  const decoded = (value: unknown): value is CompareResponse => typeof value === 'object' && value !== null && 'items' in value;
  return requestJson('/financial-models/compare', decoded, signal,
    { method: 'POST', body: JSON.stringify(request), decode: raw => decodeResponse(raw, request) });
}
