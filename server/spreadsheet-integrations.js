import crypto from 'node:crypto';
import express from 'express';
import { getGoogleMailConnection } from './database.js';
import {
  consumeSpreadsheetOAuthState,
  deleteSpreadsheetConnection,
  getSpreadsheetConnection,
  saveSpreadsheetConnection,
  saveSpreadsheetOAuthState,
  updateSpreadsheetSync,
} from './spreadsheet-store.js';

const GOOGLE = 'google';
const ledgerSheet = 'Registro de compras';
const invoiceHeaders = [
  'TraceBill ID', 'N° de documento', 'Proveedor', 'NIT / RUT', 'CUFE', 'Fecha de emisión', 'Vencimiento',
  'Subtotal', 'Impuestos', 'Total del documento', 'Moneda', 'Categoría', 'Responsable', 'Estado de revisión', 'Origen',
  'Tipo de documento', 'Estado de pago', 'Valor pagado', 'Saldo pendiente', 'Medio de pago', 'Conceptos de la compra',
];

function organizationId() {
  return process.env.TRACEBILL_ORGANIZATION_ID || 'local-demo';
}

function appUrl() {
  return (process.env.TRACEBILL_APP_URL || 'http://localhost:5173').replace(/\/$/, '');
}

function redirectUri() {
  return process.env.GOOGLE_SHEETS_REDIRECT_URI || `${appUrl()}/api/integrations/spreadsheets/google/callback`;
}

function encryptionKey() {
  const encoded = process.env.SPREADSHEET_TOKEN_ENCRYPTION_KEY || process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || '';
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) throw new Error('SPREADSHEET_TOKEN_ENCRYPTION_KEY debe ser una clave base64 de 32 bytes.');
  return key;
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString('base64url')).join('.');
}

function decrypt(value) {
  const [ivPart, tagPart, dataPart] = String(value || '').split('.');
  if (!ivPart || !tagPart || !dataPart) throw new Error('El token de Google Sheets no tiene un formato válido.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

function missingConfiguration() {
  const missing = [];
  if (!process.env.SPREADSHEET_TOKEN_ENCRYPTION_KEY && !process.env.GOOGLE_TOKEN_ENCRYPTION_KEY) {
    missing.push('GOOGLE_TOKEN_ENCRYPTION_KEY');
  } else {
    try { encryptionKey(); } catch (error) { missing.push(error.message); }
  }
  if (!process.env.GOOGLE_OAUTH_CLIENT_ID) missing.push('GOOGLE_OAUTH_CLIENT_ID');
  if (!process.env.GOOGLE_OAUTH_CLIENT_SECRET) missing.push('GOOGLE_OAUTH_CLIENT_SECRET');
  return missing;
}

function appAvailable() {
  return process.env.NODE_ENV !== 'production';
}

function jsonValues(rows) {
  return rows.map(row => row.map(value => value == null ? '' : value));
}

function invoiceRow(invoice) {
  return [
    invoice.id,
    invoice.invoiceNumber,
    invoice.supplierName,
    invoice.supplierNit,
    invoice.cufe,
    invoice.issueDate,
    invoice.paymentStatus === 'paid' ? '' : invoice.dueDate,
    invoice.subtotal,
    invoice.taxTotal,
    invoice.total,
    invoice.currency || 'COP',
    invoice.category,
    invoice.owner,
    invoice.status,
    invoice.sourceEmail ? `Correo: ${invoice.sourceEmail}` : invoice.sourceType || 'Manual',
    invoice.documentType === 'receipt' ? 'Recibo / comprobante' : 'Factura de compra',
    invoice.paymentStatus === 'paid' ? 'Pagada' : invoice.paymentStatus === 'partial' ? 'Pago parcial' : 'Pendiente de pago',
    Number(invoice.amountPaid || 0),
    Math.max(0, Number(invoice.total || 0) - Number(invoice.amountPaid || 0)),
    invoice.paymentMethod,
    (invoice.items || []).map(item => {
      const details = [item.description, item.quantity == null ? '' : `cantidad ${item.quantity}`, item.unitPrice == null ? '' : `unitario ${item.unitPrice}`, item.subtotal == null ? '' : `subtotal ${item.subtotal}`].filter(Boolean);
      return details.join(' · ');
    }).join('\n') || invoice.description,
  ];
}

function errorMessage(payload, response) {
  return payload?.error?.message || payload?.error_description || payload?.message || `Google respondió con estado ${response.status}.`;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let payload = {};
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = { message: text }; }
  }
  if (!response.ok) throw new Error(errorMessage(payload, response));
  return payload;
}

