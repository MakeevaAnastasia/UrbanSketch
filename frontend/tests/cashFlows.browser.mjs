import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const first = 'a18d9b8a-3d42-4b92-b7e0-095b3e1a0401';
const second = 'a18d9b8a-3d42-4b92-b7e0-095b3e1a0402';
const firstRevision = '6bd3b930-71a1-4bd0-8d55-777d24fa943b';
const nextRevision = '9a61bd01-3d5d-4c93-b9d5-3cbcdc57aa47';
const scope = '[aria-labelledby="cash-flow-title"]';
const input = (year, field) => `[data-cash-flow-share="${field}"][data-period="${year}"]`;
const element = selector => `document.querySelector(${JSON.stringify(selector)})`;
const cashText = text => `${element(scope)}?.innerText.includes(${JSON.stringify(text)})`;
const valueOf = (year, field, value) => `${element(input(year, field))}?.value===${JSON.stringify(value)}`;
const cell = (year, field, value) => `${element(`[data-cash-flow-year="${year}"] [data-cash-flow-value="${field}"]`)}?.textContent.trim()===${JSON.stringify(value)}`;
const chartValue = (field, value) => `${element(`[data-chart-exact-value="${field}"]`)}?.textContent.trim()===${JSON.stringify(value)}`;
const chartRoot = '[data-cash-flow-chart]';

