import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { extractPdf, extractPdfText, extractPaymentProof, extractXml, withReceivedDateFallback } from '../server/infrastructure/documents/extractor.js';
import { makePaymentScannedPdf, makePaymentTextPdf, makeScannedPdf, makeTextPdf } from './pdf-fixtures.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = async (name) => fs.readFile(path.join(root, 'fixtures', name), 'utf8');
const expected = {
  invoiceNumber: 'DEMO-2026-001', supplierName: 'Servicios Andinos S.A.S.', supplierNit: '900123456-7',
  issueDate: '2026-10-15', dueDate: '2026-11-14', currency: 'COP', subtotal: 1000000, taxTotal: 190000, total: 1190000,
};

test('extrae los campos UBL principales de Invoice DIAN', async () => {
  const result = extractXml(await fixture('invoice-dian-demo.xml'));
  for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value, key);
  assert.equal(result.cufe.length, 96);
  assert.equal(result.cufe, 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789');
  assert.equal(result.taxes[0].rate, 19);
  assert.equal(result.taxes[0].amount, 190000);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].description, 'Consultoria tecnica');
  assert.equal(result.items[0].unitCode, 'EA');
  assert.equal(result.fieldStates.total.status, 'extracted');
});

test('extrae la factura embebida en AttachedDocument', async () => {
  const result = extractXml(await fixture('attached-document-dian-demo.xml'));
  for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value, key);
  assert.equal(result.items[0].description, 'Consultoria tecnica');
});

test('extrae referencia, proveedor, fecha y valor pagado de un comprobante PDF', async () => {
  const result = await extractPaymentProof({ originalname: 'payment.pdf', mimetype: 'application/pdf', buffer: makePaymentTextPdf() }, path.join(os.tmpdir(), 'tracebill-payment-text'));
  assert.equal(result.paymentReference, 'RP-2026-009');
  assert.equal(result.supplierName, 'Servicios Andinos SAS');
  assert.equal(result.paymentDate, '2026-10-17');
  assert.equal(result.paymentAmount, 1190000);
  assert.equal(result.paymentMethod, 'Transferencia');
  assert.equal(result.fieldStates.paymentAmount.status, 'review');
});

test('extrae el valor pagado de un comprobante PDF escaneado con OCR', async () => {
  const result = await extractPaymentProof({ originalname: 'payment-scan.pdf', mimetype: 'application/pdf', buffer: await makePaymentScannedPdf() }, path.join(os.tmpdir(), 'tracebill-payment-scan'));
  assert.equal(result.sourceType, 'pdf_ocr');
  assert.match(result.supplierName, /Servicios Andinos/);
  assert.equal(result.paymentDate, '2026-10-17');
  assert.equal(result.paymentAmount, 1190000);
});

test('usa referencia y total UBL como propuestas y no confunde emisión con pago', async () => {
  const result = await extractPaymentProof({ originalname: 'invoice.xml', mimetype: 'application/xml', buffer: Buffer.from(await fixture('invoice-dian-demo.xml')) }, path.join(os.tmpdir(), 'tracebill-payment-xml'));
  assert.equal(result.paymentDate, '');
  assert.equal(result.paymentReference, expected.invoiceNumber);
  assert.equal(result.paymentAmount, expected.total);
  assert.equal(result.fieldStates.paymentDate.status, 'missing');
  assert.equal(result.fieldStates.paymentAmount.status, 'review');
  assert.equal(result.fieldStates.paymentAmount.source, 'document_total');
});

test('extrae fecha, referencia y valor efectivamente pagado de XML de comprobante', async () => {
  const xml = '<PaymentReceipt><PaymentID>TRX-2026-44</PaymentID><PaymentDate>2026-10-17</PaymentDate><PaidAmount currencyID="COP">1190000.00</PaidAmount><SupplierName>Servicios Andinos SAS</SupplierName><PaymentMethod>Transferencia</PaymentMethod></PaymentReceipt>';
  const result = await extractPaymentProof({ originalname: 'receipt.xml', mimetype: 'application/xml', buffer: Buffer.from(xml) }, path.join(os.tmpdir(), 'tracebill-payment-receipt-xml'));
  assert.equal(result.paymentDate, '2026-10-17');
  assert.equal(result.paymentReference, 'TRX-2026-44');
  assert.equal(result.paymentAmount, 1190000);
  assert.equal(result.supplierName, 'Servicios Andinos SAS');
  assert.equal(result.paymentMethod, 'Transferencia');
  assert.equal(result.currency, 'COP');
});

