import { ApiError, invalidResponse, isGuid, requestJson } from './http.ts';
import { exactDecimal, JsonNumber, parseExactJson } from '../financial/exactJson.ts';

const allocationStates = ['not_configured', 'configured', 'reconfiguration_required', 'unsupported_duration'] as const;
const calculationStates = ['not_calculated', 'stale', 'current'] as const;
const restrictions = ['unsupported_duration', 'legacy_allocation_too_large'] as const;
export const cashFlowMaxPeriods = 100;

export interface CashFlowAllocationPeriod { periodNumber: number; costShare: string; revenueShare: string }
export interface CashFlowPeriodResult {
  periodNumber: number;
  periodCosts: string;
  periodRevenue: string;
  netCashFlow: string;
  cumulativeCashFlow: string;
}
export interface CashFlowResponse {
  modelId: string;
  projectDuration: number;
  maxPeriods: number;
  allocationState: typeof allocationStates[number];
  allocationRevision: string | null;
  configuredDuration: number | null;
  periods: CashFlowAllocationPeriod[];
  financialCalculationState: typeof calculationStates[number];
  missingInputs: string[];
  resultState: typeof calculationStates[number];
  result: { periods: CashFlowPeriodResult[] } | null;
  restrictionCode: typeof restrictions[number] | null;
}
export interface SaveCashFlowAllocationRequest {
  expectedAllocationRevision: string | null;
  expectedDurationYears: number;
  confirmReconfiguration: boolean;
  periods: CashFlowAllocationPeriod[];
}
export interface CalculateCashFlowsRequest { expectedAllocationRevision: string }

function member<T extends string>(value: unknown, values: readonly T[]): T {
  const found = values.find(item => item === value);
  if (!found) throw invalidResponse();
  return found;
}
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || value instanceof JsonNumber) throw invalidResponse();
  return value as Record<string, unknown>;
}
function integer(value: unknown): number {
  if (!(value instanceof JsonNumber) || !/^-?\d+$/.test(value.raw)) throw invalidResponse();
  const parsed = Number(value.raw);
  if (!Number.isInteger(parsed) || parsed < -2147483648 || parsed > 2147483647) throw invalidResponse();
  return parsed;
}
function decimal(value: unknown, precision: number, scale: number, nonnegative = true): string {
  if (!(value instanceof JsonNumber)) throw invalidResponse();
  return exactDecimal(value.raw, precision, scale, nonnegative);
}
function share(value: string) {
  const normalized = exactDecimal(value, 7, 4);
  if (BigInt(normalized.replace('.', '')) > 1_000_000n) throw new RangeError('Share exceeds 100');
  return normalized;
}
function rows<T extends { periodNumber: number }>(value: unknown, limit: number, decode: (row: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value) || value.length > limit) throw invalidResponse();
  const decoded = value.map(item => decode(record(item)));
  if (decoded.some((item, index) => item.periodNumber <= (decoded[index - 1]?.periodNumber ?? 0))) throw invalidResponse();
  return decoded;
}
function decodeCashFlow(raw: string, expectedId: string): CashFlowResponse {
  const data = record(parseExactJson(raw));
  const { modelId, allocationRevision, missingInputs } = data;
  if (!isGuid(modelId) || modelId.toLowerCase() !== expectedId.toLowerCase()
    || (allocationRevision !== null && !isGuid(allocationRevision))
    || !Array.isArray(missingInputs) || !missingInputs.every((item): item is string => typeof item === 'string')) throw invalidResponse();
  const projectDuration = integer(data.projectDuration);
  const configuredDuration = data.configuredDuration === null ? null : integer(data.configuredDuration);
  const maxPeriods = integer(data.maxPeriods);
  if (maxPeriods < 1 || maxPeriods > cashFlowMaxPeriods) throw invalidResponse();
  const allocationState = member(data.allocationState, allocationStates);
  const financialCalculationState = member(data.financialCalculationState, calculationStates);
  const resultState = member(data.resultState, calculationStates);
  const restrictionCode = data.restrictionCode === null ? null : member(data.restrictionCode, restrictions);
  const periods = rows(data.periods, maxPeriods, period => ({ periodNumber: integer(period.periodNumber),
    costShare: share(decimal(period.costShare, 7, 4)), revenueShare: share(decimal(period.revenueShare, 7, 4)) }));
  const result = data.result === null ? null : { periods: rows(record(data.result).periods, maxPeriods, period => ({
    periodNumber: integer(period.periodNumber), periodCosts: decimal(period.periodCosts, 20, 2),
    periodRevenue: decimal(period.periodRevenue, 20, 2), netCashFlow: decimal(period.netCashFlow, 20, 2, false),
    cumulativeCashFlow: decimal(period.cumulativeCashFlow, 20, 2, false) })) };

  if (allocationState === 'configured' && (!allocationRevision || configuredDuration !== projectDuration
    || projectDuration < 1 || periods.length !== projectDuration || periods.some((period, index) => period.periodNumber !== index + 1))) throw invalidResponse();
  if (resultState === 'current' ? (!result || allocationState !== 'configured' || financialCalculationState !== 'current'
    || result.periods.length !== periods.length || result.periods.some((period, index) => period.periodNumber !== periods[index].periodNumber))
    : result !== null) throw invalidResponse();
  return { modelId, projectDuration, maxPeriods, allocationState, allocationRevision, configuredDuration, periods,
    financialCalculationState, missingInputs, resultState, result, restrictionCode };
}

