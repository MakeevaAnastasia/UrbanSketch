import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCashFlowChart, cashFlowChartBottom, currentCashFlowPeriods, formatCashFlowChartValue } from '../src/financial/cashFlowChart.ts';

const row = (periodNumber, periodCosts = '0.00', periodRevenue = '0.00', netCashFlow = '0.00', cumulativeCashFlow = '0.00') =>
  ({ periodNumber, periodCosts, periodRevenue, netCashFlow, cumulativeCashFlow });
const control = [row(1, '90000000.00', '0.00', '-90000000.00', '-90000000.00'),
  row(2, '60000000.00', '50000000.00', '-10000000.00', '-100000000.00'),
  row(3, '0.00', '200000000.00', '200000000.00', '100000000.00')];

function finiteChart(layout) {
  assert([layout.width, layout.yearWidth, layout.barWidth, layout.zeroY].every(Number.isFinite));
  assert(layout.width > 0);
  assert(layout.barWidth > 0);
  assert(layout.ticks.length >= 2 && layout.ticks.length < 12);
  assert(layout.ticks.every(tick => Number.isFinite(tick.value) && Number.isFinite(tick.y) && tick.y >= 0 && tick.y <= cashFlowChartBottom));
  assert(layout.ticks.some(tick => tick.value === 0 && tick.y === layout.zeroY));
  for (const year of layout.years) {
    assert([year.x, year.cumulativeY].every(Number.isFinite));
    assert(year.x >= 0 && year.x <= layout.width);
    assert(year.cumulativeY >= 0 && year.cumulativeY <= cashFlowChartBottom + 1e-7);
    for (const bar of year.bars) {
      assert([bar.x, bar.y, bar.height].every(Number.isFinite));
      assert(bar.x >= 0 && bar.y >= 0 && bar.y + bar.height <= cashFlowChartBottom + 1e-7);
    }
  }
}

test('builds the three supplied bar series and the cumulative line in chronological order', () => {
  const layout = buildCashFlowChart(control, 640);
  assert.equal(layout.unit, 'млн ₽');
  assert.deepEqual(layout.years.map(year => year.period), control);
  assert.deepEqual(layout.years[0].bars.map(bar => bar.field), ['periodCosts', 'periodRevenue', 'netCashFlow']);
  assert.equal(layout.years[0].bars[1].height, 0);
  assert.equal(layout.years[0].bars[2].y, layout.zeroY);
  assert(layout.years[0].bars[2].height > 0);
  assert(layout.years[2].bars[2].y < layout.zeroY);
  assert(layout.years[1].cumulativeY > layout.years[0].cumulativeY);
  assert(layout.years[2].cumulativeY < layout.zeroY);
  finiteChart(layout);
});

for (const [amount, expected] of [['0.01', '₽'], ['999.99', '₽'], ['1000.00', 'тыс. ₽'], ['999999.99', 'тыс. ₽'],
  ['1000000.00', 'млн ₽'], ['1000000000.00', 'млрд ₽']]) {
  test(`scale uses ${expected} for ${amount} rubles`, () => {
    const plot = buildCashFlowChart([row(1, amount)], 200);
    assert.equal(plot.unit, expected);
    finiteChart(plot);
  });
}

test('all-zero flows share one baseline and keep a visible axis', () => {
  const plot = buildCashFlowChart([row(1), row(2)], 200);
  assert.equal(plot.unit, '₽');
  for (const year of plot.years) {
    assert.equal(year.cumulativeY, plot.zeroY);
    assert(year.bars.every(bar => bar.height === 0));
  }
  finiteChart(plot);
});

test('one year and a negative-only visible series use zero at the top', () => {
  const plot = buildCashFlowChart([row(10, '12.02', '0.00', '-12.02', '-12.02')], 200, ['netCashFlow', 'cumulativeCashFlow']);
  assert.equal(plot.ticks.at(-1).value, 0);
  assert.deepEqual(plot.years[0].bars.map(bar => bar.field), ['netCashFlow']);
  assert(plot.years[0].cumulativeY > plot.zeroY);
  finiteChart(plot);
});

