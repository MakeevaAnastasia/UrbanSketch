import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { compareFinancialModels, comparisonCriteria, comparisonDirection, MAX_COMPARISON_MODELS } from '../src/api/comparison.ts';
import { formatResultMoney, formatResultPercent } from '../src/financial/formatResult.ts';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const id = value => 'a18d9b8a-3d42-4b92-b7e0-' + String(value).padStart(12, '0');
const projectId = id(100);
const modelIds = [id(1), id(2)];
const request = { projectId, modelIds, criterion: 'profit' };
const metrics = { totalCosts: 150000000, totalRevenue: 250000000, profit: 100000000, roi: 66.6667, salesProfitability: 40 };
const current = (modelId, index) => ({ modelId, conceptId: id(index + 200), conceptName: 'Вариант ' + index, calculationState: 'current', metrics });
function ready(input = request, extra = {}) {
  return { projectId, criterion: input.criterion, direction: comparisonDirection(input.criterion), state: 'ready',
    comparableCount: input.modelIds.length, bestValue: metrics[input.criterion], winnerModelIds: input.modelIds,
    items: input.modelIds.map(current), ...extra };
}
const insufficient = (items, comparableCount) => ready(request, { state: 'insufficient_comparable_data', bestValue: null, winnerModelIds: [], items, comparableCount });
const mock = data => { globalThis.fetch = async () => Response.json(data); };

for (const criterion of Object.keys(comparisonCriteria)) {
  test('request and response preserve criterion ' + criterion, async () => {
    const data = { ...request, criterion };
    const { signal } = new AbortController();
    globalThis.fetch = async (path, options) => {
      assert.equal(path, '/api/financial-models/compare');
      assert.equal(options.method, 'POST');
      assert.equal(options.signal, signal);
      assert.deepEqual(JSON.parse(options.body), data);
      return Response.json(ready(data));
    };
    const result = await compareFinancialModels(data, signal);
    assert.equal(result.criterion, criterion);
    assert.equal(result.direction, criterion === 'totalCosts' ? 'minimize' : 'maximize');
    assert.deepEqual(result.winnerModelIds, modelIds);
    assert.deepEqual(result.items.map(item => item.modelId), modelIds);
  });
}

for (const [label, invalid] of [
  ['one model', { modelIds: [id(1)] }], ['duplicates', { modelIds: [id(1), id(1).toUpperCase()] }],
  ['21 models', { modelIds: Array.from({ length: 21 }, (_, i) => id(i + 1)) }], ['wrong project', { projectId: '' }],
  ['unknown criterion', { criterion: 'constructor' }],
]) {
  test('refuses ' + label + ' before HTTP', async () => {
    globalThis.fetch = () => assert.fail('Unexpected HTTP');
    await assert.rejects(() => compareFinancialModels({ ...request, ...invalid }), { kind: 'invalid-request' });
  });
}

test('accepts 20 models in submitted order', async () => {
  const data = { ...request, modelIds: Array.from({ length: MAX_COMPARISON_MODELS }, (_, i) => id(20 - i)) };
  mock(ready(data));
  assert.deepEqual((await compareFinancialModels(data)).items.map(item => item.modelId), data.modelIds);
});

test('decodes different cents, negative profit and distinct fourth decimal without Number', async () => {
  const data = { ...request, criterion: 'roi' };
  const payload = JSON.stringify(ready(data, { bestValue: 66.6668, winnerModelIds: [id(2)],
    items: [current(id(1), 0), current(id(2), 1)].map((item, index) =>
      ({ ...item, metrics: { ...metrics, totalCosts: 'COST' + index, profit: -0.01, roi: index ? 66.6668 : 66.6667 } })) }))
    .replace('"COST0"', '999999999999999999.98').replace('"COST1"', '999999999999999999.99');
  globalThis.fetch = async () => new Response(payload, { headers: { 'content-type': 'application/json' } });
  const result = await compareFinancialModels(data);
  assert.deepEqual(result.items.map(item => formatResultMoney(item.metrics.totalCosts)),
    ['999 999 999 999 999 999,98 ₽', '999 999 999 999 999 999,99 ₽']);
  assert.deepEqual(result.items.map(item => formatResultMoney(item.metrics.profit)), ['-0,01 ₽', '-0,01 ₽']);
  assert.deepEqual(result.items.map(item => formatResultPercent(item.metrics.roi)), ['66,67%', '66,67%']);
  assert.deepEqual(result.items.map(item => formatResultPercent(item.metrics.roi, 4)), ['66,6667%', '66,6668%']);
  assert.deepEqual(result.winnerModelIds, [id(2)]);
});

test('insufficient response keeps known zero and null ratio without winner', async () => {
  const a = { ...current(id(1), 0), metrics: { ...metrics, profit: 0, roi: null } };
  const b = { ...current(id(2), 1), calculationState: 'stale', metrics: null };
  mock(insufficient([a, b], 1));
  const result = await compareFinancialModels(request);
  assert.equal(result.items[0].metrics.profit, '0.00');
  assert.equal(formatResultMoney(result.items[0].metrics.profit), '0 ₽');
  assert.equal(result.items[0].metrics.roi, null);
  assert.equal(result.items[1].metrics, null);
  assert.deepEqual(result.winnerModelIds, []);
});

test('missing and stale calculations allow zero comparable values', async () => {
  mock(insufficient(modelIds.map((modelId, index) => ({ ...current(modelId, index),
    calculationState: index ? 'not_calculated' : 'stale', metrics: null })), 0));
  assert.deepEqual((await compareFinancialModels(request)).items.map(item => item.calculationState), ['stale', 'not_calculated']);
});

for (const [label, patch] of [
  ['another project', { projectId: id(999) }], ['another criterion', { criterion: 'roi' }],
  ['another ordering', { items: [...ready().items].reverse() }], ['two models from one concept', { items: modelIds.map(modelId => current(modelId, 0)) }],
  ['unknown winner', { winnerModelIds: [id(999)] }], ['missing winner with ready status', { winnerModelIds: [] }],
  ['stale metrics', { items: [{ ...ready().items[0], calculationState: 'stale' }, ready().items[1]] }],
  ['string decimal', { bestValue: '100.00' }],
]) {
  test('rejects a response with ' + label, async () => {
    mock(ready(request, patch));
    await assert.rejects(() => compareFinancialModels(request), { kind: 'invalid-response' });
  });
}

for (const status of [400, 404]) test('preserves HTTP status ' + status, async () => {
  globalThis.fetch = async () => Response.json({ errors: { modelIds: ['Недоступный выбор.'] } }, { status });
  await assert.rejects(() => compareFinancialModels(request), error => error.status === status
    && (status !== 400 || error.validationErrors.modelIds[0] === 'Недоступный выбор.'));
});
test('reports network errors with a safe message', async () => {
  globalThis.fetch = async () => { throw new TypeError('PRIVATE'); };
  await assert.rejects(() => compareFinancialModels(request), error => error.kind === 'network' && !error.message.includes('PRIVATE'));
});