export async function runCashFlowChecks(h) {
  const { cdp, evaluate, waitFor, test, select, clickText, load, variants, url, ownedModels, cache, answerDialogs, dialogs } = h;
  let mock;
  const buttons = parent => `Array.from(document.querySelectorAll(${JSON.stringify(`${parent} button`)}))`;
  const matching = (name, parent = 'body') => `${buttons(parent)}.find(button=>button.textContent.trim()===${JSON.stringify(name)} && !button.disabled)`;
  const click = async (name, parent) => { await waitFor(matching(name, parent)); await evaluate(`${matching(name, parent)}.click()`); };
  const save = () => click('Сохранить распределение', scope);
  const calculate = () => click('Рассчитать денежные потоки', scope);
  const setField = async (selector, value) => {
    await waitFor(`${element(selector)} && !${element(selector)}.disabled`);
    await evaluate(`(() => {const e=${element(selector)};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  };
  const setShares = async (cost, revenue) => {
    for (const [index, value] of cost.entries()) await setField(input(index + 1, 'costShare'), value);
    for (const [index, value] of revenue.entries()) await setField(input(index + 1, 'revenueShare'), value);
  };
  const loaded = () => waitFor(`(${matching('Сохранить')}) && document.body.innerText.includes('Финансовая модель сохранена')`);
  const confirm = () => evaluate(`${element(`${scope} input[type="checkbox"]`)}.click()`);
  const selectChartYear = year => evaluate(`(() => {const select=${element(`${chartRoot} select`)}; select.value=${JSON.stringify(String(year))};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  async function loadModel(id, land = '14000000,00') {
    await clickText('Финансовые параметры');
    await waitFor(`Array.from(document.getElementById('financial-model-select')?.options??[]).some(o=>o.value===${JSON.stringify(id)})`);
    if (await evaluate("document.getElementById('financial-model-select').value") !== id) await select('financial-model-select', id);
    await waitFor(`document.getElementById('financial-model-select')?.value===${JSON.stringify(id)} && ${element('[name="landCost"]')}?.value===${JSON.stringify(land)} && (${matching('Сохранить')})`);
    await clickText('Результаты расчёта');
  }
  async function scenario(mode) {
    if (mock) await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: mock });
    mock = (await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${mockCashFlows.toString()})(${JSON.stringify({ mode, first, second, firstRevision, nextRevision, concept: variants[0].id })});` })).identifier;
    await load('real');
    await waitFor(`document.getElementById('concept-select')?.value===${JSON.stringify(variants[0].id)}`);
    await loadModel(first);
  }

  await test('cash-flow mock: blank editor, exact totals, explicit PUT/POST and main calculation refresh', async () => {
    await scenario('blank');
    await waitFor(valueOf(1, 'costShare', ''));
    assert(!await evaluate(`Boolean(${element(chartRoot)})`));
    assert(!await evaluate(matching('Сохранить распределение', scope)));
    assert.equal(await evaluate('window.__cash.puts.length'), 0);
    await setShares(['33,3333', '33.3333', '33.3333'], ['0', '20', '80']);
    await waitFor(`${element('[data-cash-flow-share-total=costShare]')}.textContent.trim()==='99,9999%'`);
    assert(!await evaluate(matching('Сохранить распределение', scope)));
    await setField(input(3, 'costShare'), '33,3334');
    await waitFor(`${element('[data-cash-flow-share-total=costShare]')}.textContent.trim()==='100%'`);
    await evaluate(`(() => {const b=${matching('Сохранить распределение', scope)}; b.click(); b.click();})()`);
    await waitFor(`${element('[data-cash-flow-allocation=configured]')} && window.__cash.puts.length===1`);
    assert.equal(await evaluate('window.__cash.puts[0].expectedAllocationRevision'), null);
    assert.equal(await evaluate('window.__cash.puts[0].periods[2].costShare'), 33.3334);
    assert(!await evaluate(matching('Рассчитать денежные потоки', scope)));
    await click('Рассчитать');
    await calculate();
    await waitFor(cell(3, 'cumulativeCashFlow', '+100 000 000 ₽'));
    assert(await evaluate(chartValue('netCashFlow', '-90 000 000 ₽')));
    assert.deepEqual(await evaluate('window.__cash.posts'), [{ expectedAllocationRevision: nextRevision }]);
  });

  await test('cash-flow mock: unchanged save and reopening retain current signed results', async () => {
    await scenario('current');
    await waitFor(cell(1, 'netCashFlow', '-90 000 000 ₽'));
    assert(await evaluate(cell(3, 'netCashFlow', '+200 000 000 ₽')));
    await save();
    await waitFor(cashText('Доли уже соответствуют сохранённому распределению.'));
    assert.equal(await evaluate('window.__cash.puts[0].expectedAllocationRevision'), firstRevision);
    await waitFor(cell(2, 'cumulativeCashFlow', '-100 000 000 ₽'));
    await loadModel(first);
    await waitFor(cell(1, 'netCashFlow', '-90 000 000 ₽'));
    assert(await evaluate(chartValue('cumulativeCashFlow', '-90 000 000 ₽')));
    assert.equal(await evaluate('window.__cash.posts.length'), 0);
  });

  await test('cash-flow mock: conflict with a changed duration preserves the draft and requires review', async () => {
    await scenario('conflict');
    await setField(input(1, 'costShare'), '61');
    await setField(input(2, 'costShare'), '39');
    await save();
    await waitFor(element('[data-cash-flow-review]'));
    assert.equal(await evaluate('window.__cash.puts.length'), 1);
    assert(await evaluate(`${element('[data-cash-flow-preview=draft]')}.innerText.includes('61')`));
    assert(await evaluate(`${element('[data-cash-flow-preview=saved]')}.innerText.includes('60')`));
    assert(!await evaluate(element('[data-cash-flow-results]')));
    assert(!await evaluate(element(chartRoot)));
    await click('Продолжить с моим черновиком', scope);
    await waitFor(valueOf(1, 'costShare', '61'));
    assert.equal(await evaluate("document.querySelectorAll('[data-cash-flow-share=costShare]').length"), 2);
    assert.equal(await evaluate('window.__cash.puts.length'), 1);
    await setField(input(2, 'revenueShare'), '100');
    assert(!await evaluate(matching('Сохранить распределение', scope)));
    await confirm();
    await save();
    await waitFor(`${element('[data-cash-flow-allocation=configured]')} && window.__cash.puts.length===2`);
    const request = await evaluate('window.__cash.puts[1]');
    assert.equal(request.expectedAllocationRevision, nextRevision);
    assert.equal(request.expectedDurationYears, 2);
    assert.equal(request.confirmReconfiguration, true);
    assert.equal(request.periods[0].costShare, 61);
  });

  await test('cash-flow mock: unsupported duration allocates no rows while main results stay accessible', async () => {
    await scenario('unsupported');
    await waitFor(cashText('от 1 до 100 лет'));
    await waitFor(`${element('[data-result=totalCosts]')}?.textContent==='150 000 000 ₽'`);
    assert.equal(await evaluate('document.querySelectorAll("[data-cash-flow-share]").length'), 0);
    assert(!await evaluate(element(chartRoot)));
    assert.equal(await evaluate('window.__cash.puts.length'), 0);
  });

  await test('cash-flow mock: a revision conflict requires explicit review before a new PUT', async () => {
    await scenario('revision');
    await setField(input(1, 'costShare'), '62');
    await setField(input(2, 'costShare'), '38');
    await save();
    await waitFor(cashText('На сервере уже сохранена другая ревизия распределения'));
    assert(await evaluate(`${element('[data-cash-flow-preview=draft]')}.innerText.includes('62')`));
    assert(await evaluate(`${element('[data-cash-flow-preview=saved]')}.innerText.includes('63')`));
    assert.equal(await evaluate('window.__cash.puts.length'), 1);
    await click('Продолжить с моим черновиком', scope);
    await waitFor(valueOf(1, 'costShare', '62'));
    assert.equal(await evaluate('window.__cash.puts.length'), 1);
    await save();
    await waitFor("window.__cash.puts.length===2 && !document.querySelector('[aria-labelledby=\"cash-flow-title\"][aria-busy=true]')");
    assert.equal(await evaluate('window.__cash.puts[1].expectedAllocationRevision'), nextRevision);
  });

  await test('cash-flow mock: GET/PUT network failures keep the draft and never retry a write', async () => {
    await scenario('network');
    await waitFor(cashText('Не удалось связаться с сервером'));
    await click('Обновить потоки', scope);
    await setField(input(1, 'costShare'), '66');
    await setField(input(2, 'costShare'), '34');
    await save();
    await waitFor(cashText('Исход запроса не подтверждён'));
    assert.equal(await evaluate('window.__cash.puts.length'), 1);
    assert(await evaluate(`${element('[data-cash-flow-preview=draft]')}.innerText.includes('66')`));
    await click('Продолжить с моим черновиком', scope);
    await waitFor(valueOf(1, 'costShare', '66'));
    assert.equal(await evaluate('window.__cash.puts.length'), 1);
    await clickText('К финансовым параметрам');
    await waitFor("document.querySelector('h1')?.textContent==='Финансовые параметры'");
  });

  await test('cash-flow mock: validation error retains the input and identifies the field', async () => {
    await scenario('validation');
    await setField(input(1, 'costShare'), '65');
    await setField(input(2, 'costShare'), '35');
    await save();
    await waitFor(cashText('Проверьте тестовую долю.'));
    assert(await evaluate(valueOf(1, 'costShare', '65')));
    assert(await evaluate(`${element(input(1, 'costShare'))}.getAttribute('aria-invalid')==='true'`));
    await clickText('К финансовым параметрам');
    await waitFor("document.querySelector('h1')?.textContent==='Финансовые параметры'");
  });

  await test('cash-flow mock: late response from previous model cannot replace the selected allocation', async () => {
    await scenario('slow');
    await waitFor(cashText('Загрузка денежных потоков'));
    await waitFor(`window.__cash.gets.includes(${JSON.stringify(first)})`);
    await loadModel(second, '15000000,00');
    await waitFor(valueOf(1, 'costShare', '100'));
    await new Promise(resolve => setTimeout(resolve, 750));
    assert(await evaluate(valueOf(1, 'costShare', '100')));
    assert.equal(await evaluate("document.querySelectorAll('[data-cash-flow-share=costShare]').length"), 2);
    assert(!await evaluate(element(chartRoot)));
  });

  await test('cash-flow mock: cancelling navigation preserves dirty shares and model context', async () => {
    await scenario('current');
    await setField(input(1, 'costShare'), '-0,1');
    await waitFor(cashText('Введите неотрицательное число'));
    assert(!await evaluate(matching('Сохранить распределение', scope)));
    assert(!await evaluate(element('[data-cash-flow-results]')));
    assert(!await evaluate(element(chartRoot)));
    answerDialogs(false);
    const before = dialogs.length;
    await clickText('Исходные данные');
    assert(await evaluate(valueOf(1, 'costShare', '-0,1')));
    assert.equal(dialogs.length, before + 1);
    assert(await evaluate("document.querySelector('h1')?.textContent==='Результаты расчёта'"));
    answerDialogs(true);
    await clickText('Исходные данные');
    await waitFor("document.querySelector('h1')?.textContent==='Исходные данные'");
  });

  for (const [mode, net, cumulative] of [['large', '-999 999 999 999 999 999,99 ₽', '-999 999 999 999 999 999,98 ₽'],
    ['zero', '0 ₽', '0 ₽']]) await test(`cash-flow mock: ${mode} values and cumulative total render exactly`, async () => {
    await scenario(mode);
    await waitFor(cell(1, 'netCashFlow', net));
    assert(await evaluate(cell(3, 'cumulativeCashFlow', cumulative)));
    assert(await evaluate(chartValue('netCashFlow', net)));
    assert(await evaluate(`${element('[data-cash-flow-results] tfoot [data-cash-flow-value=cumulativeCashFlow]')}.textContent.trim()===${JSON.stringify(cumulative)}`));
  });

  await test('cash-flow chart mock: legend, keyboard-selected year and tapped SVG period show exact values', async () => {
    await scenario('current');
    await waitFor(chartValue('netCashFlow', '-90 000 000 ₽'));
    assert(await evaluate(`${element('[data-chart-unit]')}.textContent.includes('млн ₽')`));
    assert.equal(await evaluate('document.querySelectorAll("[data-chart-zero]").length'), 1);
    await click('Затраты', chartRoot);
    assert.equal(await evaluate('document.querySelectorAll("[data-chart-series=periodCosts]").length'), 0);
    assert(await evaluate(chartValue('periodCosts', '90 000 000 ₽')));
    await click('Затраты', chartRoot);
    assert.equal(await evaluate('document.querySelectorAll("[data-chart-series=periodCosts]").length'), 3);

    await evaluate(`${element(`${chartRoot} select`)}.focus()`);
    for (const type of ['keyDown', 'keyUp'])
      await cdp('Input.dispatchKeyEvent', { type, key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await waitFor(chartValue('cumulativeCashFlow', '-100 000 000 ₽'));

    const target = element('[data-chart-target="3"]');
    await evaluate(`${target}.scrollIntoView({block:'center'})`);
    const point = await evaluate(`(() => {const box=${target}.getBoundingClientRect();return {x:Math.floor(box.left+box.width/2),y:Math.floor(box.top+box.height/2)};})()`);
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
    try {
      await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await waitFor(chartValue('netCashFlow', '+200 000 000 ₽'));
    } finally { await cdp('Emulation.setTouchEmulationEnabled', { enabled: false }); }
  });

  await test('cash-flow chart mock: one year with a one-kopeck loss stays visible in rubles', async () => {
    await scenario('one');
    await waitFor(chartValue('netCashFlow', '-0,01 ₽'));
    assert.equal(await evaluate('document.querySelectorAll("[data-chart-period]").length'), 1);
    assert(await evaluate(`${element('[data-chart-unit]')}.textContent.trim()==='Шкала · ₽'`));
    assert.equal(await evaluate('document.querySelectorAll("[data-chart-series=cumulativeCashFlow] circle").length'), 1);
  });

  await test('cash-flow chart mock: 100 years remain plotted and selecting the last year scrolls only the plot', async () => {
    await scenario('long');
    await waitFor(element(chartRoot));
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
    assert.equal(await evaluate('document.querySelectorAll("[data-chart-period]").length'), 100);
    assert(await evaluate('document.querySelectorAll("[data-chart-year-label]").length < 30'));
    assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await selectChartYear(100);
    await waitFor(`${element('[data-chart-exact-year="100"]')}`);
    assert(await evaluate(`${element('[data-cash-flow-plot]')}.scrollLeft > 0 && window.scrollX === 0`));
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  });

  if (mock) await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: mock });
  await test('cash-flow PostgreSQL: control lifecycle, reopening, stale state, reconfirmation and 390/768/1440 layouts', async () => {
    const fixturePaths = variants.flatMap(variant => [`/api/concepts/${variant.id}`, `/api/concepts/${variant.id}/financial-models`]);
    const snapshot = () => Promise.all(fixturePaths.map(async path => (await fetch(url + path)).text()));
    const before = await snapshot();
    await load('real');
    await waitFor(`document.getElementById('concept-select')?.value===${JSON.stringify(variants[0].id)}`);
    await clickText('Финансовые параметры');
    await click('Создать модель');
    const fields = { constructionResidentialAreaOverride: '1000', constructionCommercialAreaOverride: '200',
      residentialConstructionCost: '100000', commercialConstructionCost: '80000', parkingCost: '500000',
      residentialSalePrice: '200000', commercialSalePrice: '150000', parkingSalePrice: '1000000', landCost: '14000000',
      additionalCosts: '10000000', projectDuration: '3' };
    for (const [field, value] of Object.entries(fields)) await setField(`[name="${field}"]`, value);
    await click('Сохранить');
    await loaded();
    const id = await evaluate("document.getElementById('financial-model-select').value");
    assert(ownedModels.has(id), 'Real writes must use the temporary model created by this browser');
    await clickText('Результаты расчёта');
    await click('Рассчитать');
    await waitFor("document.querySelector('[data-result=totalCosts]')?.textContent==='150 000 000 ₽' && document.querySelector('[data-result=totalRevenue]')?.textContent==='250 000 000 ₽'");
    await setShares(['60', '40', '0'], ['0', '20', '80']);
    await save();
    await calculate();
    await waitFor(cell(3, 'cumulativeCashFlow', '+100 000 000 ₽'));
    assert(await evaluate(chartValue('netCashFlow', '-90 000 000 ₽')));
    for (const [year, net, cumulative] of [[1, '-90 000 000 ₽', '-90 000 000 ₽'],
      [2, '-10 000 000 ₽', '-100 000 000 ₽'], [3, '+200 000 000 ₽', '+100 000 000 ₽']]) {
      assert(await evaluate(cell(year, 'netCashFlow', net)));
      assert(await evaluate(cell(year, 'cumulativeCashFlow', cumulative)));
      await selectChartYear(year);
      await waitFor(element(`[data-chart-exact-year="${year}"]`));
      for (const field of ['periodCosts', 'periodRevenue', 'netCashFlow', 'cumulativeCashFlow']) {
        const tableValue = await evaluate(`${element(`[data-cash-flow-year="${year}"] [data-cash-flow-value="${field}"]`)}.textContent.trim()`);
        assert(await evaluate(chartValue(field, tableValue)));
      }
    }
    await selectChartYear(1);
    await waitFor(element('[data-chart-exact-year="1"]'));
    for (const width of [390, 768, 1440]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1100, deviceScaleFactor: 1, mobile: width === 390 });
      await evaluate(`${element('#cash-flow-title')}.scrollIntoView({block:'start'})`);
      assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
      assert(await evaluate(`(() => {const table=${element('[data-cash-flow-results]')}.parentElement; const box=table.getBoundingClientRect();return box.left >= 0 && box.right <= innerWidth && table.clientWidth > 0;})()`));
      writeFileSync(resolve(cache, `cash-flow-${width}.png`), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      if (width === 390) {
        const table = `${element('[data-cash-flow-results]')}.parentElement`;
        assert(await evaluate(`(() => {const area=${table};area.scrollLeft=area.scrollWidth;const year=area.querySelector('tbody th');return area.scrollLeft > 0 && Math.abs(year.getBoundingClientRect().left-area.getBoundingClientRect().left) <= 2;})()`));
        await cdp('Page.captureScreenshot', { format: 'png' }).then(screenshot =>
          writeFileSync(resolve(cache, 'cash-flow-390-scrolled.png'), Buffer.from(screenshot.data, 'base64')));
      }
      await evaluate(`${element(chartRoot)}.scrollIntoView({block:'center'})`);
      assert(await evaluate(`(() => {const box=${element('[data-cash-flow-plot]')}.getBoundingClientRect();return box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;})()`));
      const clip = await evaluate(`(() => {const box=${element(chartRoot)}.getBoundingClientRect();return {
        x:0,y:Math.max(0,Math.floor(scrollY+box.top-12)),width:innerWidth,height:Math.ceil(box.height+24),scale:1};})()`);
      const screenshot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
      writeFileSync(resolve(cache, `cash-flow-chart-${width}.png`), Buffer.from(screenshot.data, 'base64'));
    }
    await cdp('Page.reload');
    await waitFor(`document.getElementById('concept-select')?.value===${JSON.stringify(variants[0].id)}`);
    await loadModel(id);
    await waitFor(cell(1, 'netCashFlow', '-90 000 000 ₽'));
    assert(await evaluate(chartValue('cumulativeCashFlow', '-90 000 000 ₽')));
    await setShares(['50', '50', '0'], ['0', '20', '80']);
    assert(!await evaluate(element('[data-cash-flow-results]')));
    await save();
    await calculate();
    await waitFor(cell(1, 'netCashFlow', '-75 000 000 ₽'));
    assert(await evaluate(chartValue('netCashFlow', '-75 000 000 ₽')));
    await clickText('К финансовым параметрам');
    await setField('[name="residentialSalePrice"]', '210000');
    await click('Сохранить');
    await loaded();
    await clickText('Результаты расчёта');
    await waitFor(cashText('Основной финансовый расчёт устарел'));
    assert(!await evaluate(element('[data-cash-flow-results]')));
    assert(!await evaluate(element(chartRoot)));
    await click('Пересчитать');
    await click('Пересчитать денежные потоки', scope);
    await waitFor(cell(3, 'cumulativeCashFlow', '+110 000 000 ₽'));
    await clickText('К финансовым параметрам');
    await setField('[name="projectDuration"]', '2');
    await click('Сохранить');
    await loaded();
    await clickText('Результаты расчёта');
    await waitFor(cashText('Распределение требует повторного подтверждения'));
    assert(await evaluate(cashText('Годы, которые будут удалены при сохранении: 3')));
    await setField(input(2, 'revenueShare'), '100');
    assert(!await evaluate(matching('Сохранить распределение', scope)));
    await confirm();
    await save();
    await waitFor(element('[data-cash-flow-allocation=configured]'));
    const persisted = await (await fetch(`${url}/api/financial-models/${id}/cash-flows`)).json();
    assert.equal(persisted.configuredDuration, 2);
    assert.deepEqual(persisted.periods.map(row => row.periodNumber), [1, 2]);
    await clickText('К финансовым параметрам');
    await click('Удалить модель');
    await waitFor("document.body.innerText.includes('Финансовая модель удалена')");
    assert.equal((await fetch(`${url}/api/financial-models/${id}/cash-flows`)).status, 404);
    assert.deepEqual(await snapshot(), before);
  });
}

function mockCashFlows({ mode, first, second, firstRevision, nextRevision, concept }) {
  const original = window.fetch.bind(window);
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rows = [[1, 60, 0], [2, 40, 20], [3, 0, 80]].map(([periodNumber, costShare, revenueShare]) => ({ periodNumber, costShare, revenueShare }));
  const annual = [[1, 90000000, 0, -90000000, -90000000], [2, 60000000, 50000000, -10000000, -100000000],
    [3, 0, 200000000, 200000000, 100000000]].map(([periodNumber, periodCosts, periodRevenue, netCashFlow, cumulativeCashFlow]) =>
    ({ periodNumber, periodCosts, periodRevenue, netCashFlow, cumulativeCashFlow }));
  const empty = (modelId, projectDuration) => ({ modelId, projectDuration, maxPeriods: 100, allocationState: 'not_configured',
    allocationRevision: null, configuredDuration: null, periods: [], financialCalculationState: 'not_calculated',
    missingInputs: [], resultState: 'not_calculated', result: null, restrictionCode: null });
  const projectDuration = mode === 'unsupported' ? 1000 : mode === 'long' ? 100 : mode === 'one' ? 1 : 3;
  const firstModel = { id: first, conceptVariantId: concept, projectDuration,
    residentialConstructionCost: 100000, commercialConstructionCost: 80000, parkingCost: 500000,
    residentialSalePrice: 200000, commercialSalePrice: 150000, parkingSalePrice: 1000000,
    landCost: 14000000, additionalCosts: 10000000, constructionResidentialAreaOverride: 1000,
    constructionCommercialAreaOverride: 200, totalCosts: null, totalRevenue: null, profit: null, roi: null, salesProfitability: null };
  const models = [firstModel, { ...firstModel, id: second, projectDuration: 2, landCost: 15000000 }];
  const financial = { status: 'complete', costs: { residential: 100000000, commercial: 16000000, parking: 10000000, land: 14000000, additional: 10000000 },
    revenue: { residential: 200000000, commercial: 30000000, parking: 20000000 }, totalCosts: 150000000, totalRevenue: 250000000,
    profit: 100000000, roi: 66.6667, salesProfitability: 40, missingInputs: [], errors: [], persistenceIssues: [], canPersistToCurrentSchema: true };
  let state = empty(first, firstModel.projectDuration);
  const secondData = { ...empty(second, 2), allocationState: 'configured', allocationRevision: nextRevision, configuredDuration: 2,
    periods: [{ periodNumber: 1, costShare: 100, revenueShare: 0 }, { periodNumber: 2, costShare: 0, revenueShare: 100 }] };
  const log = window.__cash = { gets: [], puts: [], posts: [] };
  if (mode === 'unsupported') Object.assign(state, { allocationState: 'unsupported_duration', restrictionCode: 'unsupported_duration', financialCalculationState: 'current' });
  else if (mode !== 'blank') Object.assign(state, { allocationState: 'configured', allocationRevision: firstRevision,
    configuredDuration: 3, periods: rows, financialCalculationState: 'current', resultState: 'current', result: { periods: annual } });
  if (mode === 'one' || mode === 'long') {
    Object.assign(state, { configuredDuration: projectDuration,
      periods: Array.from({ length: projectDuration }, (_, index) => ({ periodNumber: index + 1, costShare: 100 / projectDuration, revenueShare: 100 / projectDuration })),
      result: { periods: Array.from({ length: projectDuration }, (_, index) => ({ periodNumber: index + 1,
        periodCosts: mode === 'one' ? 0.01 : 1, periodRevenue: 0, netCashFlow: mode === 'one' ? -0.01 : -1,
        cumulativeCashFlow: mode === 'one' ? -0.01 : -index - 1 })) } });
  }

  window.fetch = async (input, options = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
    if (path === `/api/concepts/${concept}/financial-models`) return Response.json(models);
    const match = /^\/api\/financial-models\/([^/]+)(?:\/(calculate|calculation|cash-flows(?:\/calculate)?))?$/.exec(path);
    if (!match || !models.some(model => model.id === match[1])) return original(input, options);
    const [, id, action] = match;
    if (!action) return Response.json(models.find(model => model.id === id));
    if (action === 'calculate') state.financialCalculationState = 'current';
    if (['calculate', 'calculation'].includes(action)) {
      const current = id === first && state.financialCalculationState === 'current';
      return Response.json({ state: current ? 'current' : 'not_calculated', isCurrent: current, result: current ? financial : null });
    }
    if (options.method === 'GET') {
      log.gets.push(id);
      if (id === second) return Response.json(secondData);
      if (mode === 'slow') await delay(550); // Intentionally ignores cancellation.
      if (mode === 'network' && log.gets.length === 1) throw new TypeError('OFFLINE');
      if (mode === 'large' || mode === 'zero') {
        const allZero = annual.map(row => ({ ...row, periodCosts: 0, periodRevenue: 0, netCashFlow: 0, cumulativeCashFlow: 0 }));
        if (mode === 'large') {
          Object.assign(allZero[0], { periodCosts: 'MAX', netCashFlow: 'NEGMAX', cumulativeCashFlow: 'NEGMAX' });
          Object.assign(allZero[2], { periodRevenue: 0.01, netCashFlow: 0.01, cumulativeCashFlow: 'FINAL' });
          allZero[1].cumulativeCashFlow = 'NEGMAX';
        }
        return new Response(JSON.stringify({ ...state, result: { periods: allZero } }).replaceAll('"MAX"', '999999999999999999.99')
          .replaceAll('"NEGMAX"', '-999999999999999999.99').replace('"FINAL"', '-999999999999999999.98'), { headers: { 'content-type': 'application/json' } });
      }
      return Response.json(state);
    }
    if (options.method === 'PUT') {
      const request = JSON.parse(options.body);
      log.puts.push(request);
      await delay(80);
      if (mode === 'validation') return Response.json({ errors: { 'periods[0].costShare': ['Проверьте тестовую долю.'] } }, { status: 400 });
      if (mode === 'network' && log.puts.length === 1) throw new TypeError('OFFLINE');
      if (mode === 'conflict' && log.puts.length === 1) {
        state = { ...state, projectDuration: 2, allocationRevision: nextRevision, allocationState: 'reconfiguration_required',
          financialCalculationState: 'stale', resultState: 'stale', result: null };
        return Response.json({ code: 'duration_conflict' }, { status: 409 });
      }
      if (mode === 'revision' && log.puts.length === 1) {
        state = { ...state, allocationRevision: nextRevision, resultState: 'not_calculated', result: null,
          periods: [{ ...rows[0], costShare: 63 }, { ...rows[1], costShare: 37 }, rows[2]] };
        return Response.json({ code: 'allocation_revision_conflict' }, { status: 409 });
      }
      if (JSON.stringify(request.periods) !== JSON.stringify(state.periods) || request.confirmReconfiguration)
        state = { ...state, allocationState: 'configured', allocationRevision: nextRevision, configuredDuration: state.projectDuration,
          periods: request.periods, resultState: 'not_calculated', result: null };
      return Response.json(state);
    }
    log.posts.push(JSON.parse(options.body));
    state = { ...state, resultState: 'current', result: { periods: annual } };
    return Response.json(state);
  };
}