async function googleRequest(accessToken, url, method = 'GET', body) {
  return requestJson(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function googleAccessToken(connection) {
  const refreshToken = decrypt(connection.encryptedRefreshToken);
  const response = await requestJson('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
      client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!response.access_token) throw new Error('Google no entregó un token de acceso para la hoja.');
  return response.access_token;
}

function tableFormatRequests(sheetId, columnCount) {
  return [
    {
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount',
      },
    },
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { backgroundColor: { red: 0.09, green: 0.39, blue: 0.29 }, textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } } } },
        fields: 'userEnteredFormat.backgroundColor,userEnteredFormat.textFormat',
      },
    },
    {
      setBasicFilter: {
        filter: { range: { sheetId, startRowIndex: 0, endColumnIndex: columnCount } },
      },
    },
    {
      autoResizeDimensions: {
        dimensions: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: columnCount },
      },
    },
  ];
}

async function googleWriteValues(accessToken, spreadsheetId, range, values, method = 'PUT') {
  const encodedRange = encodeURIComponent(range);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodedRange}?valueInputOption=RAW`;
  return googleRequest(accessToken, url, method, { values });
}

async function googleAppendValues(accessToken, spreadsheetId, range, values) {
  const encodedRange = encodeURIComponent(range);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodedRange}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  return googleRequest(accessToken, url, 'POST', { values });
}

async function googleColumnValues(accessToken, spreadsheetId, sheetName) {
  const range = encodeURIComponent(`'${sheetName}'!A:A`);
  const result = await googleRequest(accessToken, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}`);
  return result.values || [];
}

async function googleSyncRows(accessToken, connection, sheetName, width, rows) {
  if (!rows.length) return;
  const columnValues = await googleColumnValues(accessToken, connection.workbookId, sheetName);
  const existingRows = new Map(columnValues.slice(1).map((cells, index) => [String(cells[0]), index + 2]));
  const lastColumn = String.fromCharCode(64 + width);
  const updates = [];
  const appends = [];
  for (const row of rows) {
    const rowNumber = existingRows.get(String(row[0]));
    if (rowNumber) updates.push({ range: `'${sheetName}'!A${rowNumber}:${lastColumn}${rowNumber}`, values: [row] });
    else appends.push(row);
  }
  if (updates.length) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.workbookId)}/values:batchUpdate`;
    await googleRequest(accessToken, url, 'POST', { valueInputOption: 'RAW', data: updates });
  }
  if (appends.length) await googleAppendValues(accessToken, connection.workbookId, `'${sheetName}'!A:${lastColumn}`, appends);
}

async function createGoogleWorkbook(accessToken, invoices) {
  const created = await googleRequest(accessToken, 'https://sheets.googleapis.com/v4/spreadsheets', 'POST', {
    properties: { title: 'TraceBill - Registro de compras' },
    sheets: [
      { properties: { title: ledgerSheet, gridProperties: { frozenRowCount: 1 } } },
    ],
  });
  const [invoiceSheet] = created.sheets || [];
  if (!created.spreadsheetId || !invoiceSheet?.properties?.sheetId) {
    throw new Error('Google creó el libro sin devolver la hoja de registro esperada.');
  }
  await googleRequest(accessToken, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}:batchUpdate`, 'POST', {
    requests: tableFormatRequests(invoiceSheet.properties.sheetId, invoiceHeaders.length),
  });
  const invoiceLastColumn = String.fromCharCode(64 + invoiceHeaders.length);
  await googleWriteValues(accessToken, created.spreadsheetId, `'${ledgerSheet}'!A1:${invoiceLastColumn}1`, [invoiceHeaders]);
  const invoiceRows = jsonValues(invoices.map(invoiceRow));
  if (invoiceRows.length) await googleAppendValues(accessToken, created.spreadsheetId, `'${ledgerSheet}'!A:${invoiceLastColumn}`, invoiceRows);
  return { workbookId: created.spreadsheetId, workbookUrl: created.spreadsheetUrl, workbookMetadata: {} };
}

