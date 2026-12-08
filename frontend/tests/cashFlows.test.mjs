import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { calculateCashFlows, getCashFlows, saveCashFlowAllocation } from '../src/api/cashFlows.ts';
import { allocationDraft, canEditAllocation, cashFlowDisplayTotals, fitAllocationDraft, formatShareUnits,
  parseCashFlowShare, sameAllocationDraft, validateCashFlowDraft } from '../src/financial/cashFlowAllocation.ts';
import { formatResultMoney } from '../src/financial/formatResult.ts';

const id = 'a18d9b8a-3d42-4b92-b7e0-095b3e1a0401';
const revision = '6bd3b930-71a1-4bd0-8d55-777d24fa943b';
const baseFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = baseFetch; });
const initial = (periods = [], extra = {}) => ({ modelId: id, projectDuration: 3, maxPeriods: 100,
  allocationState: 'not_configured', allocationRevision: null, configuredDuration: null, periods,
  financialCalculationState: 'not_calculated', missingInputs: [], resultState: 'not_calculated', result: null,
  restrictionCode: null, ...extra });
const periods = [
  { periodNumber: 1, costShare: 60, revenueShare: 0 }, { periodNumber: 2, costShare: 40, revenueShare: 20 },
  { periodNumber: 3, costShare: 0, revenueShare: 80 },
];
const normalizedPeriods = periods.map(row => ({ ...row, costShare: row.costShare.toFixed(4), revenueShare: row.revenueShare.toFixed(4) }));
const configured = (extra = {}) => initial(periods, { allocationState: 'configured', allocationRevision: revision, configuredDuration: 3,
  financialCalculationState: 'current', ...extra });
const rows = [
  { periodNumber: 1, periodCosts: '90000000.00', periodRevenue: '0.00', netCashFlow: '-90000000.00', cumulativeCashFlow: '-90000000.00' },
  { periodNumber: 2, periodCosts: '60000000.00', periodRevenue: '50000000.00', netCashFlow: '-10000000.00', cumulativeCashFlow: '-100000000.00' },
  { periodNumber: 3, periodCosts: '0.00', periodRevenue: '200000000.00', netCashFlow: '200000000.00', cumulativeCashFlow: '100000000.00' },
];
const rawResults = list => JSON.stringify(list.map(row => Object.fromEntries(Object.entries(row)
  .map(([key, value]) => [key, typeof value === 'string' ? `__${value}__` : value])))).replace(/"__(-?\d+\.\d+)__"/g, '$1');
const resultResponse = (list = rows, extra = {}) => new Response(JSON.stringify(configured({ resultState: 'current', result: '__ROWS__', ...extra }))
  .replace('"__ROWS__"', `{"periods":${rawResults(list)}}`), { headers: { 'content-type': 'application/json' } });

test('GET routes by model with AbortSignal and decodes saved shares and revision', async () => {
  const { signal } = new AbortController();
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `/api/financial-models/${id}/cash-flows`);
    assert.equal(options.method, 'GET');
    assert.equal(options.signal, signal);
    assert.equal(options.cache, 'no-store');
    return Response.json(configured());
  };
  const data = await getCashFlows(id, signal);
  assert.equal(data.allocationRevision, revision);
  assert.deepEqual(data.periods, normalizedPeriods);
  assert.equal(data.result, null);
});

test('empty configuration makes a local draft of blank fields without any write', async () => {
  let loads = 0;
  globalThis.fetch = async (_url, options) => { assert.equal(options.method, 'GET'); loads++; return Response.json(initial()); };
  const data = await getCashFlows(id);
  assert.equal(data.allocationRevision, null);
  assert.deepEqual(allocationDraft(data), [1, 2, 3].map(periodNumber => ({ periodNumber, costShare: '', revenueShare: '' })));
  assert.equal(loads, 1);
});

for (const [text, units] of [['0', 0n], ['100,0000', 1_000_000n], ['060', 600_000n], ['10.1234', 101_234n],
  ['1,0001', 10_001n], [',25', 2500n], ['.25', 2500n]])
  test(`exact percentage ${text} is ${units} units`, () => assert.deepEqual(parseCashFlowShare(text), { units }));

