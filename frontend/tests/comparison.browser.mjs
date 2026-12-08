import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const uuid = value => 'a18d9b8a-3d42-4b92-b7e0-' + String(value).padStart(12, '0');
const project2 = uuid(800);
const concepts = Array.from({ length: 21 }, (_, i) => uuid(801 + i));
const models = Array.from({ length: 21 }, (_, i) => uuid(901 + i));
const alternate = uuid(950);
const criteria = ['totalCosts', 'totalRevenue', 'profit', 'roi', 'salesProfitability'];

function controls(h) {
  const { evaluate, waitFor, select, clickText } = h;
  const contains = text => `document.body.innerText.includes(${JSON.stringify(text)})`;
  const nav = text => evaluate(`Array.from(document.querySelectorAll('nav button')).find(b => b.textContent.includes(${JSON.stringify(text)})).click()`);
  const allowed = text => `Array.from(document.querySelectorAll('button')).some(b => !b.disabled && b.textContent === ${JSON.stringify(text)})`;
  const table = 'document.querySelector(".comparison-table table")';
  const winners = () => evaluate(`Array.from(document.querySelectorAll('[data-winner]')).map(td => [td.closest('tr').dataset.comparisonMetric, td.cellIndex])`);
  const row = criterion => evaluate(`Array.from(document.querySelectorAll('[data-comparison-metric="${criterion}"] td')).map(td => td.firstElementChild.textContent)`);
  async function add(id, modelId) {
    await waitFor(`Array.from(document.querySelector('#comparison-candidate')?.options ?? []).some(o => o.value === '${id}')`);
    await select('comparison-candidate', id);
    await clickText('Добавить концепцию');
    if (modelId) {
      await waitFor(`Array.from(document.getElementById('comparison-model-${id}')?.options ?? []).some(o => o.value === '${modelId}')`);
      await select('comparison-model-' + id, modelId);
    }
  }
  async function compare(criterion) {
    if (criterion) {
      await waitFor(`document.querySelector('#comparison-criterion')`);
      await select('comparison-criterion', criterion);
    }
    await waitFor(`document.querySelector('#comparison-submit:enabled')`);
    await evaluate(`document.querySelector('#comparison-submit').click()`);
  }
  return { contains, nav, allowed, table, winners, row, add, compare };
}