test('usa fecha de recepción del correo si un PDF solo trae fecha de emisión', async () => {
  const result = await extractPaymentProof({ originalname: 'invoice.pdf', mimetype: 'application/pdf', buffer: makeTextPdf() }, path.join(os.tmpdir(), 'tracebill-payment-invoice-date'));
  assert.equal(result.paymentDate, '');
  const withEmailDate = withReceivedDateFallback(result, '2026-10-18T13:45:00.000Z');
  assert.equal(withEmailDate.paymentDate, '2026-10-18');
  assert.deepEqual(withEmailDate.fieldStates.paymentDate, { status: 'review', source: 'gmail_received_at' });
});

test('deja fecha y valor marcados como faltantes si el comprobante no los contiene', () => {
  const result = extractPdfText('COMPROBANTE DE PAGO\nPROVEEDOR: Comercio Demo');
  assert.equal(result.fieldStates.paymentDate.status, 'missing');
  assert.equal(result.fieldStates.paymentAmount.status, 'missing');
});

test('propone la fecha de recepción del correo y la marca para revisión cuando falta en el comprobante', () => {
  const result = withReceivedDateFallback({ paymentDate: '', fieldStates: { paymentDate: { status: 'missing', source: null } } }, '2026-10-18T13:45:00.000Z');
  assert.equal(result.paymentDate, '2026-10-18');
  assert.deepEqual(result.fieldStates.paymentDate, { status: 'review', source: 'gmail_received_at' });
});

test('marca como faltantes los campos que no aparecen en un PDF', () => {
  const result = extractPdfText('FACTURA ELECTRONICA FV-2026-022\nProveedor: Comercio Demo\nTotal a pagar: $ 100.000');
  assert.equal(result.fieldStates.cufe.status, 'missing');
  assert.equal(result.fieldStates.issueDate.status, 'missing');
  assert.equal(result.fieldStates.taxes.status, 'missing');
  assert.equal(result.fieldStates.items.status, 'missing');
});

test('lee PDF con texto embebido y marca los campos para revisión', async () => {
  const result = await extractPdf(makeTextPdf(), path.join(os.tmpdir(), 'tracebill-test-text'));
  assert.equal(result.sourceType, 'pdf_text');
  assert.equal(result.invoiceNumber, 'FV-2026-021');
  assert.equal(result.supplierName, 'Servicios Andinos SAS');
  assert.equal(result.supplierNit, '900123456-7');
  assert.equal(result.cufe.length, 96);
  assert.equal(result.issueDate, '2026-10-15');
  assert.equal(result.dueDate, '2026-11-14');
  assert.equal(result.subtotal, 1000000);
  assert.equal(result.taxTotal, 190000);
  assert.equal(result.taxes[0].rate, 19);
  assert.equal(result.taxes[0].taxableAmount, 1000000);
  assert.equal(result.total, 1190000);
  assert.equal(result.cufe, 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789');
  assert.equal(result.taxes[0].rate, 19);
  assert.equal(result.items[0].quantity, 1);
  assert.equal(result.items[0].unitPrice, 1000000);
  assert.equal(result.items[0].subtotal, 1000000);
  assert.equal(result.items[0].description, 'Consultoria tecnica');
  assert.equal(result.items[0].subtotal, 1000000);
  assert.equal(result.items[0].taxes[0].amount, 190000);
  assert.equal(result.fieldStates.total.status, 'review');
});

test('renderiza PDF escaneado y ejecuta OCR local en español', async () => {
  const result = await extractPdf(await makeScannedPdf(), path.join(os.tmpdir(), 'tracebill-test-scan'));
  assert.equal(result.sourceType, 'pdf_ocr');
  assert.match(result.invoiceNumber, /FV-2026-021/);
  assert.match(result.supplierName, /Servicios Andinos/);
  assert.equal(result.supplierNit, '900123456-7');
  assert.equal(result.cufe, 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789');
  assert.equal(result.issueDate, '2026-10-15');
  assert.equal(result.dueDate, '2026-11-14');
  assert.equal(result.subtotal, 1000000);
  assert.equal(result.taxTotal, 190000);
  assert.equal(result.total, 1190000);
  assert.equal(result.taxes[0].rate, 19);
  assert.equal(result.items[0].description, 'Consultoria tecnica');
  assert.equal(result.items[0].unitPrice, 1000000);
  assert.equal(result.items[0].subtotal, 1000000);
  assert.equal(result.fieldStates.total.status, 'review');
});

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startApi(port, dataDir) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: { ...process.env, API_PORT: String(port), TRACEBILL_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { errors += chunk; });
  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`API terminó al iniciar: ${errors}`);
    try { if ((await fetch(`${url}/api/health`)).ok) return { child, url }; } catch { /* wait until server accepts connections */ }
    await delay(100);
  }
  child.kill();
  throw new Error(`API no inició a tiempo: ${errors}`);
}