for (const text of ['', ' ', '-0', '-0,01', '100.0001', '60,', '1.00001', '1e-4', 'NaN', '1.2,3'])
  test(`rejects invalid share ${JSON.stringify(text)}`, () => assert.match(parseCashFlowShare(text).error, /.+/));

test('both exact sums must equal 100 percent, including fractions that do not sum exactly as floats', () => {
  const draft = ['33,3333', '33.3333', '33,3334'].map((value, index) => ({ periodNumber: index + 1, costShare: value, revenueShare: value }));
  const valid = validateCashFlowDraft(draft);
  assert.deepEqual(valid.totals, { costShare: 1_000_000n, revenueShare: 1_000_000n });
  assert.deepEqual(valid.periods.map(row => row.costShare), ['33.3333', '33.3333', '33.3334']);
  draft[2].costShare = '33,3333';
  assert.deepEqual(validateCashFlowDraft(draft).columnErrors, ['Сумма долей затрат должна равняться 100%.']);
  assert.equal(validateCashFlowDraft(draft).periods, null);
  assert.equal(formatShareUnits(999_999n), '99,9999');
  draft[2].revenueShare = '';
  const incomplete = validateCashFlowDraft(draft);
  assert.equal(incomplete.complete.revenueShare, false);
  assert.equal(incomplete.fields['periods[2].revenueShare'], 'Укажите долю.');
});

test('PUT contains expected duration, nullable initial revision, confirmation and numeric tokens', async () => {
  const draft = normalizedPeriods.map(row => ({ ...row }));
  draft[0].costShare = '60.0001';
  draft[1].costShare = '39.9999';
  for (const [expectedAllocationRevision, confirmReconfiguration] of [[null, false], [revision, true]]) {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, `/api/financial-models/${id}/cash-flows`);
      assert.equal(options.method, 'PUT');
      assert.match(options.body, /"costShare":60\.0001/);
      assert.deepEqual(JSON.parse(options.body), { expectedAllocationRevision, expectedDurationYears: 3, confirmReconfiguration,
        periods: [{ ...periods[0], costShare: 60.0001 }, { ...periods[1], costShare: 39.9999 }, periods[2]] });
      return Response.json(configured());
    };
    assert.equal((await saveCashFlowAllocation(id, { expectedAllocationRevision, expectedDurationYears: 3,
      confirmReconfiguration, periods: draft })).allocationRevision, revision);
  }
});

test('invalid request IDs or unsafe share tokens never reach fetch', async () => {
  globalThis.fetch = async () => assert.fail('Unexpected write');
  await assert.rejects(() => getCashFlows(''));
  await assert.rejects(() => calculateCashFlows(id, { expectedAllocationRevision: 'x' }));
  await assert.rejects(() => saveCashFlowAllocation(id, { expectedAllocationRevision: revision, expectedDurationYears: 1,
    confirmReconfiguration: false, periods: [{ periodNumber: 1, costShare: '100,"x":1', revenueShare: '100' }] }));
});

test('POST calculation sends only the revision and keeps result signs and cents', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `/api/financial-models/${id}/cash-flows/calculate`);
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { expectedAllocationRevision: revision });
    return resultResponse();
  };
  const data = await calculateCashFlows(id, { expectedAllocationRevision: revision });
  assert.equal(data.resultState, 'current');
  assert.deepEqual(data.result.periods, rows);
});