export async function runComparisonMockChecks(h) {
  const { cdp, evaluate, waitFor, test, select, clickText, load, project, variants } = h;
  const { contains, nav, table, winners, row, add, compare } = controls(h);
  let injection;
  async function setup(initialMode = 'default') {
    if (injection) await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: injection });
    const fixture = { project, detail: variants[0], project2, concepts, models, alternate, initialMode };
    injection = (await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${mockComparison.toString()})(${JSON.stringify(fixture)});` })).identifier;
    await load('real');
    await nav('Сравнение концепций');
    await waitFor(contains('Выберите проект'));
    await select('comparison-project', project.id);
  }
  async function pair() {
    await add(concepts[0], alternate);
    await add(concepts[1], models[1]);
  }
  try {
    await test('comparison mock: projects, concepts, multiple models, no duplicate and missing model creation path', async () => {
      await setup();
      await waitFor(`document.querySelector('#comparison-project').options.length === 3`);
      await add(concepts[0], alternate);
      assert.equal(await evaluate(`document.getElementById('comparison-model-${concepts[0]}').options.length`), 3);
      assert.equal(await evaluate(`Array.from(document.querySelector('#comparison-candidate').options).filter(o => o.value === '${concepts[0]}').length`), 0);
      await add(concepts[1], models[1]);
      await add(concepts[2]);
      await waitFor(contains('У концепции нет финансовых моделей'));
      await clickText('Перейти к финансовым параметрам');
      await waitFor(contains('У этой концепции ещё нет финансовых моделей'));
      await nav('Сравнение концепций');
      await waitFor(contains('У концепции нет финансовых моделей'));
      await evaluate(`document.querySelector('[aria-label="Удалить из сравнения: Концепция 3"]').click()`);
      await compare();
      await waitFor(table);
      assert.deepEqual(await evaluate('window.__comparison.requests'), [{ projectId: project.id, modelIds: [alternate, models[1]], criterion: 'profit' }]);
      await add(concepts[3], models[3]);
      assert.equal(await evaluate(`Boolean(${table})`), false);
      await compare();
      await waitFor(`${table}?.tHead.rows[0].cells.length === 4`);
      for (const width of [390, 768, 1440]) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
        assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
      }
      await select('comparison-model-' + concepts[0], models[0]);
      assert.equal(await evaluate(`Boolean(${table})`), false);
      await compare();
      await waitFor(table);
      assert.deepEqual(await evaluate('window.__comparison.requests.at(-1).modelIds'), [models[0], models[1], models[3]]);
      await nav('Исходные данные');
      assert.equal(await evaluate('document.querySelector("#concept-select").value'), concepts[2]);
    });

    await test('comparison mock: loading and retry for concept and model directories', async () => {
      await setup('concept-error');
      await waitFor(contains('Загрузка концепций'));
      await waitFor('Boolean(window.__comparison.releaseConcepts)');
      await evaluate('window.__comparison.releaseConcepts()');
      await waitFor(contains('Повторить загрузку концепций'));
      await evaluate('window.__comparison.mode = "model-error"');
      await clickText('Повторить загрузку концепций');
      await add(concepts[1]);
      await waitFor(contains('Загрузка финансовых моделей'));
      await waitFor('Boolean(window.__comparison.releaseModels)');
      await evaluate('window.__comparison.releaseModels()');
      await waitFor(contains('Повторить загрузку моделей'));
      await evaluate('window.__comparison.mode = "default"');
      await clickText('Повторить загрузку моделей');
      await waitFor(`document.getElementById('comparison-model-${concepts[1]}')?.options.length === 2`);
    });

    await test('comparison mock: exact decimals, zero, signed loss, five criteria and all returned winners', async () => {
      await setup(); await pair();
      for (const [criterion, expected] of [['totalCosts', [1]], ['totalRevenue', [2]], ['profit', [2]], ['roi', [2]], ['salesProfitability', [1, 2]]]) {
        await compare(criterion);
        await waitFor(table);
        assert.deepEqual(await winners(), expected.map(index => [criterion, index]));
        assert.equal(await evaluate('window.__comparison.requests.at(-1).criterion'), criterion);
      }
      assert.deepEqual(await row('totalCosts'), ['999 999 999 999 999 999,98 ₽', '999 999 999 999 999 999,99 ₽']);
      assert.deepEqual(await row('profit'), ['-0,01 ₽', '0 ₽']);
      assert.deepEqual(await row('roi'), ['66,67%', '66,67%']);
      assert.deepEqual(await row('totalRevenue'), ['0 ₽', '300 000 000 ₽']);
      await compare('roi'); await waitFor(table);
      await evaluate(`document.querySelector('#comparison-results-title').parentElement.querySelector('input').click()`);
      assert.deepEqual(await row('roi'), ['66,6667%', '66,6668%']);
      assert.deepEqual(await winners(), [['roi', 2]]);
    });

    await test('comparison mock: current null, stale, not calculated and no winner when only one value exists', async () => {
      await setup(); await pair(); await add(concepts[3], models[3]);
      await evaluate('window.__comparison.mode = "insufficient"');
      await compare();
      await waitFor(contains('Недостаточно сопоставимых данных'));
      assert(await evaluate(contains('Расчёт устарел')));
      assert(await evaluate(contains('Расчёт отсутствует')));
      assert(await evaluate(contains('1 из 3 моделей')));
      assert.deepEqual(await row('roi'), ['Не рассчитывается', '—', '—']);
      assert.deepEqual(await winners(), []);
      assert(await evaluate('window.__apiRequests.every(r => !r.path.endsWith("/calculate"))'));
    });

    await test('comparison mock: validates errors, retries network and refreshes lists after deleting selected model', async () => {
      await setup(); await pair();
      await evaluate('window.__comparison.mode = "network"');
      await compare(); await waitFor(contains('Не удалось связаться с сервером'));
      await evaluate('window.__comparison.mode = "invalid"');
      await compare(); await waitFor(contains('Одна модель на концепцию.'));
      await evaluate('window.__comparison.mode = "deleted"');
      await compare(); await waitFor(contains('Ранее выбранная модель больше недоступна'));
      assert.equal(await evaluate(`Boolean(${table})`), false);
      assert.equal(await evaluate('window.__comparison.requests.length'), 3);
      await select('comparison-model-' + concepts[0], models[0]);
      await compare(); await waitFor(table);
      assert.equal(await evaluate('window.__comparison.requests.length'), 4);
    });

    await test('comparison mock: late response cannot overwrite new criterion, participants or project', async () => {
      await setup(); await pair();
      await evaluate('window.__comparison.mode = "delay"');
      await compare('totalCosts'); await waitFor('Boolean(window.__comparison.release)');
      await evaluate('window.__comparison.mode = "default"');
      await compare('profit'); await waitFor(table);
      await evaluate('window.__comparison.release()'); await waitFor('window.__comparison.delivered === 1');
      assert.deepEqual(await winners(), [['profit', 2]]);
      await evaluate('window.__comparison.mode = "delay"; window.__comparison.release = null');
      await compare(); await waitFor('Boolean(window.__comparison.release)');
      await select('comparison-model-' + concepts[0], models[0]);
      await select('comparison-project', project2);
      await waitFor(contains('В проекте меньше двух концепций'));
      await evaluate('window.__comparison.release()'); await waitFor('window.__comparison.delivered === 2');
      assert.equal(await evaluate(`Boolean(${table})`), false);
      assert.equal(await evaluate(`document.querySelectorAll('[id^="comparison-model-"]').length`), 0);
    });

    await test('comparison mock: 20-model limit, local scroll and keyboard access at 390, 768 and 1440 px', async () => {
      await setup();
      const selected = concepts.filter((_, i) => i !== 2);
      for (const id of selected) await add(id, models[concepts.indexOf(id)]);
      assert(await evaluate(`document.querySelector('#comparison-candidate').disabled`));
      assert(await evaluate(contains('20 из 20 участников')));
      await compare();
      await waitFor(`${table}?.tHead.rows[0].cells.length === 21`);
      assert.equal(await evaluate('window.__comparison.requests.at(-1).modelIds.length'), 20);
      for (const width of [390, 768, 1440]) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
        assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
        const scroll = `document.querySelector('.comparison-table')`;
        assert(await evaluate(`${scroll}.scrollWidth > ${scroll}.clientWidth`));
        assert.equal(await evaluate(`getComputedStyle(${table}.tBodies[0].rows[0].cells[0]).position`), 'sticky');
      }
      await evaluate(`document.querySelector('#comparison-criterion').focus()`);
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      assert.equal(await evaluate('document.activeElement?.textContent'), 'Обновить сравнение');
      await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
      await waitFor('window.__comparison.requests.length === 2');
    });
  } finally {
    if (injection) await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: injection });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  }
}

function mockComparison({ project, detail, project2, concepts, models, alternate, initialMode }) {
  const original = window.fetch.bind(window);
  const state = window.__comparison = { requests: [], mode: initialMode, delivered: 0 };
  const concept = (id, index, projectId = project.id) => ({ ...detail, id, projectId, name: 'Концепция ' + (index + 1) });
  const entries = concepts.map((id, i) => concept(id, i));
  const makeModel = (id, conceptVariantId) => ({ id, conceptVariantId, residentialConstructionCost: 0, commercialConstructionCost: 0,
    parkingCost: 0, residentialSalePrice: 0, commercialSalePrice: 0, parkingSalePrice: 0, landCost: 0, additionalCosts: 0,
    projectDuration: 3, constructionResidentialAreaOverride: null, constructionCommercialAreaOverride: null,
    totalCosts: null, totalRevenue: null, profit: null, roi: null, salesProfitability: null });
  window.fetch = async (input, options = {}) => {
    const path = new URL(input, location.href).pathname;
    if (path === '/api/projects') return Response.json([project, { ...project, id: project2, name: 'Другой проект' }]);
    if (path === `/api/projects/${project.id}/variants`) {
      if (state.mode === 'concept-error') {
        state.conceptGate ??= new Promise(resolve => { state.releaseConcepts = resolve; });
        await state.conceptGate;
        return Response.json({}, { status: 500 });
      }
      return Response.json(entries);
    }
    if (path === `/api/projects/${project2}/variants`) return Response.json([concept(project2, 0, project2)]);
    const list = path.match(/^\/api\/concepts\/([^/]+)\/financial-models$/);
    if (list) {
      const index = concepts.indexOf(list[1]);
      if (index === 1 && state.mode === 'model-error') {
        await new Promise(resolve => { state.releaseModels = resolve; });
        return Response.json({}, { status: 500 });
      }
      if (index < 0 || index === 2) return Response.json([]);
      return Response.json([makeModel(models[index], list[1]), ...(index === 0 && state.mode !== 'deleted' ? [makeModel(alternate, list[1])] : [])]);
    }
    if (path.startsWith('/api/concepts/')) {
      const concept = entries.find(item => path.endsWith(item.id));
      return Response.json({ ...concept, constructionResidentialArea: null, constructionCommercialArea: null,
        socialAreas: null, residentsCount: null, buildingsCount: null, maxFloors: null, preschoolPlaces: null, schoolPlaces: null });
    }
    if (path !== '/api/financial-models/compare') return original(input, options);
    const request = JSON.parse(options.body);
    state.requests.push(request);
    const mode = state.mode;
    if (mode === 'network') throw new TypeError('PRIVATE_NETWORK_DETAIL');
    if (mode === 'invalid') return Response.json({ errors: { modelIds: ['Одна модель на концепцию.'] } }, { status: 400 });
    if (mode === 'deleted' && request.modelIds.includes(alternate)) return Response.json({}, { status: 404 });
    if (mode === 'delay') {
      await new Promise(resolve => { state.release = resolve; }); // Ignore AbortSignal on purpose.
      state.delivered++;
    }
    const items = request.modelIds.map((modelId, i) => {
      const conceptIndex = modelId === alternate ? 0 : models.indexOf(modelId);
      const calculationState = mode === 'insufficient' && i ? (i === 1 ? 'stale' : 'not_calculated') : 'current';
      return { conceptId: concepts[conceptIndex], conceptName: entries[conceptIndex].name, modelId, calculationState,
        metrics: calculationState === 'current' ? { totalCosts: i === 0 ? '@C0@' : i === 1 ? '@C1@' : 0,
          totalRevenue: i ? 300000000 : 0, profit: i ? 0 : -0.01, roi: mode === 'insufficient' ? null : i ? 66.6668 : 66.6667, salesProfitability: 40 } : null };
    });
    const { criterion } = request;
    const winnerIndexes = mode === 'insufficient' ? [] : criterion === 'totalCosts' ? [0] : criterion === 'salesProfitability' ? [0, 1] : [1];
    const raw = JSON.stringify({ projectId: request.projectId, criterion, direction: criterion === 'totalCosts' ? 'minimize' : 'maximize',
      state: mode === 'insufficient' ? 'insufficient_comparable_data' : 'ready', comparableCount: mode === 'insufficient' ? 1 : items.length,
      bestValue: winnerIndexes.length ? items[winnerIndexes[0]].metrics[criterion] : null,
      winnerModelIds: winnerIndexes.map(index => items[index].modelId), items })
      .replaceAll('"@C0@"', '999999999999999999.98').replaceAll('"@C1@"', '999999999999999999.99');
    return new Response(raw, { headers: { 'content-type': 'application/json' } });
  };
}

export async function runComparisonRealChecks(h) {
  const { cdp, evaluate, waitFor, test, select, clickText, load, variants, url, ownedModels, cache } = h;
  const { contains, nav, allowed, table, winners, row, add, compare } = controls(h);
  assert.deepEqual(variants.map(variant => [variant.residentialArea, variant.commercialArea, variant.parkingSpaces]), [[1000, 200, 20], [1200, 240, 24]],
    'Run against the isolated comparison control fixture');
  const fields = { residentialConstructionCost: 100000, commercialConstructionCost: 80000, parkingCost: 500000,
    residentialSalePrice: 200000, commercialSalePrice: 150000, parkingSalePrice: 1000000, projectDuration: 3 };
  const ids = [];
  async function openModel(index) {
    await nav('Исходные данные');
    await select('concept-select', variants[index].id);
    await nav('Финансовые параметры');
    await waitFor(`Array.from(document.querySelector('#financial-model-select')?.options ?? []).some(o => o.value === '${ids[index]}')`);
    await select('financial-model-select', ids[index]);
    await waitFor(allowed('Сохранить'));
  }
  const fill = async (key, value) => evaluate(`(() => {
    const input = document.querySelector('[name="${key}"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  async function screenshot(name, width = 1440) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width === 390 });
    assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    const { cssContentSize } = await cdp('Page.getLayoutMetrics');
    const clip = ['profit', 'roi-tie', 'insufficient'].includes(name)
      ? await evaluate(`(() => {
        const { left, top, width, height } = document.querySelector('#comparison-results-title').closest('section').getBoundingClientRect();
        return { x: left + scrollX - 8, y: top + scrollY - 8, width: width + 16, height: height + 16, scale: 1 };
      })()`)
      : { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 };
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
    writeFileSync(resolve(cache, `comparison-${name}.png`), Buffer.from(data, 'base64'));
  }
  await test('comparison real PostgreSQL: select project and models, calculate through UI, confirm all five criteria and exact ties', async () => {
    const before = await Promise.all(variants.map(variant => fetch(`${url}/api/concepts/${variant.id}/financial-models`).then(r => r.json())));
    assert.deepEqual(before, [[], []], 'Browser fixture must start without financial models');
    for (const [i, variant] of variants.entries()) {
      const response = await fetch(url + '/api/financial-models', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...fields, conceptVariantId: variant.id,
          constructionResidentialAreaOverride: variant.residentialArea, constructionCommercialAreaOverride: variant.commercialArea,
          landCost: i ? 16800000 : 14000000, additionalCosts: i ? 12000000 : 10000000 }) });
      assert.equal(response.status, 201);
      const { id } = await response.json();
      ids.push(id);
      ownedModels.add(id);
    }
    await load('real');
    await waitFor(`document.querySelector('#project-select').value !== '' && document.querySelector('#concept-select').options.length === 3`);
    for (let i = 0; i < ids.length; i++) {
      await openModel(i);
      await nav('Результаты расчёта');
      await waitFor(contains('Расчёт ещё не выполнен'));
      await clickText('Рассчитать');
      await waitFor(contains('Расчёт актуален'));
    }
    await nav('Сравнение концепций');
    const projectId = variants[0].projectId;
    await select('comparison-project', '');
    await select('comparison-project', projectId);
    for (const [i, variant] of variants.entries()) await add(variant.id, ids[i]);
    for (const [criterion, expected] of criteria.map((key, i) => [key, [[1], [2], [2], [1, 2], [1, 2]][i]])) {
      await compare(criterion);
      await waitFor(table);
      assert.deepEqual(await winners(), expected.map(index => [criterion, index]));
      if (criterion === 'profit') {
        assert.deepEqual(await row('totalCosts'), ['150 000 000 ₽', '180 000 000 ₽']);
        assert.deepEqual(await row('totalRevenue'), ['250 000 000 ₽', '300 000 000 ₽']);
        assert.deepEqual(await row('profit'), ['100 000 000 ₽', '120 000 000 ₽']);
        assert.deepEqual(await row('roi'), ['66,67%', '66,67%']);
        assert.deepEqual(await row('salesProfitability'), ['40,00%', '40,00%']);
        for (const width of [390, 768, 1440]) await screenshot(String(width), width);
        await screenshot('profit');
      }
      if (criterion === 'roi') {
        await evaluate(`document.querySelector('#comparison-results-title').parentElement.querySelector('input').click()`);
        assert.deepEqual(await row('roi'), ['66,6667%', '66,6667%']);
        assert(await evaluate(contains('Равнозначные варианты по этому критерию')));
        await screenshot('roi-tie');
      }
    }
  });
  await test('comparison real PostgreSQL: edit model, compare stale, recalculate in results and compare fresh', async () => {
    await openModel(1);
    await fill('residentialSalePrice', '210000');
    await clickText('Сохранить');
    await waitFor(`${contains('Финансовая модель сохранена')} && ${allowed('Сохранить')}`);
    await nav('Сравнение концепций');
    await waitFor(allowed('Сравнить'));
    assert.equal(await evaluate(`Boolean(${table})`), false);
    await compare('profit');
    await waitFor(contains('Недостаточно сопоставимых данных'));
    assert(await evaluate(contains('Расчёт устарел')));
    assert.deepEqual(await row('profit'), ['100 000 000 ₽', '—']);
    assert.deepEqual(await winners(), []);
    await screenshot('insufficient');
    await clickText('Перейти к результатам расчёта');
    await waitFor(contains('Необходимо повторить расчёт'));
    await clickText('Пересчитать');
    await waitFor(contains('Расчёт актуален'));
    await nav('Сравнение концепций');
    await compare('profit'); await waitFor(table);
    assert.deepEqual(await row('profit'), ['100 000 000 ₽', '132 000 000 ₽']);
    assert.deepEqual(await winners(), [['profit', 2]]);
    await nav('Исходные данные');
    assert.equal(await evaluate(`document.querySelector('#concept-select').value`), variants[1].id);
  });
}