async function syncGoogleInvoices(accessToken, connection, invoices, allInvoices) {
  const workbookUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.workbookId)}`;
  const workbook = await googleRequest(accessToken, `${workbookUrl}?fields=sheets.properties(sheetId,title)`);
  const sheets = workbook.sheets || [];
  let ledger = sheets.find(sheet => sheet.properties?.title === ledgerSheet);
  const legacyInvoiceSheet = sheets.find(sheet => sheet.properties?.title === 'Facturas');
  let migratedLegacyWorkbook = false;
  if (!ledger && legacyInvoiceSheet) {
    await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: [{
      updateSheetProperties: { properties: { sheetId: legacyInvoiceSheet.properties.sheetId, title: ledgerSheet }, fields: 'title' },
    }] });
    ledger = { properties: { ...legacyInvoiceSheet.properties, title: ledgerSheet } };
    migratedLegacyWorkbook = true;
  }
  if (!ledger) {
    const created = await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: [{ addSheet: { properties: { title: ledgerSheet, gridProperties: { frozenRowCount: 1 } } } }] });
    const sheetId = created.replies?.[0]?.addSheet?.properties?.sheetId;
    if (sheetId == null) throw new Error('No se pudo preparar la hoja única de registro en Google Sheets.');
    ledger = { properties: { sheetId, title: ledgerSheet } };
  }
  const obsoleteSheets = sheets.filter(sheet => ['Facturas', 'Productos y servicios'].includes(sheet.properties?.title)
    && sheet.properties?.sheetId !== ledger.properties.sheetId);
  if (obsoleteSheets.length) await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', {
    requests: obsoleteSheets.map(sheet => ({ updateSheetProperties: {
      properties: {
        sheetId: sheet.properties.sheetId,
        title: sheet.properties.title === 'Productos y servicios' ? 'Detalle anterior (oculto)' : 'Registro anterior (oculto)',
        hiddenByUser: true,
      },
      fields: 'title,hiddenByUser',
    } })),
  });
  await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: tableFormatRequests(ledger.properties.sheetId, invoiceHeaders.length).filter(request => !request.setBasicFilter) });
  const lastColumn = String.fromCharCode(64 + invoiceHeaders.length);
  await googleWriteValues(accessToken, connection.workbookId, `'${ledgerSheet}'!A1:${lastColumn}1`, [invoiceHeaders]);
  const rows = jsonValues((migratedLegacyWorkbook ? allInvoices : invoices).map(invoiceRow));
  await googleSyncRows(accessToken, connection, ledgerSheet, invoiceHeaders.length, rows);
}

function stateHash(state) {
  return crypto.createHash('sha256').update(state).digest('hex');
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function providerStatus(connection) {
  const missing = missingConfiguration();
  return {
    id: GOOGLE,
    name: 'Google Sheets',
    configured: missing.length === 0,
    missing,
    connected: Boolean(connection),
    email: connection?.email || null,
    connectedAt: connection?.connectedAt || null,
    workbookId: connection?.workbookId || null,
    workbookUrl: connection?.workbookUrl || null,
    lastSyncAt: connection?.lastSyncAt || null,
    lastError: connection?.lastError || null,
  };
}

function integrationUnavailable(response) {
  if (appAvailable()) return false;
  response.status(503).json({ error: 'Las hojas externas requieren una sesión autenticada y asociada a una organización antes de habilitarse en producción.' });
  return true;
}

async function callbackForGoogle(request, response, listInvoices) {
  const state = String(request.query.state || '');
  const pending = state ? consumeSpreadsheetOAuthState(stateHash(state)) : null;
  if (!pending || pending.provider !== GOOGLE) return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=invalid_state`);
  if (request.query.error) return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=denied`);
  if (!request.query.code) return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=oauth_failed`);

  try {
    const organization = pending.organizationId;
    const existing = getSpreadsheetConnection(organization, GOOGLE);
    const mailbox = getGoogleMailConnection(organization);
    const tokens = await requestJson('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
        client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
        code: String(request.query.code),
        redirect_uri: redirectUri(),
        grant_type: 'authorization_code',
      }),
    });
    if (!tokens.access_token) throw new Error('Google no entregó un token de acceso.');
    const profile = await googleRequest(tokens.access_token, 'https://www.googleapis.com/oauth2/v2/userinfo');
    const email = profile.email || existing?.email || null;
    if (mailbox?.email && normalizeEmail(mailbox.email) !== normalizeEmail(email)) {
      return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=account_mismatch`);
    }

    const refreshToken = tokens.refresh_token || (existing ? decrypt(existing.encryptedRefreshToken) : '');
    if (!refreshToken) throw new Error('Google no entregó acceso persistente. Revoca el acceso de TraceBill y vuelve a conectar.');
    const sameConnectedAccount = existing && normalizeEmail(existing.email) === normalizeEmail(email);
    const workbook = sameConnectedAccount
      ? { workbookId: existing.workbookId, workbookUrl: existing.workbookUrl, workbookMetadata: existing.workbookMetadata }
      : await createGoogleWorkbook(tokens.access_token, listInvoices());
    saveSpreadsheetConnection({
      organizationId: organization,
      provider: GOOGLE,
      email,
      encryptedRefreshToken: encrypt(refreshToken),
      ...workbook,
    });
    return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=connected`);
  } catch (error) {
    console.error('Google Sheets connection failed:', error.message);
    return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=google_failed`);
  }
}

export function createSpreadsheetIntegrationsRouter({ listInvoices }) {
  const router = express.Router();

  router.get('/status', (request, response) => {
    if (integrationUnavailable(response)) return;
    const connection = getSpreadsheetConnection(organizationId(), GOOGLE);
    response.json({ available: true, providers: { [GOOGLE]: providerStatus(connection) } });
  });

  router.get('/google/start', (request, response) => {
    if (integrationUnavailable(response)) return;
    const missing = missingConfiguration();
    if (missing.length) return response.status(503).json({ error: `Falta configurar: ${missing.join(', ')}.` });
    const state = crypto.randomBytes(32).toString('base64url');
    const organization = organizationId();
    saveSpreadsheetOAuthState(stateHash(state), organization, GOOGLE, Date.now() + 10 * 60 * 1000);
    const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const mailbox = getGoogleMailConnection(organization);
    authorization.search = new URLSearchParams({
      client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
      redirect_uri: redirectUri(),
      response_type: 'code',
      scope: 'openid email https://www.googleapis.com/auth/drive.file',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      ...(mailbox?.email ? { login_hint: mailbox.email } : {}),
      state,
    }).toString();
    response.redirect(authorization.toString());
  });

  router.get('/google/callback', (request, response) => callbackForGoogle(request, response, listInvoices));

  router.post('/sync', async (request, response) => {
    if (integrationUnavailable(response)) return;
    const connection = getSpreadsheetConnection(organizationId(), GOOGLE);
    if (!connection) return response.status(409).json({ error: 'Conecta primero Google Sheets.' });
    const allInvoices = listInvoices();
    const invoiceNumbers = Array.isArray(request.body?.invoiceNumbers)
      ? new Set(request.body.invoiceNumbers.map(value => String(value)))
      : null;
    const invoices = invoiceNumbers
      ? allInvoices.filter(invoice => invoiceNumbers.has(String(invoice.invoiceNumber)))
      : allInvoices;
    try {
      const token = await googleAccessToken(connection);
      await syncGoogleInvoices(token, connection, invoices, allInvoices);
      updateSpreadsheetSync(connection.organizationId, GOOGLE);
      response.json({ results: [{ provider: GOOGLE, ok: true, invoices: invoices.length }] });
    } catch (error) {
      updateSpreadsheetSync(connection.organizationId, GOOGLE, error.message);
      response.json({ results: [{ provider: GOOGLE, ok: false, error: error.message }] });
    }
  });

  router.delete('/google', (request, response) => {
    if (integrationUnavailable(response)) return;
    deleteSpreadsheetConnection(organizationId(), GOOGLE);
    response.status(204).end();
  });

  return router;
}