test('identical year values draw identical bars and keep each server point', () => {
  const plot = buildCashFlowChart([1, 2, 3].map(year => row(year, '10.00', '10.00')), 800);
  assert(plot.years.every(year => year.bars[0].height === plot.years[0].bars[0].height));
  assert.equal(new Set(plot.years.map(year => year.x)).size, 3);
  finiteChart(plot);
});

test('100 periods remain plotted and the first, intermittent and last labels are retained', () => {
  const input = Array.from({ length: 100 }, (_, index) => row(index + 1, '10.00', '8.00', '-2.00', '-20.00'));
  const plot = buildCashFlowChart(input, 220);
  assert.equal(plot.years.length, 100);
  assert.equal(plot.years.flatMap(year => year.bars).length, 300);
  assert(plot.width > 220);
  const labels = plot.years.filter(year => year.showLabel).map(year => year.period.periodNumber);
  assert.equal(labels[0], 1);
  assert.equal(labels.at(-1), 100);
  assert(labels.length < 30);
  finiteChart(plot);
});

test('legend selection rescales to the visible series and keeps precise values for hidden rows', () => {
  const input = [row(1, '999999999999999999.99', '1.00', '-12.00', '-999999999999999999.99')];
  const plot = buildCashFlowChart(input, 320, ['periodRevenue']);
  assert.equal(plot.unit, '₽');
  assert.deepEqual(plot.years[0].bars.map(bar => bar.field), ['periodRevenue']);
  assert.equal(plot.showCumulative, false);
  assert.strictEqual(plot.years[0].period, input[0]);
  finiteChart(plot);
});

test('graphs maximum database values with both signs without point overflow or lost tooltip cents', () => {
  const limit = '999999999999999999.99';
  const plot = buildCashFlowChart([row(1, limit, '0', `-${limit}`, `-${limit}`), row(2, '0', limit, limit, '0')], 0);
  assert.equal(plot.unit, 'млрд ₽');
  finiteChart(plot);
  assert.equal(formatCashFlowChartValue('periodCosts', plot.years[0].period.periodCosts), '999 999 999 999 999 999,99 ₽');
  assert.equal(formatCashFlowChartValue('netCashFlow', plot.years[0].period.netCashFlow), '-999 999 999 999 999 999,99 ₽');
  assert.equal(formatCashFlowChartValue('netCashFlow', plot.years[1].period.netCashFlow), '+999 999 999 999 999 999,99 ₽');
  assert.equal(formatCashFlowChartValue('netCashFlow', '0.00'), '0 ₽');
});

test('current data uses the original cumulative amount, without reconstructing it', () => {
  const serverRows = [row(1, '0.00', '2.00', '2.00', '9.01'), row(2, '0.00', '3.00', '3.00', '1.02')];
  const plot = buildCashFlowChart(serverRows, 300);
  assert.equal(plot.years[0].period.cumulativeCashFlow, '9.01');
  assert.equal(formatCashFlowChartValue('cumulativeCashFlow', plot.years[1].period.cumulativeCashFlow), '+1,02 ₽');
  assert(plot.years[0].cumulativeY < plot.years[1].cumulativeY);
});

test('stale, missing, empty or blocked results cannot feed either visualization', () => {
  const current = { resultState: 'current', result: { periods: control } };
  for (const data of [null, { resultState: 'not_calculated', result: null }, { ...current, resultState: 'stale' },
    { ...current, result: null }, { ...current, result: { periods: [] } }]) assert.equal(currentCashFlowPeriods(data, false), null);
  assert.equal(currentCashFlowPeriods(current, true), null);
  assert.strictEqual(currentCashFlowPeriods(current, false), control);
  const recalculated = [row(1, '75.00', '0.00', '-75.00', '-75.00')];
  assert.strictEqual(currentCashFlowPeriods({ ...current, result: { periods: recalculated } }, false), recalculated);
});

test('invalid coordinates are rejected and missing viewport measurements fall back to a safe size', () => {
  for (const invalid of ['Infinity', 'NaN', '1e100']) assert.throws(() => buildCashFlowChart([row(1, invalid)], 200), RangeError);
  for (const width of [NaN, Infinity, -1, 0]) finiteChart(buildCashFlowChart(control, width));
});
