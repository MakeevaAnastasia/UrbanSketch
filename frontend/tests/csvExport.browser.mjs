import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export async function runCsvBrowserChecks(h, fixture) {
  const { cdp, evaluate, waitFor, test, url, cache, ownedModels } = h;
  const { nav, click, open, create, fill, saved, ids } = fixture;
  const [a, b] = ids;
  assert(ownedModels.has(a) && ownedModels.has(b), 'CSV tests can edit only their isolated browser fixtures');
  const csvButton = 'document.querySelector("#financial-csv-download")';
  const enabled = csvButton + ' && !' + csvButton + '.disabled';
  const disabled = csvButton + '?.disabled';
  const text = value => 'document.body.innerText.includes(' + JSON.stringify(value) + ')';
  const artifacts = resolve(process.env.URBANSKETCH_CSV_ARTIFACTS || cache);
  mkdirSync(artifacts, { recursive: true });

  async function screenshot(name) {
    await evaluate('document.querySelector("#financial-csv-download").scrollIntoView({block:"center"})');
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    writeFileSync(resolve(artifacts, name + '.png'), Buffer.from(data, 'base64'));
  }

  async function download(id, keyboard = false) {
    await waitFor(enabled);
    const dir = mkdtempSync(resolve(artifacts, 'chrome-csv-'));
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    if (keyboard) {
      await evaluate(csvButton + '.focus()');
      assert(await evaluate('document.activeElement === ' + csvButton));
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    } else await evaluate(csvButton + '.click()');
    const filename = 'urbansketch-' + id + '.csv';
    const target = resolve(dir, filename);
    for (let attempt = 0; attempt < 150 && !existsSync(target); attempt++)
      await new Promise(resolve => setTimeout(resolve, 50));
    const alerts = await evaluate('Array.from(document.querySelectorAll("[role=alert]")).map(node => node.textContent)');
    assert.deepEqual(readdirSync(dir), [filename], 'Chrome must create the exact named file: ' + alerts.join(' | '));
    const actual = readFileSync(target);
    const response = await fetch(url + '/api/financial-models/' + id + '/export.csv');
    assert.equal(response.status, 200);
    assert.deepEqual(actual, Buffer.from(await response.arrayBuffer()), 'Browser must preserve every byte');
    assert.deepEqual([...actual.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    console.log('Chrome artifact: ' + target);
    return actual;
  }

  function records(bytes) {
    // All values of this controlled fixture use the unquoted wire form. An exact
    // comparison of every record catches changes to separators, columns and labels.
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assert(!decoded.includes('"'));
    assert(decoded.endsWith('\r\n'));
    const lines = decoded.slice(0, -2).split('\r\n');
    assert(lines.every(line => !/[\n\r]/.test(line) && line.split(';').length === 7));
    return lines;
  }

  await test('CSV real PostgreSQL: keyboard download produces the complete control file and fits 390/768/1440', async () => {
    await open(0, a);
    await waitFor('document.querySelector("[data-cash-flow-chart]")');
    await waitFor(enabled);
    for (const width of [390, 768, 1440]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width === 390 });
      assert(await evaluate('document.documentElement.scrollWidth <= innerWidth && ' + csvButton + '.getBoundingClientRect().right <= innerWidth'),
        'CSV actions must fit at ' + width);
      await screenshot('csv-current-' + width);
    }
    const lines = records(await download(a, true));
    const guide = readFileSync(resolve('../docs/39_sprint_5_implementation_plan.md'), 'utf8');
    const marker = String.fromCharCode(96).repeat(3);
    const control = guide.split(marker + 'csv')[1].split(marker)[0].trim();
    assert.deepEqual(lines, control.replace('Демонстрационный проект — спринт 4', 'Демонстрационный жилой комплекс')
      .replace('1ec6b706-4dca-48f9-8d45-a5f4a8137510', a).split(/\r?\n/));
    assert.equal(lines.length, 50, 'Expected one header and 49 data records');
  });

  await test('CSV real PostgreSQL: a dirty allocation blocks export and an uncalculated model becomes exportable without flows', async () => {
    await fill('[data-cash-flow-share="costShare"][data-period="1"]', '61');
    await waitFor(disabled + ' && ' + text('Сохраните или отмените изменения годовых долей.'));
    await fill('[data-cash-flow-share="costShare"][data-period="1"]', '60');
    await waitFor(enabled);
    await nav(1, 'Исходные данные');
    await create(0, async () => {
      await waitFor(disabled + ' && ' + text('Для выгрузки выполните основной расчёт.'));
    });
    const newId = ids.at(-1);
    const lines = records(await download(newId));
    assert.equal(lines.length, 32);
    assert(lines.includes('Денежные потоки;cash_flow_state;Состояние годового расчёта;;;not_configured;Распределение отсутствует'));
  });

  await test('CSV mocked HTTP: duplicate click, cancellation on model switch and late response are guarded', async () => {
    await open(0, a);
    await waitFor(enabled);
    await evaluate(String.raw`(() => {
      const original = window.fetch;
      window.__csvTest = { original, count: 0, aborted: false };
      window.fetch = (input, options) => {
        if (!String(input).endsWith('/export.csv')) return original(input, options);
        const state = window.__csvTest;
        state.count++;
        options.signal.addEventListener('abort', () => { state.aborted = true; });
        return new Promise(resolve => { state.release = () => resolve(new Response('late')); });
      };
      const button = document.querySelector('#financial-csv-download');
      button.click();
      button.click();
    })()`);
    assert.equal(await evaluate('window.__csvTest.count'), 1);
    await waitFor(disabled + ' && ' + text('Скачивание…'));
    await open(1, b);
    await waitFor(enabled);
    assert(await evaluate('window.__csvTest.aborted'));
    await evaluate('window.fetch = window.__csvTest.original; window.__csvTest.release()');
    await evaluate('new Promise(resolve => setTimeout(resolve, 0))');
    assert(!await evaluate(text('Сервер вернул некорректные данные')));
    assert(await evaluate(enabled));
  });

  await test('CSV mocked HTTP: 404 refreshes the list and not_calculated 409 refreshes the views', async () => {
    await open(1, b);
    const cases = [
      { status: 404, code: 'model_not_found', message: 'Финансовая модель больше недоступна', refresh: '/financial-models' },
      { status: 409, code: 'calculation_not_calculated', message: 'Сохранённого результата нет', refresh: '/calculation' }
    ];
    for (const item of cases) {
      await waitFor(enabled);
      await evaluate('(' + function mock(item) {
        const original = window.fetch;
        window.__csvTest = { original, paths: [] };
        window.fetch = (input, options) => {
          const path = String(input);
          window.__csvTest.paths.push(path);
          return path.endsWith('/export.csv')
            ? Promise.resolve(Response.json({ code: item.code }, { status: item.status }))
            : original(input, options);
        };
      }.toString() + ')(' + JSON.stringify(item) + ')');
      try {
        await evaluate(csvButton + '.click()');
        await waitFor(text(item.message));
        await waitFor('window.__csvTest.paths.some(path => path.endsWith(' + JSON.stringify(item.refresh) + '))');
        await waitFor(enabled);
      } finally {
        await evaluate('window.fetch = window.__csvTest.original');
      }
    }
  });

  await test('CSV real PostgreSQL: server detects external edit, disables export until explicit recalculation, then downloads updated values', async () => {
    await open(0, a);
    await waitFor(enabled);
    const path = url + '/api/financial-models/' + a;
    const savedModel = await (await fetch(path)).json();
    const keys = ['residentialConstructionCost', 'commercialConstructionCost', 'parkingCost', 'residentialSalePrice',
      'commercialSalePrice', 'parkingSalePrice', 'landCost', 'additionalCosts', 'projectDuration',
      'constructionResidentialAreaOverride', 'constructionCommercialAreaOverride'];
    const json = Object.fromEntries(keys.map(key => [key, savedModel[key]]));
    const update = await fetch(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...json, residentialSalePrice: 210000 }) });
    assert.equal(update.status, 200);
    await evaluate(csvButton + '.click()');
    await waitFor(text('Сохранённый результат устарел'));
    await waitFor(disabled + ' && ' + text('Для выгрузки повторите основной расчёт.'));
    await screenshot('csv-stale');
    await click('Пересчитать');
    const lines = records(await download(a));
    assert(lines.includes('Основные показатели;profit;Прибыль;;руб.;110000000,00;'));
    assert(lines.includes('Денежные потоки;cash_flow_state;Состояние годового расчёта;;;stale;Расчёт устарел'));
    assert.equal(lines.length, 32);
  });

  await test('CSV real PostgreSQL: financial draft guard remains in effect when leaving parameters', async () => {
    await nav(2, 'Финансовые параметры');
    await fill('[name="residentialSalePrice"]', '211000');
    h.answerDialogs(false);
    try {
      await evaluate('document.querySelectorAll("nav button")[2].click()');
      await waitFor('document.querySelector("h1").textContent === "Финансовые параметры"');
      assert(!await evaluate(csvButton));
    } finally { h.answerDialogs(true); }
    await click('Сохранить');
    await saved();
    await nav(3, 'Результаты расчёта');
    await waitFor(disabled + ' && ' + text('Для выгрузки повторите основной расчёт.'));
  });
  return { download, records };
}