function checkId(id: string) {
  if (!isGuid(id)) throw new ApiError('invalid-request', 'Некорректный идентификатор модели или ревизии.');
}
async function cashFlowRequest(id: string, signal?: AbortSignal, method: 'GET' | 'PUT' | 'POST' = 'GET', body?: string) {
  checkId(id);
  const path = `/financial-models/${id}/cash-flows${method === 'POST' ? '/calculate' : ''}`;
  return requestJson(path, (value): value is CashFlowResponse => value !== null, signal,
    { method, body, cache: method === 'GET' ? 'no-store' : undefined, decode: raw => decodeCashFlow(raw, id) });
}

export function getCashFlows(id: string, signal?: AbortSignal) { return cashFlowRequest(id, signal); }

export async function saveCashFlowAllocation(id: string, input: SaveCashFlowAllocationRequest, signal?: AbortSignal) {
  if (input.expectedAllocationRevision !== null) checkId(input.expectedAllocationRevision);
  const { expectedDurationYears, expectedAllocationRevision, confirmReconfiguration } = input;
  if (!Number.isInteger(expectedDurationYears) || expectedDurationYears < 1 || expectedDurationYears > cashFlowMaxPeriods
    || input.periods.length !== expectedDurationYears || typeof confirmReconfiguration !== 'boolean')
    throw new ApiError('invalid-request', 'Некорректный срок или набор периодов.');
  let periods: string[];
  try {
    periods = input.periods.map((period, index) => {
      if (period.periodNumber !== index + 1) throw new RangeError('Unexpected period');
      return `{"periodNumber":${period.periodNumber},"costShare":${share(period.costShare)},"revenueShare":${share(period.revenueShare)}}`;
    });
  } catch { throw new ApiError('invalid-request', 'Проверьте годы и доли распределения.'); }
  const header = JSON.stringify({ expectedAllocationRevision, expectedDurationYears, confirmReconfiguration });
  return cashFlowRequest(id, signal, 'PUT', `${header.slice(0, -1)},"periods":[${periods.join(',')}]}`);
}

export async function calculateCashFlows(id: string, input: CalculateCashFlowsRequest, signal?: AbortSignal) {
  checkId(input.expectedAllocationRevision);
  return cashFlowRequest(id, signal, 'POST', JSON.stringify({ expectedAllocationRevision: input.expectedAllocationRevision }));
}
