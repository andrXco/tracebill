import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { dataDir, getInvoice, getPayment, listInvoices, listPayments, saveInvoice, savePayment, updateInvoice, updatePayment, uploadDir } from './database.js';
import { extractInvoice, extractPaymentProof } from './extractor.js';
import { createSpreadsheetIntegrationsRouter } from './spreadsheet-integrations.js';
import { createGoogleMailRouter, startGoogleMailSyncScheduler } from './google-mail.js';

const app = express();
app.use(express.json({ limit: '1mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

function validIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1])
    && date.getUTCMonth() === Number(match[2]) - 1
    && date.getUTCDate() === Number(match[3]);
}

app.get('/api/health', (_request, response) => response.json({ ok: true }));
app.use('/api/integrations/google', createGoogleMailRouter());
app.use('/api/integrations/spreadsheets', createSpreadsheetIntegrationsRouter({ listInvoices, listPayments }));

app.post('/api/payments/extract', upload.single('file'), async (request, response, next) => {
  try {
    if (!request.file) return response.status(400).json({ error: 'Seleccione un comprobante PDF o XML.' });
    const extraction = await extractPaymentProof(request.file, dataDir);
    const extension = path.extname(request.file.originalname).toLowerCase();
    const sourceRef = crypto.randomUUID();
    const storedFileName = `${sourceRef}${extension}`;
    await fs.writeFile(path.join(uploadDir, storedFileName), request.file.buffer, { flag: 'wx' });
    response.json({
      ...extraction,
      sourceRef,
      originalFileName: path.basename(request.file.originalname),
      fileSize: request.file.size,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/payments', async (request, response, next) => {
  try {
    const payload = request.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return response.status(400).json({ error: 'El cuerpo debe contener los datos revisados del comprobante.' });
    }
    if (!String(payload.supplierName || '').trim()) return response.status(422).json({ error: 'El proveedor es obligatorio.' });
    const paymentDate = String(payload.paymentDate || '').trim();
    if (!validIsoDate(paymentDate)) {
      return response.status(422).json({ error: 'La fecha del comprobante es obligatoria y debe ser válida.' });
    }
    const amount = Number(payload.amount);
    if (!Number.isFinite(amount) || amount <= 0) return response.status(422).json({ error: 'El valor pagado debe ser mayor que cero.' });
    const currency = String(payload.currency || 'COP').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return response.status(422).json({ error: 'La moneda debe ser un código de tres letras.' });
    const status = payload.status || 'Recibida';
    if (!['Recibida', 'En revisión', 'Aprobada'].includes(status)) return response.status(422).json({ error: 'Estado de revisión no válido.' });

    let storedFileName = null;
    const sourceRef = String(payload.sourceRef || '');
    if (!sourceRef) return response.status(422).json({ error: 'Adjunte el comprobante que respalda este pago.' });
    if (!/^[0-9a-f-]{36}$/i.test(sourceRef)) return response.status(400).json({ error: 'Referencia de archivo no válida.' });
    storedFileName = await findExtractedFile(sourceRef);
    if (!storedFileName) return response.status(400).json({ error: 'El archivo de origen ya no está disponible. Vuelva a cargarlo.' });

    const saved = savePayment({
      ...payload,
      paymentDate,
      paymentReference: String(payload.paymentReference || '').trim(),
      supplierName: String(payload.supplierName).trim(),
      supplierNit: String(payload.supplierNit || '').trim(),
      currency,
      amount,
      description: String(payload.description || '').trim(),
      paymentMethod: String(payload.paymentMethod || '').trim(),
      status,
      sourceRef,
      storedFileName,
      originalFileName: String(payload.originalFileName || ''),
      fieldStates: payload.fieldStates && typeof payload.fieldStates === 'object' ? payload.fieldStates : {},
    });
    response.status(201).json(saved);
  } catch (error) {
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') return response.status(409).json({ error: 'Ese adjunto de Gmail ya se registró como pago.' });
    next(error);
  }
});

app.get('/api/payments', (_request, response) => response.json(listPayments()));

app.patch('/api/payments/:id', (request, response) => {
  const payload = request.body || {};
  const current = getPayment(request.params.id);
  if (!current) return response.status(404).json({ error: 'No encontramos este pago.' });
  if (payload.status && !['Recibida', 'En revisión', 'Aprobada'].includes(payload.status)) {
    return response.status(422).json({ error: 'Estado de revisión no válido.' });
  }
  const amount = payload.amount == null ? current.amount : Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) return response.status(422).json({ error: 'El valor pagado debe ser mayor que cero.' });
  const paymentDate = String(payload.paymentDate ?? current.paymentDate);
  if (!validIsoDate(paymentDate)) {
    return response.status(422).json({ error: 'La fecha del comprobante debe ser válida.' });
  }
  if (payload.supplierName != null && !String(payload.supplierName).trim()) return response.status(422).json({ error: 'El proveedor es obligatorio.' });
  const currency = payload.currency == null ? current.currency : String(payload.currency).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return response.status(422).json({ error: 'La moneda debe ser un código de tres letras.' });
  return response.json(updatePayment(request.params.id, {
    status: payload.status,
    amount,
    paymentDate,
    paymentReference: payload.paymentReference == null ? undefined : String(payload.paymentReference).trim(),
    supplierName: payload.supplierName == null ? undefined : String(payload.supplierName).trim(),
    supplierNit: payload.supplierNit == null ? undefined : String(payload.supplierNit).trim(),
    currency: payload.currency == null ? undefined : currency,
    category: payload.category,
    description: payload.description,
    paymentMethod: payload.paymentMethod == null ? undefined : String(payload.paymentMethod).trim(),
  }));
});

app.get('/api/payments/:id/file', async (request, response, next) => {
  try {
    const payment = getPayment(request.params.id);
    if (!payment?.storedFileName) return response.status(404).json({ error: 'Este pago no tiene el comprobante original guardado.' });
    const filePath = path.join(uploadDir, path.basename(payment.storedFileName));
    const extension = path.extname(filePath).toLowerCase();
    response.type(extension === '.pdf' ? 'application/pdf' : 'application/xml');
    response.set('Content-Disposition', `inline; filename="${path.basename(payment.originalFileName || filePath).replace(/["\\\r\n]/g, '_')}"`);
    return response.sendFile(filePath);
  } catch (error) { next(error); }
});

app.post('/api/invoices/extract', upload.single('file'), async (request, response, next) => {
  try {
    if (!request.file) return response.status(400).json({ error: 'Seleccione un archivo XML o PDF.' });
    const extraction = await extractInvoice(request.file, dataDir);
    const extension = path.extname(request.file.originalname).toLowerCase();
    const sourceRef = crypto.randomUUID();
    const storedFileName = `${sourceRef}${extension}`;
    await fs.writeFile(path.join(uploadDir, storedFileName), request.file.buffer, { flag: 'wx' });
    response.json({
      ...extraction,
      sourceRef,
      originalFileName: path.basename(request.file.originalname),
      fileSize: request.file.size,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/invoices', async (request, response, next) => {
  try {
    const payload = request.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return response.status(400).json({ error: 'El cuerpo debe contener los datos revisados de la factura.' });
    }
    if (!String(payload.invoiceNumber || '').trim()) return response.status(422).json({ error: 'El número de factura es obligatorio.' });
    if (!String(payload.supplierName || '').trim()) return response.status(422).json({ error: 'El proveedor es obligatorio.' });
    const total = Number(payload.total);
    if (!Number.isFinite(total) || total < 0) return response.status(422).json({ error: 'El valor total debe ser un número válido.' });
    const documentType = payload.documentType || 'invoice';
    const paymentStatus = payload.paymentStatus || 'unpaid';
    const amountPaid = Number(payload.amountPaid || 0);
    if (!['invoice', 'receipt'].includes(documentType)) return response.status(422).json({ error: 'Tipo de documento no válido.' });
    if (!['unpaid', 'partial', 'paid'].includes(paymentStatus)) return response.status(422).json({ error: 'Estado de pago no válido.' });
    if (!Number.isFinite(amountPaid) || amountPaid < 0 || amountPaid > total
      || (paymentStatus === 'unpaid' && amountPaid !== 0)
      || (paymentStatus === 'partial' && (amountPaid <= 0 || amountPaid >= total))
      || (paymentStatus === 'paid' && amountPaid !== total)) {
      return response.status(422).json({ error: 'Revisa el valor pagado y el estado de pago seleccionado.' });
    }

    let storedFileName = null;
    const sourceRef = String(payload.sourceRef || '');
    if (sourceRef) {
      if (!/^[0-9a-f-]{36}$/i.test(sourceRef)) return response.status(400).json({ error: 'Referencia de archivo no válida.' });
      const candidate = await findExtractedFile(sourceRef);
      if (!candidate) return response.status(400).json({ error: 'El archivo de origen ya no está disponible. Vuelva a cargarlo.' });
      storedFileName = candidate;
    }

    const saved = saveInvoice({
      ...payload,
      invoiceNumber: String(payload.invoiceNumber).trim(),
      supplierName: String(payload.supplierName).trim(),
      supplierNit: String(payload.supplierNit || '').trim(),
      cufe: String(payload.cufe || '').trim(),
      issueDate: String(payload.issueDate || '').trim(),
      dueDate: String(payload.dueDate || '').trim(),
      total,
      subtotal: payload.subtotal === '' || payload.subtotal == null ? null : Number(payload.subtotal),
      taxTotal: payload.taxTotal === '' || payload.taxTotal == null ? null : Number(payload.taxTotal),
      taxes: Array.isArray(payload.taxes) ? payload.taxes : [],
      items: Array.isArray(payload.items) ? payload.items : [],
      sourceRef,
      storedFileName,
      originalFileName: String(payload.originalFileName || ''),
      fieldStates: payload.fieldStates && typeof payload.fieldStates === 'object' ? payload.fieldStates : {},
    });
    response.status(201).json(saved);
  } catch (error) {
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return response.status(409).json({ error: 'Ese adjunto de Gmail ya se registró como factura.' });
    }
    next(error);
  }
});

async function findExtractedFile(sourceRef) {
  for (const extension of ['.xml', '.pdf']) {
    const filename = `${sourceRef}${extension}`;
    try {
      await fs.access(path.join(uploadDir, filename));
      return filename;
    } catch { /* try next supported type */ }
  }
  return null;
}

app.get('/api/invoices', (_request, response) => response.json(listInvoices()));

app.patch('/api/invoices/:id', (request, response) => {
  const { status, paymentStatus, amountPaid, paymentMethod } = request.body || {};
  if (status && !['Recibida', 'En revisión', 'Aprobada'].includes(status)) {
    return response.status(422).json({ error: 'Estado de revisión no válido.' });
  }
  if (paymentStatus && !['unpaid', 'partial', 'paid'].includes(paymentStatus)) {
    return response.status(422).json({ error: 'Estado de pago no válido.' });
  }
  if (amountPaid != null && (!Number.isFinite(Number(amountPaid)) || Number(amountPaid) < 0)) {
    return response.status(422).json({ error: 'El valor pagado no es válido.' });
  }
  const current = getInvoice(request.params.id);
  if (amountPaid != null && current && Number(amountPaid) > Number(current.total)) {
    return response.status(422).json({ error: 'El valor pagado no puede superar el total de la factura.' });
  }
  const nextStatus = paymentStatus || current?.paymentStatus;
  const nextAmount = amountPaid == null ? (nextStatus === 'paid' ? current?.total : nextStatus === 'unpaid' ? 0 : current?.amountPaid) : Number(amountPaid);
  if (current && ((nextStatus === 'partial' && (nextAmount <= 0 || nextAmount >= current.total))
    || (nextStatus === 'paid' && nextAmount !== current.total)
    || (nextStatus === 'unpaid' && nextAmount !== 0))) {
    return response.status(422).json({ error: 'El valor pagado debe coincidir con el estado de pago.' });
  }
  const invoice = updateInvoice(request.params.id, { status, paymentStatus, amountPaid: nextAmount, paymentMethod });
  return invoice ? response.json(invoice) : response.status(404).json({ error: 'No encontramos esta factura.' });
});

app.get('/api/invoices/:id/file', async (request, response, next) => {
  try {
    const invoice = getInvoice(request.params.id);
    if (!invoice?.storedFileName) return response.status(404).json({ error: 'Esta factura no tiene el archivo original guardado.' });
    const filePath = path.join(uploadDir, path.basename(invoice.storedFileName));
    const extension = path.extname(filePath).toLowerCase();
    response.type(extension === '.pdf' ? 'application/pdf' : 'application/xml');
    response.set('Content-Disposition', `inline; filename="${path.basename(invoice.originalFileName || filePath).replace(/["\\\r\n]/g, '_')}"`);
    return response.sendFile(filePath);
  } catch (error) { next(error); }
});

app.use((error, _request, response, _next) => {
  console.error(error);
  const status = error instanceof multer.MulterError
    ? (error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
    : 400;
  const message = error instanceof multer.MulterError
    ? (error.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera el límite de 10 MB.' : 'No se pudo recibir el archivo.')
    : error?.message || 'Ocurrió un error al procesar la factura.';
  response.status(status).json({ error: message });
});

export { app };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.API_PORT || 3001);
  app.listen(port, '127.0.0.1', () => {
    startGoogleMailSyncScheduler();
    console.log(`TraceBill API disponible en http://localhost:${port}`);
  });
}
