import assert from 'node:assert/strict';

export async function runModelLifecycleChecks(h, fixture) {
  const { cdp, evaluate, waitFor, test, url, project, variants, ownedModels } = h;
  const { nav, click, open, create, fill, saved, ids, download, records, selectWhenReady, amount, flow } = fixture;
  const text = value => 'document.body.innerText.includes(' + JSON.stringify(value) + ')';
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const has = (lines, row) => assert(lines.includes(row), row);
  const modelPath = id => '/api/financial-models/' + id;
  const read = async path => {
    const response = await fetch(url + path);
    assert.equal(response.status, 200);
    return response.json();
  };
  const b = ids[1];
  let modelId;

  await test('validation real PostgreSQL: full create/reopen/calculate/flows/CSV/edit/recalculate/compare lifecycle', async () => {
    const snapshotB = () => Promise.all(['', '/calculation', '/cash-flows'].map(suffix => read(modelPath(b) + suffix)));
    const beforeB = await snapshotB();
    await nav(1, 'Исходные данные');
    await create(0, async () => {
      modelId = ids.at(-1);
      assert(ownedModels.has(modelId));
      await cdp('Page.reload');
      await waitFor(query('#concept-select'));
      await nav(2, 'Финансовые параметры');
      await selectWhenReady('financial-model-select', modelId);
      const expected = {
        constructionResidentialAreaOverride: '1000,00', constructionCommercialAreaOverride: '200,00',
        residentialConstructionCost: '100000,00', commercialConstructionCost: '80000,00', parkingCost: '500000,00',
        residentialSalePrice: '200000,00', commercialSalePrice: '150000,00', parkingSalePrice: '1000000,00',
        landCost: '14000000,00', additionalCosts: '10000000,00', projectDuration: '3'
      };
      for (const [field, value] of Object.entries(expected)) {
        const input = query('[name="' + field + '"]');
        await waitFor(input + '?.value === ' + JSON.stringify(value));
      }
      await nav(3, 'Результаты расчёта');
      await waitFor(text('Расчёт ещё не выполнен'));
    });
    for (const [index, [cost, revenue]] of [['60', '0'], ['40', '20'], ['0', '80']].entries()) {
      await fill('[data-cash-flow-share="costShare"][data-period="' + (index + 1) + '"]', cost);
      await fill('[data-cash-flow-share="revenueShare"][data-period="' + (index + 1) + '"]', revenue);
    }
    await click('Сохранить распределение');
    await click('Рассчитать денежные потоки');
    await waitFor(flow(3, 'cumulativeCashFlow', '+100 000 000 ₽'));
    assert(await evaluate(query('[data-cash-flow-chart]') + ' !== null'));
    const original = records(await download(modelId));
    has(original, 'Основные показатели;profit;Прибыль;;руб.;100000000,00;');
    has(original, 'Денежные потоки;net_cash_flow;Чистый денежный поток;1;руб.;-90000000,00;');
    await cdp('Page.reload');
    await waitFor(query('#concept-select'));
    await open(0, modelId);
    await waitFor(amount('profit', '100 000 000 ₽'));
    await waitFor(flow(3, 'cumulativeCashFlow', '+100 000 000 ₽'));
    assert(await evaluate(query('[data-cash-flow-chart]') + ' !== null'));

    await nav(2, 'Финансовые параметры');
    await fill('[name="residentialSalePrice"]', '210000,00');
    await click('Сохранить');
    await saved();
    await nav(3, 'Результаты расчёта');
    await waitFor(text('Финансовые параметры изменились') + ' && ' + query('#financial-csv-download') + '.disabled');
    assert.equal((await fetch(url + modelPath(modelId) + '/export.csv')).status, 409);
    await click('Пересчитать');
    await waitFor(amount('profit', '110 000 000 ₽'));
    await waitFor(amount('totalRevenue', '260 000 000 ₽'));
    await click('Пересчитать денежные потоки');
    await waitFor(flow(2, 'periodRevenue', '52 000 000 ₽'));
    await waitFor(flow(3, 'cumulativeCashFlow', '+110 000 000 ₽'));
    assert(await evaluate(query('[data-cash-flow-chart]') + ' !== null'));
    const updated = records(await download(modelId));
    assert.equal(updated.length, 50);
    has(updated, 'Основные показатели;total_costs;Общие затраты;;руб.;150000000,00;');
    has(updated, 'Основные показатели;total_revenue;Потенциальная выручка;;руб.;260000000,00;');
    has(updated, 'Основные показатели;profit;Прибыль;;руб.;110000000,00;');
    has(updated, 'Основные показатели;roi;ROI;;%;73,3333;');
    has(updated, 'Основные показатели;sales_profitability;Рентабельность продаж;;%;42,3077;');
    has(updated, 'Денежные потоки;net_cash_flow;Чистый денежный поток;2;руб.;-8000000,00;');
    has(updated, 'Денежные потоки;cumulative_cash_flow;Накопленный денежный поток;3;руб.;110000000,00;');

    await nav(4, 'Сравнение концепций');
    await selectWhenReady('comparison-project', project.id);
    for (const [index, id] of [modelId, b].entries()) {
      const concept = variants[index].id;
      await selectWhenReady('comparison-candidate', concept);
      await click('Добавить концепцию');
      await selectWhenReady('comparison-model-' + concept, id);
    }
    await selectWhenReady('comparison-criterion', 'profit');
    await waitFor(query('#comparison-submit:enabled'));
    await evaluate(query('#comparison-submit') + '.click()');
    await waitFor(query('[data-winner]'));
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll("[data-winner]"), td => td.cellIndex)'), [2]);
    assert.deepEqual(await snapshotB(), beforeB, 'Model B changed while editing model A');
  });

  await test('validation real PostgreSQL: two tabs overwrite saved financial parameters but a stale allocation revision receives 409', async () => {
    assert(ownedModels.has(modelId));
    const { targetId } = await cdp('Target.createTarget', { url });
    try {
      const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
      const tab = async expression => {
        const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (result.exceptionDetails) throw new Error('Second tab request failed: ' + result.exceptionDetails.text);
        return result.result.value;
      };
      for (let attempt = 0; attempt < 100 && await tab('location.origin') !== new URL(url).origin; attempt++)
        await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(await tab('location.origin'), new URL(url).origin);
      const path = modelPath(modelId);
      const fetchFrom = (run, resource, init = {}) =>
        run('(async()=>{const r=await fetch(' + JSON.stringify(resource) + ',' + JSON.stringify(init) +
          ');return {status:r.status,body:await r.json()};})()');
      const put = (run, resource, payload) => fetchFrom(run, resource,
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const [first, second] = await Promise.all([fetchFrom(evaluate, path), fetchFrom(tab, path)]);
      assert.equal(first.status, 200);
      assert.deepEqual(first, second, 'Both tabs must start with the same model');
      const keys = ['residentialConstructionCost', 'commercialConstructionCost', 'parkingCost', 'residentialSalePrice',
        'commercialSalePrice', 'parkingSalePrice', 'landCost', 'additionalCosts', 'projectDuration',
        'constructionResidentialAreaOverride', 'constructionCommercialAreaOverride'];
      const parameters = item => Object.fromEntries(keys.map(key => [key, item.body[key]]));
      assert.equal((await put(evaluate, path, { ...parameters(first), landCost: 15000000 })).status, 200);
      assert.equal((await put(tab, path, { ...parameters(second), additionalCosts: 11000000 })).status, 200);
      const stored = await read(path);
      assert.equal(stored.landCost, 14000000, 'Second full PUT overwrites the first tab change');
      assert.equal(stored.additionalCosts, 11000000);

      const flowPath = path + '/cash-flows';
      const previous = await fetchFrom(tab, flowPath);
      assert.equal(previous.status, 200);
      const allocation = (shares) => ({
        expectedAllocationRevision: previous.body.allocationRevision, expectedDurationYears: 3,
        periods: previous.body.periods.map((row, i) => ({
          periodNumber: row.periodNumber, costShare: shares[i], revenueShare: row.revenueShare
        }))
      });
      const savedFirst = await put(evaluate, flowPath, allocation([50, 50, 0]));
      assert.equal(savedFirst.status, 200);
      const conflict = await put(tab, flowPath, allocation([30, 70, 0]));
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.code, 'allocation_revision_conflict');
      const retained = await read(flowPath);
      assert.equal(retained.allocationRevision, savedFirst.body.allocationRevision);
      assert.deepEqual(retained.periods.map(row => row.costShare), [50, 50, 0]);
    } finally { await cdp('Target.closeTarget', { targetId }); }
  });

  await test('validation real PostgreSQL: duration hint, 0/1/100/101/negative/fractional values and isolated CRUD deletion', async () => {
    assert(ownedModels.has(modelId));
    await open(0, modelId);
    await nav(2, 'Финансовые параметры');
    const duration = '[name="projectDuration"]';
    const hint = query('#finance-duration-hint');
    assert(await evaluate(hint + '.textContent.includes("от 1 до 100 лет")'));
    assert(await evaluate(query(duration) + '.getAttribute("aria-describedby").includes("finance-duration-hint")'));
    for (const invalid of ['0', '-1', '1.5']) {
      await fill(duration, invalid);
      await click('Сохранить');
      await waitFor(query(duration) + '.getAttribute("aria-invalid") === "true"');
      assert.equal((await read(modelPath(modelId))).projectDuration, 3);
    }

    for (const years of [1, 100, 101]) {
      await fill(duration, String(years));
      await click('Сохранить');
      await saved();
      assert.equal((await read(modelPath(modelId))).projectDuration, years);
      await nav(3, 'Результаты расчёта');
      if (years <= 100) {
        await waitFor(query('[data-cash-flow-allocation="reconfiguration_required"]'));
        assert.equal(await evaluate('document.querySelectorAll("[data-cash-flow-share=costShare]").length'), years);
      } else {
        await waitFor(query('[data-cash-flow-allocation="unsupported_duration"]'));
        assert.equal(await evaluate('document.querySelectorAll("[data-cash-flow-share]").length'), 0);
        await click('Пересчитать');
        const lines = records(await download(modelId));
        has(lines, 'Идентификация;project_duration;Продолжительность;;лет;101;');
        has(lines, 'Денежные потоки;cash_flow_state;Состояние годового расчёта;;;unsupported_duration;Срок не поддерживается');
      }
      await nav(2, 'Финансовые параметры');
    }
    await click('Удалить модель');
    await waitFor(text('Финансовая модель удалена'));
    assert.equal((await fetch(url + modelPath(modelId))).status, 404);
    assert.equal((await fetch(url + modelPath(modelId) + '/cash-flows')).status, 404);
    ownedModels.delete(modelId);
    assert.equal((await read(modelPath(b))).profit, 132000000);
  });
}
