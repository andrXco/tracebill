import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';

const require = createRequire(import.meta.url);
const spanishData = require('@tesseract.js-data/spa');

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: true,
  parseTagValue: false,
  cdataPropName: '__cdata',
});

const STATUS_FIELDS = [
  'invoiceNumber', 'supplierName', 'supplierNit', 'cufe', 'issueDate', 'dueDate',
  'currency', 'subtotal', 'taxTotal', 'total', 'taxes', 'items',
];

const PAYMENT_FIELDS = ['paymentDate', 'paymentReference', 'paymentAmount', 'paymentMethod'];

function scalar(value) {
  if (Array.isArray(value)) return scalar(value[0]);
  if (value && typeof value === 'object') return scalar(value['#text'] ?? value.__cdata ?? value.Description ?? '');
  return value == null ? '' : String(value).trim();
}

function at(object, ...segments) {
  let current = object;
  for (const segment of segments) {
    if (Array.isArray(current)) current = current[0];
    if (!current || typeof current !== 'object') return '';
    current = current[segment];
  }
  return scalar(current);
}

function collectKeyValues(value, key, result = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeyValues(item, key, result);
  } else if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) {
      if (name === key) result.push(child);
      collectKeyValues(child, key, result);
    }
  }
  return result;
}

function firstXmlValue(value, keys) {
  for (const key of keys) {
    const found = collectKeyValues(value, key).map(scalar).find(Boolean);
    if (found) return found;
  }
  return '';
}

function findInvoiceRoot(value) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findInvoiceRoot(item);
      if (found) return found;
    }
  } else if (value && typeof value === 'object') {
    if (value.Invoice) return value.Invoice;
    for (const child of Object.values(value)) {
      const found = findInvoiceRoot(child);
      if (found) return found;
    }
  }
  return null;
}

function attachedInvoice(xml) {
  const parsed = xmlParser.parse(xml);
  const rootName = Object.keys(parsed ?? {})[0] ?? '';
  if (rootName === 'Invoice') return parsed.Invoice;
  const direct = findInvoiceRoot(parsed);
  if (direct) return direct;

  // DIAN AttachedDocument commonly embeds the Invoice XML as CDATA in
  // cac:Attachment/cac:ExternalReference/cbc:Description.
  const descriptions = collectKeyValues(parsed, 'Description');
  for (const value of descriptions) {
    const content = scalar(value).replace(/^\uFEFF/, '').trim();
    if (/<(?:\w+:)?Invoice\b/i.test(content)) {
      const nested = xmlParser.parse(content);
      const invoice = findInvoiceRoot(nested);
      if (invoice) return invoice;
    }
  }
  throw new Error('El XML no contiene una factura Invoice ni un AttachedDocument con su factura embebida.');
}