test('GET parses the maximum numeric(20,2) without rounding, with correct display totals', async () => {
  const limit = '999999999999999999.99';
  const large = rows.map(row => ({ ...row, periodCosts: '0.00', periodRevenue: '0.00', netCashFlow: '0.00', cumulativeCashFlow: '0.00' }));
  large[0] = { ...large[0], periodCosts: limit, netCashFlow: '-' + limit, cumulativeCashFlow: '-' + limit };
  large[1] = { ...large[1], periodRevenue: '0.01', netCashFlow: '0.01', cumulativeCashFlow: '-999999999999999999.98' };
  large[2].cumulativeCashFlow = large[1].cumulativeCashFlow;
  globalThis.fetch = async () => resultResponse(large);
  const result = (await getCashFlows(id)).result.periods;
  assert.deepEqual(result, large);
  assert.equal(formatResultMoney(result[0].periodCosts), '999 999 999 999 999 999,99 ₽');
  assert.deepEqual(cashFlowDisplayTotals(result), { periodCosts: limit, periodRevenue: '0.01', netCashFlow: '-999999999999999999.98',
    cumulativeCashFlow: '-999999999999999999.98' });
});

test('control totals select last cumulative rather than summing balances', () => assert.deepEqual(cashFlowDisplayTotals(rows), {
  periodCosts: '150000000.00', periodRevenue: '250000000.00', netCashFlow: '100000000.00', cumulativeCashFlow: '100000000.00',
}));

test('invalid response states, zero-row current reports and wrong model ID are rejected', async () => {
  for (const response of [resultResponse([], {}), resultResponse(rows, { resultState: 'stale' }),
    resultResponse(rows, { financialCalculationState: 'stale' }), Response.json(configured({ modelId: revision })),
    Response.json(configured({ allocationState: 'invented' }))]) {
    globalThis.fetch = async () => response;
    await assert.rejects(() => getCashFlows(id), error => error.kind === 'invalid-response');
  }
});

test('stale main inputs and flow results leave exact shares available', async () => {
  globalThis.fetch = async () => Response.json(configured({ financialCalculationState: 'stale', resultState: 'stale' }));
  const data = await getCashFlows(id);
  assert.equal(data.result, null);
  assert.equal(data.periods[0].costShare, '60.0000');
});

test('draft preparation prefills surviving years without changing the saved array', () => {
  const old = configured({ projectDuration: 4, periods: normalizedPeriods, allocationState: 'reconfiguration_required' });
  const draft = allocationDraft(old);
  assert.equal(old.periods.length, 3);
  assert.deepEqual(draft.map(row => row.costShare), ['60', '40', '0', '']);
  const shortened = { ...old, projectDuration: 2 };
  const edited = draft.map(row => row.periodNumber === 1 ? { ...row, costShare: '61' } : row);
  assert.equal(sameAllocationDraft(draft, edited), false);
  assert.deepEqual(fitAllocationDraft(shortened, edited).map(row => row.costShare), ['61', '40']);
  assert.equal(edited.length, 4);
});

test('unsupported duration and oversized persisted allocations never make large drafts', () => {
  for (const data of [initial([], { projectDuration: 1000, restrictionCode: 'unsupported_duration', allocationState: 'unsupported_duration' }),
    initial([], { projectDuration: 99, restrictionCode: 'legacy_allocation_too_large', allocationState: 'reconfiguration_required' })]) {
    assert.equal(canEditAllocation(data), false);
    assert.deepEqual(allocationDraft(data), []);
  }
});

test('409 carries a stable code and API errors do not display problem details', async () => {
  globalThis.fetch = async () => Response.json({ code: 'allocation_revision_conflict', title: 'PRIVATE' }, { status: 409 });
  await assert.rejects(() => calculateCashFlows(id, { expectedAllocationRevision: revision }), error =>
    error.status === 409 && error.code === 'allocation_revision_conflict' && !error.message.includes('PRIVATE'));
});

test('server validation maps to exact period and network failures remain distinguishable', async () => {
  globalThis.fetch = async () => Response.json({ errors: { 'periods[0].costShare': ['Недопустимая доля.'] } }, { status: 400 });
  await assert.rejects(() => getCashFlows(id), error => error.validationErrors['periods[0].costShare'][0] === 'Недопустимая доля.');
  globalThis.fetch = async () => { throw new TypeError('PRIVATE'); };
  await assert.rejects(() => getCashFlows(id), error => error.kind === 'network' && !error.message.includes('PRIVATE'));
});
