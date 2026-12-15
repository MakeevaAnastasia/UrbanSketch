import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runCsvBrowserChecks } from './csvExport.browser.mjs';
import { runModelLifecycleChecks } from './modelLifecycle.browser.mjs';

export async function runSprint4Acceptance(h) {
  const { cdp, evaluate, waitFor, test, select, load, variants, url, ownedModels, cache } = h;
  assert.equal(process.env.URBANSKETCH_ISOLATED_BROWSER_FIXTURE, 'sprint4-acceptance');
  assert.notEqual(new URL(url).port, '5173');
  assert.deepEqual(variants.map(v => [v.residentialArea, v.commercialArea, v.parkingSpaces]), [[1000, 200, 20], [1200, 240, 24]]);
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const text = value => `document.body.innerText.includes(${JSON.stringify(value)})`;
  const button = (label, area = 'main') => `Array.from(document.querySelectorAll('${area} button')).find(b => !b.disabled && b.textContent.trim() === ${JSON.stringify(label)})`;
  const click = async label => { await waitFor(button(label)); await evaluate(`${button(label)}.click()`); };
  const nav = async (position, title) => {
    await evaluate(`${button(position + '. ' + title, 'nav')}.click()`);
    await waitFor(`document.querySelector('h1').textContent === ${JSON.stringify(title)}`);
  };
  const fill = async (selector, value) => {
    const target = query(selector);
    await waitFor(`${target} && !${target}.disabled`);
    await evaluate(`(() => {
      const input = ${target};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  };
  const selectWhenReady = async (id, value) => {
    await waitFor(`Array.from(document.getElementById(${JSON.stringify(id)})?.options ?? []).some(o => o.value === ${JSON.stringify(value)})`);
    await select(id, value);
  };
  const viewport = width => cdp('Emulation.setDeviceMetricsOverride', {
    width, height: 1000, deviceScaleFactor: 1, mobile: width === 390,
  });
  const checkWidths = async selector => {
    await waitFor(query(selector));
    for (const width of [390, 768, 1440]) {
      await viewport(width);
      assert(await evaluate(`document.documentElement.scrollWidth <= innerWidth && ${query(selector)}.getBoundingClientRect().right <= innerWidth`), selector + ' at ' + width);
    }
  };
  const capture = async (name, selector) => {
    const clip = await evaluate(`(() => {
      const box = ${query(selector)}.getBoundingClientRect();
      return { x: box.left + scrollX - 6, y: box.top + scrollY - 6, width: box.width + 12, height: box.height + 12, scale: 1 };
    })()`);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
    writeFileSync(resolve(cache, 'sprint4-' + name + '.png'), Buffer.from(data, 'base64'));
  };
  const saved = () => waitFor(`${text('Финансовая модель сохранена')} && ${button('Сохранить')}`);
  const amount = (name, value) => `${query('[data-result="' + name + '"]')}?.textContent === ${JSON.stringify(value)}`;
  const flow = (year, field, value) => `${query(`[data-cash-flow-year="${year}"] [data-cash-flow-value="${field}"]`)}?.textContent.trim() === ${JSON.stringify(value)}`;
  const flows = '[aria-labelledby="cash-flow-title"]';
  const modelIds = [];
  async function create(index, beforeCalculate) {
    const variant = variants[index];
    await selectWhenReady('concept-select', variant.id);
    await waitFor(`${query('[data-tep="residentialArea"] p:last-child')}?.textContent.replace(/\\s/g, '') === '${variant.residentialArea}м²'`);
    await nav(2, 'Финансовые параметры');
    await click('Создать модель');
    const fields = { residentialConstructionCost: '100000', commercialConstructionCost: '80000', parkingCost: '500000',
      residentialSalePrice: '200000', commercialSalePrice: '150000', parkingSalePrice: '1000000', projectDuration: '3',
      constructionResidentialAreaOverride: String(variant.residentialArea), constructionCommercialAreaOverride: String(variant.commercialArea),
      landCost: index ? '16800000' : '14000000', additionalCosts: index ? '12000000' : '10000000' };
    for (const [field, value] of Object.entries(fields)) await fill(`[name="${field}"]`, value);
    if (index === 0) await checkWidths('#financial-model-select');
    await click('Сохранить'); await saved();
    const id = await evaluate(`${query('#financial-model-select')}.value`);
    assert(ownedModels.has(id), 'Test edits only a model created in its browser session');
    modelIds.push(id);
    await nav(3, 'Результаты расчёта');
    await beforeCalculate?.();
    await click('Рассчитать');
    await waitFor(amount('profit', index ? '120 000 000 ₽' : '100 000 000 ₽'));
  }
  async function compare(criterion, indexes) {
    await selectWhenReady('comparison-criterion', criterion);
    const submit = query('#comparison-submit:enabled');
    await waitFor(submit); await evaluate(`${submit}.click()`);
    await waitFor(query('.comparison-table table'));
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-winner]')).map(td => [td.closest('tr').dataset.comparisonMetric, td.cellIndex])`),
      indexes.map(index => [criterion, index]));
  }
  await test('sprint 4 acceptance real PostgreSQL: four screens, two UI-created models, annual flows, comparison and reopening', async () => {
    for (const variant of variants) {
      const response = await fetch(url + `/api/concepts/${variant.id}/financial-models`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), [], 'Acceptance fixture must be empty before writing');
    }
    await load('real');
    await checkWidths('#project-select');
    await create(0);
    await checkWidths(flows);
    for (const [key, value] of [['totalCosts', '150 000 000 ₽'], ['totalRevenue', '250 000 000 ₽'], ['roi', '66,67%'], ['salesProfitability', '40,00%']])
      assert(await evaluate(amount(key, value)));
    for (const [i, values] of [['60', '0'], ['40', '20'], ['0', '80']].entries()) {
      for (const [j, field] of ['costShare', 'revenueShare'].entries())
        await fill(`[data-cash-flow-share="${field}"][data-period="${i+1}"]`, values[j]);
    }
    await capture('allocation-editor', flows + ' [data-cash-flow-draft]');
    await click('Сохранить распределение');
    await click('Рассчитать денежные потоки');
    await waitFor(flow(3, 'cumulativeCashFlow', '+100 000 000 ₽'));
    await capture('cash-flow-table', '[data-cash-flow-results]');
    for (const [i, expected] of [['90 000 000 ₽', '0 ₽', '-90 000 000 ₽', '-90 000 000 ₽'],
      ['60 000 000 ₽', '50 000 000 ₽', '-10 000 000 ₽', '-100 000 000 ₽'],
      ['0 ₽', '200 000 000 ₽', '+200 000 000 ₽', '+100 000 000 ₽']].entries()) {
      for (const [j, field] of ['periodCosts', 'periodRevenue', 'netCashFlow', 'cumulativeCashFlow'].entries())
        assert(await evaluate(flow(i + 1, field, expected[j])));
    }
    await waitFor(query('[data-cash-flow-chart]'));
    await nav(1, 'Исходные данные');
    await create(1);
    await waitFor(query('[data-cash-flow-allocation="not_configured"]'));
    assert(!await evaluate(`Boolean(${query('[data-cash-flow-results]')})`));
    await nav(4, 'Сравнение концепций');
    await checkWidths('#comparison-project');
    for (const [i, variant] of variants.entries()) {
      await selectWhenReady('comparison-candidate', variant.id); await click('Добавить концепцию');
      await selectWhenReady('comparison-model-' + variant.id, modelIds[i]);
    }
    await capture('comparison-selection', '[aria-labelledby="comparison-choices-title"]');
    for (const [criterion, indexes] of [['totalCosts', [1]], ['totalRevenue', [2]], ['profit', [2]], ['roi', [1, 2]], ['salesProfitability', [1, 2]]])
      await compare(criterion, indexes);
    await nav(2, 'Финансовые параметры');
    await fill('[name="residentialSalePrice"]', '210000');
    await click('Сохранить'); await saved();
    await nav(4, 'Сравнение концепций');
    await compare('profit', []);
    assert(await evaluate(text('Расчёт устарел')) && await evaluate(text('Недостаточно сопоставимых данных')));
    await nav(3, 'Результаты расчёта');
    await click('Пересчитать');
    await waitFor(amount('profit', '132 000 000 ₽'));
    await nav(4, 'Сравнение концепций'); await compare('profit', [2]);
    await cdp('Page.reload');
    await waitFor(query('#concept-select'));
    await selectWhenReady('concept-select', variants[0].id);
    await nav(2, 'Финансовые параметры');
    await selectWhenReady('financial-model-select', modelIds[0]);
    await nav(3, 'Результаты расчёта');
    await waitFor(flow(1, 'netCashFlow', '-90 000 000 ₽'));
    assert(await evaluate(amount('profit', '100 000 000 ₽')));
    await nav(1, 'Исходные данные');
    await selectWhenReady('concept-select', variants[1].id);
    await nav(2, 'Финансовые параметры');
    await selectWhenReady('financial-model-select', modelIds[1]);
    await nav(3, 'Результаты расчёта');
    await waitFor(amount('profit', '132 000 000 ₽'));
    await waitFor(query('[data-cash-flow-allocation="not_configured"]'));
  });
  async function open(index, modelId) {
    await nav(1, 'Исходные данные');
    await selectWhenReady('concept-select', variants[index].id);
    await nav(2, 'Финансовые параметры');
    await selectWhenReady('financial-model-select', modelId);
    await nav(3, 'Результаты расчёта');
    await waitFor(text(modelId));
  }
  const actions = { nav, click, open, create, fill, saved, ids: modelIds };
  const csv = await runCsvBrowserChecks(h, actions);
  await runModelLifecycleChecks(h, { ...actions, ...csv, selectWhenReady, amount, flow });
}