function asArray(value) {
  if (value == null || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

function numberValue(value) {
  const normalized = scalar(value).replace(/\s/g, '').replace(/,/g, '');
  if (!normalized) return null;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function xmlTaxRows(invoice) {
  const totals = asArray(invoice.TaxTotal);
  return totals.flatMap((taxTotal) => asArray(taxTotal?.TaxSubtotal).map((subtotal) => ({
    code: at(subtotal, 'TaxCategory', 'TaxScheme', 'ID') || at(subtotal, 'TaxCategory', 'ID'),
    name: at(subtotal, 'TaxCategory', 'TaxScheme', 'Name') || at(subtotal, 'TaxCategory', 'TaxScheme', 'ID') || 'Impuesto',
    rate: numberValue(at(subtotal, 'TaxCategory', 'Percent')),
    taxableAmount: numberValue(subtotal?.TaxableAmount),
    amount: numberValue(subtotal?.TaxAmount),
  })));
}

function xmlLines(invoice) {
  return asArray(invoice.InvoiceLine).map((line, index) => ({
    lineNumber: at(line, 'ID') || String(index + 1),
    description: at(line, 'Item', 'Description') || at(line, 'Item', 'Name'),
    itemCode: at(line, 'Item', 'SellersItemIdentification', 'ID') || at(line, 'Item', 'StandardItemIdentification', 'ID'),
    quantity: numberValue(line?.InvoicedQuantity),
    unitCode: line?.InvoicedQuantity?.['@_unitCode'] ?? '',
    unitPrice: numberValue(at(line, 'Price', 'PriceAmount')),
    subtotal: numberValue(line?.LineExtensionAmount),
    taxes: asArray(line.TaxTotal).flatMap((total) => asArray(total?.TaxSubtotal).map((tax) => ({
      code: at(tax, 'TaxCategory', 'TaxScheme', 'ID'),
      name: at(tax, 'TaxCategory', 'TaxScheme', 'Name') || at(tax, 'TaxCategory', 'TaxScheme', 'ID') || 'Impuesto',
      rate: numberValue(at(tax, 'TaxCategory', 'Percent')),
      amount: numberValue(tax?.TaxAmount),
    }))),
  }));
}

function fieldStates(data, sourceType) {
  const states = {};
  for (const key of STATUS_FIELDS) {
    const value = data[key];
    const found = Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== '';
    states[key] = { status: found ? (sourceType === 'xml' ? 'extracted' : 'review') : 'missing', source: found ? sourceType : null };
  }
  return states;
}

export function extractXml(xml) {
  const invoice = attachedInvoice(xml);
  const taxes = xmlTaxRows(invoice);
  const items = xmlLines(invoice);
  const prepaidPayments = asArray(invoice.PrepaidPayment);
  const prepaidAmounts = prepaidPayments.map(payment => numberValue(at(payment, 'PaidAmount'))).filter(value => value != null);
  const data = {
    invoiceNumber: at(invoice, 'ID'),
    supplierName: at(invoice, 'AccountingSupplierParty', 'Party', 'PartyLegalEntity', 'RegistrationName')
      || at(invoice, 'AccountingSupplierParty', 'Party', 'PartyTaxScheme', 'RegistrationName')
      || at(invoice, 'AccountingSupplierParty', 'Party', 'PartyName', 'Name'),
    supplierNit: at(invoice, 'AccountingSupplierParty', 'Party', 'PartyTaxScheme', 'CompanyID')
      || at(invoice, 'AccountingSupplierParty', 'Party', 'PartyLegalEntity', 'CompanyID'),
    cufe: at(invoice, 'UUID'),
    issueDate: at(invoice, 'IssueDate'),
    dueDate: at(invoice, 'DueDate'),
    currency: at(invoice, 'DocumentCurrencyCode'),
    subtotal: numberValue(at(invoice, 'LegalMonetaryTotal', 'TaxExclusiveAmount'))
      ?? numberValue(at(invoice, 'LegalMonetaryTotal', 'LineExtensionAmount')),
    taxTotal: numberValue(at(invoice, 'TaxTotal', 'TaxAmount')),
    total: numberValue(at(invoice, 'LegalMonetaryTotal', 'PayableAmount'))
      ?? numberValue(at(invoice, 'LegalMonetaryTotal', 'TaxInclusiveAmount')),
    paymentDate: at(invoice, 'PaymentMeans', 'PaymentDate')
      || at(invoice, 'PrepaidPayment', 'ReceivedDate')
      || at(invoice, 'PrepaidPayment', 'PaidDate'),
    paymentReference: at(invoice, 'PaymentMeans', 'PaymentID') || at(invoice, 'PrepaidPayment', 'ID'),
    paymentAmount: prepaidAmounts.length ? prepaidAmounts.reduce((sum, amount) => sum + amount, 0) : null,
    paymentMethod: at(invoice, 'PaymentMeans', 'PaymentMeansCode') || at(invoice, 'PaymentMeans', 'InstructionNote'),
    taxes,
    items,
    description: items.map((item) => item.description).filter(Boolean).join('; '),
  };
  data.fieldStates = fieldStates(data, 'xml');
  return data;
}

function extractPaymentXml(xml) {
  const parsed = xmlParser.parse(xml);
  const paymentAmount = firstXmlValue(parsed, ['PaidAmount', 'PaymentAmount', 'TransactionAmount', 'InstructedAmount']);
  const data = {
    invoiceNumber: '',
    supplierName: firstXmlValue(parsed, ['SupplierName', 'VendorName', 'CreditorName', 'PayeeName', 'RegistrationName']),
    supplierNit: firstXmlValue(parsed, ['SupplierTaxID', 'CompanyID', 'TaxID']),
    cufe: '',
    issueDate: firstXmlValue(parsed, ['IssueDate']),
    dueDate: '',
    currency: firstXmlValue(parsed, ['DocumentCurrencyCode', 'CurrencyCode', '@_currencyID']),
    subtotal: null,
    taxTotal: null,
    total: null,
    paymentDate: firstXmlValue(parsed, ['PaymentDate', 'ReceivedDate', 'TransactionDate', 'IssueDate']),
    paymentReference: firstXmlValue(parsed, ['PaymentID', 'TransactionID', 'ReceiptNumber', 'PaymentReference', 'Reference', 'ID']),
    paymentAmount: paymentAmount ? moneyNumber(paymentAmount) : null,
    paymentMethod: firstXmlValue(parsed, ['PaymentMeansCode', 'PaymentMethod', 'PaymentType', 'TransactionType']),
    taxes: [],
    items: [],
    description: firstXmlValue(parsed, ['PaymentDescription', 'Description', 'Note']),
  };
  data.fieldStates = fieldStates(data, 'xml');
  return data;
}

function parsePdfDate(value) {
  const text = scalar(value);
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const local = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
  return local ? `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}` : '';
}

function pdfDate(text, labels) {
  for (const label of labels) {
    const match = text.match(new RegExp(`${label}\\s*[:\\-]?\\s*([^\\n\\r]{4,24})`, 'i'));
    if (match) {
      const date = parsePdfDate(match[1]);
      if (date) return date;
    }
  }
  return '';
}

function moneyNumber(value) {
  let text = scalar(value).replace(/[^\d,.-]/g, '');
  if (!text) return null;
  const comma = text.lastIndexOf(',');
  const dot = text.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    text = comma > dot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  } else if (comma >= 0) {
    text = /,\d{1,2}$/.test(text) ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  } else if (dot >= 0 && !/\.\d{1,2}$/.test(text)) {
    text = text.replace(/\./g, '');
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function labeledAmount(text, labels) {
  for (const label of labels) {
    const match = text.match(new RegExp(`${label}[^\\d\\n\\r]{0,16}([\\d][\\d., ]*)`, 'i'));
    if (match) {
      const value = moneyNumber(match[1]);
      if (value !== null) return value;
    }
  }
  return null;
}

function pdfLines(text) {
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const row = raw.trim();
    const labelled = row.match(/^(?:ITEM|PRODUCTO)\s*:\s*(.+?)\s*\|\s*(?:CANTIDAD|QTY)\s*:\s*([\d.,]+)\s*\|\s*(?:UNITARIO|UNIT)\s*:\s*([$\w., ]+)\s*\|\s*(?:IVA|IMPUESTO)\s*:\s*([$\w., ]+)\s*\|\s*(?:TOTAL)\s*:\s*([$\w., ]+)$/i);
    if (labelled) {
      const quantity = moneyNumber(labelled[2]);
      const unitPrice = moneyNumber(labelled[3]);
      lines.push({ lineNumber: String(lines.length + 1), description: labelled[1].trim(), itemCode: '', quantity, unitCode: '94', unitPrice, subtotal: quantity !== null && unitPrice !== null ? quantity * unitPrice : moneyNumber(labelled[5]), taxes: [{ name: 'IVA', code: '01', rate: null, amount: moneyNumber(labelled[4]) }] });
      continue;
    }
    const tabular = row.match(/^\s*(\d{1,3})\s*[|;\t]\s*(.{3,80}?)\s*[|;\t]\s*([\d.,]+)\s*[|;\t]\s*[$ ]?([\d.,]+)\s*[|;\t]\s*[$ ]?([\d.,]+)\s*[|;\t]\s*[$ ]?([\d.,]+)\s*$/);
    if (tabular) {
      const quantity = moneyNumber(tabular[3]);
      const unitPrice = moneyNumber(tabular[4]);
      lines.push({ lineNumber: tabular[1], description: tabular[2].trim(), itemCode: '', quantity, unitCode: '', unitPrice, subtotal: quantity !== null && unitPrice !== null ? quantity * unitPrice : moneyNumber(tabular[6]), taxes: [{ name: 'IVA', code: '01', rate: null, amount: moneyNumber(tabular[5]) }] });
    }
  }
  return lines;
}

export function extractPdfText(text, { ocr = false } = {}) {
  const cleaned = text.replace(/\u0000/g, '').replace(/[ \t]+/g, ' ');
  const isPaymentProof = /comprobante\s+de\s+pago|recibo\s+de\s+pago|payment\s+receipt|transaction\s+receipt/i.test(cleaned);
  const numberMatch = cleaned.match(/(?:factura(?:\s+electr[oó]nica)?(?:\s+de\s+venta)?\s*(?:n(?:[úu]mero|[°ºo.]|o\.)?\s*)?|n[úu]mero\s+de\s+factura\s*[:#]?\s*)([A-Z]{0,5}[- ]?\d{2,}(?:[-/][A-Z0-9-]+)*)/i);
  const nitMatch = cleaned.match(/\b(?:NIT|RUT)\s*(?:del\s+proveedor)?\s*[:#]?\s*([\d.]{6,15}\s*-\s*[\dkK])\b/i)
    || cleaned.match(/\bNIT\s*[:#]?\s*([\d.]{6,15})\b/i);
  const cufeMatch = cleaned.match(/\b(?:CUFE|CUDE)\s*[:#]?\s*([a-f\d]{64,128})\b/i);
  const nameMatch = cleaned.match(/(?:raz[oó]n\s+social|proveedor|vendedor|emisor|comercio|beneficiario)\s*[:\-]\s*([^\n\r]{3,100})/i);
  const subtotal = labeledAmount(cleaned, ['subtotal', 'valor\\s+antes\\s+de\\s+impuestos', 'base\\s+gravable']);
  const rateMatch = cleaned.match(/\bIVA\s*(\d+(?:[.,]\d+)?)\s*%/i);
  const ivaRate = rateMatch ? moneyNumber(rateMatch[1]) : null;
  const taxes = [];
  const ivaMatch = cleaned.match(/\bIVA\s*(?:\d+(?:[.,]\d+)?\s*%)?\s*[:$]?\s*([$]?\s*[\d][\d., ]*)/i)
    || cleaned.match(/\bvalor\s+IVA\s*[:$]?\s*([$]?\s*[\d][\d., ]*)/i);
  const iva = ivaMatch ? moneyNumber(ivaMatch[1]) : null;
  if (iva !== null) taxes.push({ code: '01', name: 'IVA', rate: ivaRate, taxableAmount: subtotal, amount: iva });
  const items = pdfLines(cleaned).map((item) => ({
    ...item,
    taxes: item.taxes.map((tax) => ({ ...tax, rate: tax.rate ?? ivaRate })),
  }));
  const data = {
    invoiceNumber: numberMatch?.[1]?.replace(/\s/g, '') ?? '',
    supplierName: nameMatch?.[1]?.trim().split(/\s{2,}|\|/)[0] ?? '',
    supplierNit: nitMatch?.[1]?.replace(/\s/g, '') ?? '',
    cufe: cufeMatch?.[1] ?? '',
    issueDate: pdfDate(cleaned, ['fecha\\s+de\\s+emisi[oó]n', 'fecha\\s+factura', 'fecha']),
    dueDate: pdfDate(cleaned, ['fecha\\s+de\\s+vencimiento', 'vencimiento', 'fecha\\s+l[ií]mite\\s+de\\s+pago']),
    currency: /\bUSD\b|US\$/i.test(cleaned) ? 'USD' : (/\bCOP\b|\$/.test(cleaned) ? 'COP' : ''),
    subtotal,
    taxTotal: labeledAmount(cleaned, ['total\\s+impuestos', 'impuestos\\s+totales']) ?? (iva ?? null),
    total: labeledAmount(cleaned, ['total\\s+a\\s+pagar', 'valor\\s+total', 'total\\s+factura', '\\bTOTAL\\b']),
    paymentDate: pdfDate(cleaned, ['fecha\\s+(?:de\\s+)?pago', 'fecha\\s+de\\s+transacci[oó]n', 'fecha\\s+(?:del\\s+)?comprobante'])
      || (isPaymentProof ? pdfDate(cleaned, ['fecha\\s+de\\s+emisi[oó]n', 'fecha\\s+factura', '\\bfecha\\b']) : ''),
    paymentReference: cleaned.match(/(?:n(?:[úu]mero|[°ºo.]|o\.)?\s*(?:de\s*)?(?:comprobante|recibo|transacci[oó]n|referencia)|(?:comprobante|recibo|referencia)\s*(?:n(?:[°ºo.]|o\.)?\s*)?)\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{2,})/i)?.[1] ?? '',
    paymentAmount: labeledAmount(cleaned, ['(?:valor|monto|total)\\s+(?:efectivamente\\s+)?pagado', 'importe\\s+pagado', 'valor\\s+de\\s+la\\s+transacci[oó]n', 'total\\s+de\\s+la\\s+transacci[oó]n'])
      ?? labeledAmount(cleaned, ['total\\s+a\\s+pagar', 'valor\\s+total', 'total\\s+factura', '\\bTOTAL\\b']),
    paymentMethod: cleaned.match(/(?:medio|forma|m[eé]todo)\s+de\s+pago\s*[:\-]?\s*([^\n\r]{2,60})/i)?.[1]?.trim() ?? '',
    taxes,
    items,
    description: items.map((item) => item.description).filter(Boolean).join('; '),
  };
  data.fieldStates = fieldStates(data, ocr ? 'pdf_ocr' : 'pdf_text');
  const explicitPaymentAmount = labeledAmount(cleaned, ['(?:valor|monto|total)\\s+(?:efectivamente\\s+)?pagado', 'importe\\s+pagado', 'valor\\s+de\\s+la\\s+transacci[oó]n', 'total\\s+de\\s+la\\s+transacci[oó]n']);
  for (const key of PAYMENT_FIELDS) {
    const value = key === 'paymentAmount' ? (explicitPaymentAmount ?? data.total) : data[key];
    data.fieldStates[key] = {
      status: value !== null && value !== undefined && value !== '' ? 'review' : 'missing',
      source: value !== null && value !== undefined && value !== '' ? (key === 'paymentAmount' && explicitPaymentAmount == null ? 'document_total' : (ocr ? 'pdf_ocr' : 'pdf_text')) : null,
    };
  }
  data.paymentAmount = explicitPaymentAmount ?? data.total;
  return data;
}

export class PdfPasswordRequiredError extends Error {
  constructor(incorrect = false) {
    super(incorrect ? 'La contraseña del PDF no es correcta.' : 'Este PDF está protegido. Ingresa su contraseña para continuar.');
    this.name = 'PdfPasswordRequiredError';
    this.code = 'PDF_PASSWORD_REQUIRED';
    this.incorrect = incorrect;
  }
}

export async function extractPdf(buffer, dataDir, { password } = {}) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfModulePath = fileURLToPath(import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
  const standardFontDataUrl = `${path.resolve(path.dirname(pdfModulePath), '..', '..', 'standard_fonts').replace(/\\/g, '/')}/`;
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer), standardFontDataUrl, useWorkerFetch: false, isEvalSupported: false, ...(password ? { password } : {}) });
  let pdf;
  try {
    pdf = await loadingTask.promise;
  } catch (error) {
    if (error?.name === 'PasswordException' || error?.code === 1 || error?.code === 2) {
      throw new PdfPasswordRequiredError(Boolean(password) || error.code === 2);
    }
    throw error;
  }
  try {
    const pages = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const lines = [];
      let previousY = null;
      for (const item of content.items) {
        if (!('str' in item) || !item.str) continue;
        const y = item.transform?.[5] ?? previousY;
        if (lines.length && previousY !== null && y !== null && Math.abs(previousY - y) > 1.5) lines.push('\n');
        else if (lines.length && lines.at(-1) !== '\n') lines.push(' ');
        lines.push(item.str);
        previousY = y;
      }
      pages.push({ page, text: lines.join('') });
    }
    const embeddedText = pages.map((page) => page.text).join('\n').trim();
    if (embeddedText.replace(/\s/g, '').length >= 35) {
      const data = extractPdfText(embeddedText);
      data.sourceType = 'pdf_text';
      data.extractionNotes = [];
      return data;
    }

    const { createCanvas } = await import('@napi-rs/canvas');
    const { createWorker } = await import('tesseract.js');
    const worker = await createWorker('spa', 1, {
      langPath: spanishData.langPath,
      gzip: true,
      cachePath: path.join(dataDir, 'ocr-cache'),
    });
    try {
      const ocrText = [];
      for (const { page } of pages) {
        const viewport = page.getViewport({ scale: 1.75 });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
        const result = await worker.recognize(await canvas.encode('png'));
        ocrText.push(result.data.text);
      }
      const data = extractPdfText(ocrText.join('\n'), { ocr: true });
      data.sourceType = 'pdf_ocr';
      data.extractionNotes = ['El PDF no contenía texto embebido suficiente; se renderizó y procesó localmente con OCR español. Verifique todos los campos.'];
      return data;
    } finally {
      await worker.terminate();
    }
  } finally {
    await loadingTask.destroy();
  }
}

export async function extractInvoice(file, dataDir, options = {}) {
  const extension = path.extname(file.originalname).toLowerCase();
  if (extension === '.xml' || file.mimetype === 'application/xml' || file.mimetype === 'text/xml') {
    const data = extractXml(file.buffer.toString('utf8'));
    data.sourceType = 'xml';
    data.extractionNotes = [];
    return data;
  }
  if (extension === '.pdf' || file.mimetype === 'application/pdf') return extractPdf(file.buffer, dataDir, options);
  throw new Error('Formato no compatible. Cargue un XML o PDF de factura.');
}

export async function extractPaymentProof(file, dataDir, options = {}) {
  const extension = path.extname(file.originalname).toLowerCase();
  let data;
  if (extension === '.xml' || file.mimetype === 'application/xml' || file.mimetype === 'text/xml') {
    const xml = file.buffer.toString('utf8');
    try {
      data = extractXml(xml);
    } catch {
      data = extractPaymentXml(xml);
    }
    data.sourceType = 'xml';
    data.extractionNotes = [];
  } else if (extension === '.pdf' || file.mimetype === 'application/pdf') {
    data = await extractPdf(file.buffer, dataDir, options);
  } else {
    throw new Error('Formato no compatible. Cargue un comprobante PDF o XML.');
  }
  const paymentDate = data.paymentDate || '';
  const paymentReference = data.paymentReference || data.invoiceNumber || '';
  const paymentAmount = data.paymentAmount ?? data.total ?? null;
  const fieldStates = { ...data.fieldStates };
  for (const [key, value, fallbackSource] of [
    ['paymentDate', paymentDate, data.paymentDate ? null : 'document_date'],
    ['paymentReference', paymentReference, data.paymentReference ? null : (data.invoiceNumber ? 'document_number' : null)],
    ['paymentAmount', paymentAmount, data.paymentAmount == null || data.fieldStates?.paymentAmount?.source === 'document_total' ? 'document_total' : null],
  ]) {
    fieldStates[key] = {
      status: value !== null && value !== undefined && value !== '' ? 'review' : 'missing',
      source: value !== null && value !== undefined && value !== '' ? fallbackSource || data.sourceType : null,
    };
  }
  return { ...data, paymentDate, paymentReference, paymentAmount, fieldStates };
}

export function withReceivedDateFallback(extraction, receivedAt) {
  if (extraction.paymentDate) return extraction;
  const paymentDate = String(receivedAt || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) return extraction;
  return {
    ...extraction,
    paymentDate,
    fieldStates: { ...extraction.fieldStates, paymentDate: { status: 'review', source: 'gmail_received_at' } },
  };
}
