import assert from 'node:assert/strict';
import test from 'node:test';
import { createGoogleWorkbook, syncGooglePayments } from '../server/integrations/google/sheets-router.js';

test('crea un libro S1 solo de pagos con series válidas para Google Sheets', async () => {
  const realFetch = globalThis.fetch;
  let sheetTitles = [];
  let chartCount = 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === 'https://sheets.googleapis.com/v4/spreadsheets' && options.method === 'POST') {
      sheetTitles = JSON.parse(options.body).sheets.map(sheet => sheet.properties.title);
      return new Response(JSON.stringify({
        spreadsheetId: 'new-s1', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/new-s1/edit',
        sheets: sheetTitles.map((title, index) => ({ properties: { title, sheetId: index } })),
      }), { status: 200 });
    }
    if (target.endsWith(':batchUpdate')) {
      const charts = JSON.parse(options.body).requests.filter(request => request.addChart);
      for (const chart of charts) {
        for (const entry of chart.addChart.chart.spec.basicChart.series) {
          assert.ok(entry.series?.sourceRange?.sources?.length);
          assert.equal(entry.sourceRange, undefined);
        }
      }
      chartCount += charts.length;
      return new Response('{}', { status: 200 });
    }
    if (target.includes('/values/')) return new Response('{}', { status: 200 });
    throw new Error(`Solicitud inesperada: ${target}`);
  };

  try {
    const workbook = await createGoogleWorkbook('test-token', []);
    assert.deepEqual(sheetTitles, ['Informe anual de pagos', 'Registro de pagos', 'Gráficos de pagos']);
    assert.equal(chartCount, 3);
    assert.equal(workbook.workbookMetadata.kind, 'payments_only');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('sincroniza un libro ya preparado sin enviar un batchUpdate vacío', async () => {
  const realFetch = globalThis.fetch;
  const workbook = {
    sheets: [
      { properties: { sheetId: 1, title: 'Histórico de facturas' } },
      { properties: { sheetId: 2, title: 'Registro de pagos' } },
      { properties: { sheetId: 3, title: 'Informe anual de pagos' } },
      { properties: { sheetId: 4, title: 'Gráficos de pagos' }, charts: [{ chartId: 1 }] },
    ],
  };
  let emptyBatchRequests = 0;
  let reportWrites = 0;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith(':batchUpdate')) {
      if (!JSON.parse(options.body).requests?.length) {
        emptyBatchRequests += 1;
        return new Response(JSON.stringify({ error: { message: 'Must specify at least one request.' } }), { status: 400 });
      }
      return new Response('{}', { status: 200 });
    }
    if (target.includes('?fields=sheets(')) return new Response(JSON.stringify(workbook), { status: 200 });
    if (target.includes('B4')) return new Response(JSON.stringify({ values: [[2026]] }), { status: 200 });
    if (target.includes('/values/') && options.method === 'PUT') {
      reportWrites += 1;
      return new Response('{}', { status: 200 });
    }
    if (target.includes('/values/')) return new Response(JSON.stringify({ values: [['TraceBill ID']] }), { status: 200 });
    throw new Error(`Solicitud inesperada: ${target}`);
  };

  try {
    await syncGooglePayments('test-token', { workbookId: 'test-workbook' }, [], [], []);
    assert.equal(emptyBatchRequests, 0);
    assert.equal(reportWrites, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
