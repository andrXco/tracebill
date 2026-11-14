import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { dataDir, getInvoice, listInvoices, saveInvoice, updateInvoice, uploadDir } from './database.js';
import { extractInvoice } from './extractor.js';
import { createSpreadsheetIntegrationsRouter } from './spreadsheet-integrations.js';
import { createGoogleMailRouter, startGoogleMailSyncScheduler } from './google-mail.js';

const app = express();
app.use(express.json({ limit: '1mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

app.get('/api/health', (_request, response) => response.json({ ok: true }));
app.use('/api/integrations/google', createGoogleMailRouter());
app.use('/api/integrations/spreadsheets', createSpreadsheetIntegrationsRouter({ listInvoices }));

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