function stopApi(child) {
  child.kill();
  return new Promise((resolve) => child.once('exit', resolve));
}

test('flujo API: carga, edición, registro en SQLite y lectura tras reinicio', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tracebill-e2e-'));
  const port = await freePort();
  let api = await startApi(port, dataDir);
  t.after(async () => {
    if (api?.child.exitCode === null) await stopApi(api.child);
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const form = new FormData();
  form.append('file', new Blob([await fixture('invoice-dian-demo.xml')], { type: 'application/xml' }), 'invoice-dian-demo.xml');
  const extractedResponse = await fetch(`${api.url}/api/invoices/extract`, { method: 'POST', body: form });
  assert.equal(extractedResponse.status, 200);
  const extracted = await extractedResponse.json();
  assert.equal(extracted.invoiceNumber, expected.invoiceNumber);
  assert.ok(extracted.sourceRef);

  const reviewed = { ...extracted, invoiceNumber: 'DEMO-2026-001-REVISADA', total: 1200000 };
  const savedResponse = await fetch(`${api.url}/api/invoices`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reviewed),
  });
  assert.equal(savedResponse.status, 201);
  const saved = await savedResponse.json();
  assert.equal(saved.invoiceNumber, reviewed.invoiceNumber);
  assert.equal(saved.total, 1200000);
  assert.equal(saved.taxes[0].amount, 190000);
  assert.equal(saved.items[0].description, 'Consultoria tecnica');
  assert.equal((await fs.readdir(path.join(dataDir, 'uploads'))).length, 1);

  let listed = await (await fetch(`${api.url}/api/invoices`)).json();
  assert.equal(listed.length, 1);

  const paymentForm = new FormData();
  paymentForm.append('file', new Blob([makePaymentTextPdf()], { type: 'application/pdf' }), 'payment.pdf');
  const paymentExtractionResponse = await fetch(`${api.url}/api/payments/extract`, { method: 'POST', body: paymentForm });
  assert.equal(paymentExtractionResponse.status, 200);
  const paymentExtraction = await paymentExtractionResponse.json();
  assert.equal(paymentExtraction.paymentAmount, 1190000);
  assert.equal(paymentExtraction.paymentDate, '2026-10-17');

  const invalidPaymentResponse = await fetch(`${api.url}/api/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...paymentExtraction, supplierName: 'Servicios Andinos SAS', paymentDate: '', amount: 1190000 }),
  });
  assert.equal(invalidPaymentResponse.status, 422);

  const paymentPayload = {
    ...paymentExtraction,
    supplierName: 'Servicios Andinos SAS',
    paymentDate: '2026-10-17',
    paymentReference: 'RP-2026-009',
    amount: 1190000,
    sourceMessageId: 'gmail-test-message',
    sourceAttachmentId: 'gmail-test-attachment',
  };
  const savedPaymentResponse = await fetch(`${api.url}/api/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(paymentPayload),
  });
  assert.equal(savedPaymentResponse.status, 201);
  const savedPayment = await savedPaymentResponse.json();
  assert.equal(savedPayment.paymentReference, 'RP-2026-009');
  assert.equal(savedPayment.amount, 1190000);
  assert.equal(savedPayment.paymentDate, '2026-10-17');
  assert.ok(savedPayment.storedFileName);

  const duplicatePaymentResponse = await fetch(`${api.url}/api/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(paymentPayload),
  });
  assert.equal(duplicatePaymentResponse.status, 409);
  assert.equal((await (await fetch(`${api.url}/api/payments`)).json()).length, 1);

  await stopApi(api.child);
  api = await startApi(port, dataDir);
  listed = await (await fetch(`${api.url}/api/invoices`)).json();
  assert.equal(listed[0].invoiceNumber, reviewed.invoiceNumber);
  assert.equal(listed[0].total, 1200000);
  const payments = await (await fetch(`${api.url}/api/payments`)).json();
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amount, 1190000);
  assert.equal(payments[0].paymentDate, '2026-10-17');
});
