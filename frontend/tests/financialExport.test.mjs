import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { getFinancialCsv, startCsvDownload } from '../src/api/financialExport.ts';

const id = '1ec6b706-4dca-48f9-8d45-a5f4a8137510';
const fileName = 'urbansketch-' + id + '.csv';
const bytes = Buffer.from('\uFEFFРаздел;Код;Показатель;Год;Единица;Значение;Состояние\r\nИдентификация;project;Проект;;;Демонстрация;\r\n');
const fetchBefore = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchBefore; });

function csv(disposition, body = bytes, type = 'text/csv; charset=utf-8', status = 200) {
  const headers = { 'content-type': type };
  if (disposition) headers['content-disposition'] = disposition;
  return new Response(body, { status, headers });
}

test('CSV GET forwards signal, requests CSV without cache and preserves original bytes', async () => {
  const controller = new AbortController();
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/financial-models/' + id + '/export.csv');
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Accept, 'text/csv');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.signal, controller.signal);
    return csv('attachment; filename*=UTF-8\'\'' + encodeURIComponent(fileName.toUpperCase()));
  };
  const file = await getFinancialCsv(id, controller.signal);
  assert.equal(file.fileName, fileName.toUpperCase());
  assert.deepEqual(Buffer.from(await file.blob.arrayBuffer()), bytes);
});

for (const [label, disposition, expected] of [
  ['quoted filename', 'attachment; filename="' + fileName.toUpperCase() + '"', fileName.toUpperCase()],
  ['missing filename', undefined, fileName],
  ['traversal', 'attachment; filename="../' + fileName.toUpperCase() + '"', fileName],
  ['malformed extended filename', 'attachment; filename*=UTF-8\'\'%ZZ; filename="' + fileName.toUpperCase() + '"', fileName.toUpperCase()],
  ['other model UUID', 'attachment; filename="urbansketch-00000000-0000-0000-0000-000000000001.csv"', fileName],
  ['inline disposition', 'inline; filename="' + fileName.toUpperCase() + '"', fileName]
]) test('CSV name: ' + label, async () => {
  globalThis.fetch = async () => csv(disposition);
  assert.equal((await getFinancialCsv(id)).fileName, expected);
});

for (const [status, code] of [[404, undefined], [409, 'calculation_stale'], [409, 'calculation_not_calculated'], [500, undefined]])
  test('CSV exposes HTTP problem ' + (code ?? status), async () => {
    globalThis.fetch = async () => Response.json({ code, detail: 'PRIVATE' }, { status });
    await assert.rejects(() => getFinancialCsv(id), e => e.status === status && e.code === code && !e.message.includes('PRIVATE'));
  });

for (const [label, response] of [
  ['JSON media type', () => csv(null, bytes, 'application/json')],
  ['JSON body disguised as CSV', () => csv(null, Buffer.from('{"error":true}'))],
  ['missing BOM', () => csv(null, bytes.subarray(3))],
  ['partial content', () => csv(null, bytes, 'text/csv', 206)]
]) test('CSV rejects ' + label, async () => {
  globalThis.fetch = async () => response();
  await assert.rejects(() => getFinancialCsv(id), e => e.kind === 'invalid-response');
});

test('CSV propagates network errors and preserves AbortError', async () => {
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  await assert.rejects(() => getFinancialCsv(id), e => e.kind === 'network');
  globalThis.fetch = async (_, { signal }) => {
    signal.throwIfAborted();
    assert.fail('Expected abort');
  };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => getFinancialCsv(id, controller.signal), { name: 'AbortError' });
});

test('CSV invalid UUID never fetches', async () => {
  globalThis.fetch = async () => assert.fail('Unexpected fetch');
  await assert.rejects(() => getFinancialCsv('../unexpected'), e => e.kind === 'invalid-request');
});

for (const fail of [false, true]) test('CSV releases link and blob URL after ' + (fail ? 'a click error' : 'handing off to the browser'), async t => {
  const actions = [];
  const link = { click() { actions.push('click'); if (fail) throw new Error('click failed'); }, remove() { actions.push('remove'); } };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement(tag) { assert.equal(tag, 'a'); return link; },
    body: { append(node) { assert.equal(node, link); actions.push('append'); } }
  } });
  t.after(() => original ? Object.defineProperty(globalThis, 'document', original) : delete globalThis.document);
  const blob = new Blob([bytes]);
  t.mock.method(URL, 'createObjectURL', actual => { assert.equal(actual, blob); return 'blob:csv-test'; });
  let released;
  const revoked = new Promise(resolve => { released = resolve; });
  t.mock.method(URL, 'revokeObjectURL', url => { assert.equal(url, 'blob:csv-test'); actions.push('revoke'); released(); });
  if (fail) assert.throws(() => startCsvDownload({ blob, fileName }), /click failed/);
  else startCsvDownload({ blob, fileName });
  assert.equal(link.download, fileName);
  assert.equal(link.href, 'blob:csv-test');
  assert.deepEqual(actions, ['append', 'click', 'remove']);
  await revoked;
  assert.equal(actions.at(-1), 'revoke');
});
