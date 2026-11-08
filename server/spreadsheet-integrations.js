import crypto from 'node:crypto';
import express from 'express';
import {
  consumeSpreadsheetOAuthState,
  deleteSpreadsheetConnection,
  getSpreadsheetConnection,
  listSpreadsheetConnections,
  saveSpreadsheetConnection,
  saveSpreadsheetOAuthState,
  updateSpreadsheetSync,
} from './spreadsheet-store.js';
import { createInvoiceWorkbookTemplate } from './xlsx-template.js';

const GOOGLE = 'google';
const MICROSOFT = 'microsoft';
const invoiceHeaders = [
  'TraceBill ID', 'N° factura', 'Proveedor', 'NIT / RUT', 'CUFE', 'Emisión', 'Vencimiento',
  'Subtotal', 'Impuestos', 'Total', 'Moneda', 'Categoría', 'Responsable', 'Estado', 'Origen',
];
const itemHeaders = [
  'TraceBill línea ID', 'TraceBill ID', 'N° factura', 'Proveedor', 'Línea', 'Producto o servicio',
  'Cantidad', 'Valor unitario', 'Impuesto', 'Subtotal', 'Moneda',
];

function organizationId() {
  return process.env.TRACEBILL_ORGANIZATION_ID || 'local-demo';
}

function appUrl() {
  return (process.env.TRACEBILL_APP_URL || 'http://localhost:5173').replace(/\/$/, '');
}

function redirectUri(provider) {
  const setting = provider === GOOGLE ? process.env.GOOGLE_SHEETS_REDIRECT_URI : process.env.MICROSOFT_EXCEL_REDIRECT_URI;
  return setting || `${appUrl()}/api/integrations/spreadsheets/${provider}/callback`;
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
  if (!ivPart || !tagPart || !dataPart) throw new Error('El token de la hoja conectada no tiene un formato válido.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

function providerMissing(provider) {
  const missing = [];
  if (!process.env.SPREADSHEET_TOKEN_ENCRYPTION_KEY && !process.env.GOOGLE_TOKEN_ENCRYPTION_KEY) {
    missing.push('SPREADSHEET_TOKEN_ENCRYPTION_KEY');
  } else {
    try { encryptionKey(); } catch (error) { missing.push(error.message); }
  }
  if (provider === GOOGLE) {
    if (!process.env.GOOGLE_OAUTH_CLIENT_ID) missing.push('GOOGLE_OAUTH_CLIENT_ID');
    if (!process.env.GOOGLE_OAUTH_CLIENT_SECRET) missing.push('GOOGLE_OAUTH_CLIENT_SECRET');
  } else {
    if (!process.env.MICROSOFT_OAUTH_CLIENT_ID) missing.push('MICROSOFT_OAUTH_CLIENT_ID');
    if (!process.env.MICROSOFT_OAUTH_CLIENT_SECRET) missing.push('MICROSOFT_OAUTH_CLIENT_SECRET');
  }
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
    invoice.dueDate,
    invoice.subtotal,
    invoice.taxTotal,
    invoice.total,
    invoice.currency || 'COP',
    invoice.category,
    invoice.owner,
    invoice.status,
    invoice.sourceEmail ? `Correo: ${invoice.sourceEmail}` : invoice.sourceType || 'Manual',
  ];
}

function itemRows(invoice) {
  return (invoice.items || []).map((item, index) => [
    `${invoice.id}:${item.lineNumber || index + 1}`,
    invoice.id,
    invoice.invoiceNumber,
    invoice.supplierName,
    item.lineNumber || index + 1,
    item.description,
    item.quantity,
    item.unitPrice,
    (item.taxes || []).reduce((sum, tax) => sum + Number(tax.amount || 0), 0),
    item.subtotal,
    invoice.currency || 'COP',
  ]);
}

function errorMessage(payload, response) {
  return payload?.error?.message || payload?.error_description || payload?.message || `El proveedor respondió con estado ${response.status}.`;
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

async function microsoftRequest(accessToken, pathOrUrl, method = 'GET', body, extraHeaders = {}) {
  const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `https://graph.microsoft.com/v1.0${pathOrUrl}`;
  return requestJson(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...extraHeaders,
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

function microsoftTenant() {
  return process.env.MICROSOFT_TENANT_ID || 'organizations';
}

async function microsoftAccessToken(connection) {
  const refreshToken = decrypt(connection.encryptedRefreshToken);
  const response = await requestJson(`https://login.microsoftonline.com/${encodeURIComponent(microsoftTenant())}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.MICROSOFT_OAUTH_CLIENT_ID,
      client_secret: process.env.MICROSOFT_OAUTH_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      scope: 'offline_access User.Read Files.ReadWrite',
    }),
  });
  if (!response.access_token) throw new Error('Microsoft no entregó un token de acceso para el libro.');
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
    if (rowNumber) {
      updates.push({ range: `'${sheetName}'!A${rowNumber}:${lastColumn}${rowNumber}`, values: [row] });
    } else {
      appends.push(row);
    }
  }
  if (updates.length) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.workbookId)}/values:batchUpdate`;
    await googleRequest(accessToken, url, 'POST', { valueInputOption: 'RAW', data: updates });
  }
  if (appends.length) {
    await googleAppendValues(accessToken, connection.workbookId, `'${sheetName}'!A:${lastColumn}`, appends);
  }
}

async function createGoogleWorkbook(accessToken, invoices) {
  const created = await googleRequest(accessToken, 'https://sheets.googleapis.com/v4/spreadsheets', 'POST', {
    properties: { title: 'TraceBill - Facturas' },
    sheets: [
      { properties: { title: 'Facturas', gridProperties: { frozenRowCount: 1 } } },
      { properties: { title: 'Productos y servicios', gridProperties: { frozenRowCount: 1 } } },
    ],
  });
  const [invoiceSheet, itemsSheet] = created.sheets || [];
  if (!created.spreadsheetId || !invoiceSheet?.properties?.sheetId || !itemsSheet?.properties?.sheetId) {
    throw new Error('Google creó el documento sin devolver las dos hojas esperadas.');
  }
  await googleRequest(accessToken, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}:batchUpdate`, 'POST', {
    requests: [
      ...tableFormatRequests(invoiceSheet.properties.sheetId, invoiceHeaders.length),
      ...tableFormatRequests(itemsSheet.properties.sheetId, itemHeaders.length),
    ],
  });
  await googleWriteValues(accessToken, created.spreadsheetId, 'Facturas!A1:O1', [invoiceHeaders]);
  await googleWriteValues(accessToken, created.spreadsheetId, "'Productos y servicios'!A1:K1", [itemHeaders]);
  const invoiceRows = jsonValues(invoices.map(invoiceRow));
  const detailsRows = jsonValues(invoices.flatMap(itemRows));
  if (invoiceRows.length) await googleAppendValues(accessToken, created.spreadsheetId, 'Facturas!A:O', invoiceRows);
  if (detailsRows.length) await googleAppendValues(accessToken, created.spreadsheetId, "'Productos y servicios'!A:K", detailsRows);
  return { workbookId: created.spreadsheetId, workbookUrl: created.spreadsheetUrl, workbookMetadata: {} };
}

function crcTemplateRows(invoiceHeadersForXlsx, itemHeadersForXlsx) {
  return createInvoiceWorkbookTemplate(invoiceHeadersForXlsx, itemHeadersForXlsx);
}

async function graphAddRows(accessToken, fileId, tableId, rows) {
  if (!rows.length) return;
  await microsoftRequest(accessToken, `/me/drive/items/${encodeURIComponent(fileId)}/workbook/tables/${encodeURIComponent(tableId)}/rows/add`, 'POST', {
    values: jsonValues(rows),
  });
}

async function graphCreateTable(accessToken, fileId, address) {
  const result = await microsoftRequest(accessToken, `/me/drive/items/${encodeURIComponent(fileId)}/workbook/tables/add`, 'POST', {
    address,
    hasHeaders: true,
  });
  if (!result.id) throw new Error(`Excel no devolvió el identificador de la tabla ${address}.`);
  return result.id;
}

async function createMicrosoftWorkbook(accessToken, invoices) {
  const buffer = crcTemplateRows(invoiceHeaders, itemHeaders);
  const filename = `TraceBill-Facturas-${Date.now()}.xlsx`;
  const uploadUrl = `https://graph.microsoft.com/v1.0/me/drive/root:/${encodeURIComponent(filename)}:/content`;
  const uploaded = await requestJson(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
    body: buffer,
  });
  if (!uploaded.id || !uploaded.webUrl) throw new Error('OneDrive no devolvió los datos del libro creado.');
  const fileId = uploaded.id;
  const invoiceTableId = await graphCreateTable(accessToken, fileId, 'Facturas!A1:O1');
  const itemsTableId = await graphCreateTable(accessToken, fileId, "'Productos y servicios'!A1:K1");
  const invoiceValues = invoices.map(invoiceRow);
  const itemValues = invoices.flatMap(itemRows);
  await graphAddRows(accessToken, fileId, invoiceTableId, invoiceValues);
  await graphAddRows(accessToken, fileId, itemsTableId, itemValues);
  return {
    workbookId: fileId,
    workbookUrl: uploaded.webUrl,
    workbookMetadata: { invoiceTableId, itemsTableId },
  };
}

async function graphRows(accessToken, fileId, tableId) {
  let url = `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(fileId)}/workbook/tables/${encodeURIComponent(tableId)}/rows?$select=index,values`;
  const rows = [];
  while (url) {
    const response = await microsoftRequest(accessToken, url);
    rows.push(...(response.value || []));
    url = response['@odata.nextLink'] || '';
  }
  return rows;
}

async function graphSyncRows(accessToken, connection, tableId, rows) {
  if (!rows.length) return;
  const existingRows = await graphRows(accessToken, connection.workbookId, tableId);
  const rowIndex = new Map(existingRows.map(row => [String(row.values?.[0]), row.index]));
  const additions = [];
  for (const row of rows) {
    const existingIndex = rowIndex.get(String(row[0]));
    if (existingIndex == null) {
      additions.push(row);
    } else {
      const table = `/me/drive/items/${encodeURIComponent(connection.workbookId)}/workbook/tables/${encodeURIComponent(tableId)}`;
      await microsoftRequest(accessToken, `${table}/rows/${existingIndex}`, 'PATCH', { values: [row] });
    }
  }
  await graphAddRows(accessToken, connection.workbookId, tableId, additions);
}

async function syncGoogleInvoices(accessToken, connection, invoices) {
  const rows = jsonValues(invoices.map(invoiceRow));
  const details = jsonValues(invoices.flatMap(itemRows));
  await googleSyncRows(accessToken, connection, 'Facturas', invoiceHeaders.length, rows);
  await googleSyncRows(accessToken, connection, 'Productos y servicios', itemHeaders.length, details);
}

async function syncMicrosoftInvoices(accessToken, connection, invoices) {
  const { invoiceTableId, itemsTableId } = connection.workbookMetadata;
  if (!invoiceTableId || !itemsTableId) throw new Error('No se encontraron las tablas de TraceBill en el libro de Excel.');
  await graphSyncRows(accessToken, connection, invoiceTableId, jsonValues(invoices.map(invoiceRow)));
  await graphSyncRows(accessToken, connection, itemsTableId, jsonValues(invoices.flatMap(itemRows)));
}

function stateHash(state) {
  return crypto.createHash('sha256').update(state).digest('hex');
}

function providerStatus(provider, connection) {
  const missing = providerMissing(provider);
  const displayName = provider === GOOGLE ? 'Google Sheets' : 'Microsoft Excel';
  return {
    id: provider,
    name: displayName,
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

async function syncConnection(connection, invoices) {
  const token = connection.provider === GOOGLE
    ? await googleAccessToken(connection)
    : await microsoftAccessToken(connection);
  if (connection.provider === GOOGLE) await syncGoogleInvoices(token, connection, invoices);
  else await syncMicrosoftInvoices(token, connection, invoices);
}

async function callbackForProvider(provider, request, response, listInvoices) {
  const state = String(request.query.state || '');
  const pending = state ? consumeSpreadsheetOAuthState(stateHash(state)) : null;
  if (!pending || pending.provider !== provider) {
    return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=invalid_state`);
  }
  if (request.query.error) {
    return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=denied&provider=${provider}`);
  }
  if (!request.query.code) {
    return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=oauth_failed&provider=${provider}`);
  }

  try {
    const existing = getSpreadsheetConnection(pending.organizationId, provider);
    const redirect = redirectUri(provider);
    const tokenUrl = provider === GOOGLE
      ? 'https://oauth2.googleapis.com/token'
      : `https://login.microsoftonline.com/${encodeURIComponent(microsoftTenant())}/oauth2/v2.0/token`;
    const form = provider === GOOGLE
      ? new URLSearchParams({
        client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
        client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
        code: String(request.query.code),
        redirect_uri: redirect,
        grant_type: 'authorization_code',
      })
      : new URLSearchParams({
        client_id: process.env.MICROSOFT_OAUTH_CLIENT_ID,
        client_secret: process.env.MICROSOFT_OAUTH_CLIENT_SECRET,
        code: String(request.query.code),
        redirect_uri: redirect,
        grant_type: 'authorization_code',
        scope: 'offline_access User.Read Files.ReadWrite',
      });
    const tokens = await requestJson(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const refreshToken = tokens.refresh_token || (existing ? decrypt(existing.encryptedRefreshToken) : '');
    if (!refreshToken) throw new Error('El proveedor no entregó acceso persistente. Revoca el acceso de TraceBill y vuelve a conectar.');
    const accessToken = tokens.access_token;
    if (!accessToken) throw new Error('El proveedor no entregó un token de acceso.');

    let email = existing?.email || null;
    if (provider === GOOGLE) {
      const profile = await googleRequest(accessToken, 'https://www.googleapis.com/oauth2/v2/userinfo');
      email = profile.email || email;
    } else {
      const profile = await microsoftRequest(accessToken, '/me?$select=displayName,mail,userPrincipalName');
      email = profile.mail || profile.userPrincipalName || email;
    }

    const workbook = existing
      ? { workbookId: existing.workbookId, workbookUrl: existing.workbookUrl, workbookMetadata: existing.workbookMetadata }
      : provider === GOOGLE
        ? await createGoogleWorkbook(accessToken, listInvoices())
        : await createMicrosoftWorkbook(accessToken, listInvoices());
    const connection = {
      organizationId: pending.organizationId,
      provider,
      email,
      encryptedRefreshToken: encrypt(refreshToken),
      ...workbook,
    };
    saveSpreadsheetConnection(connection);
    return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=connected&provider=${provider}`);
  } catch (error) {
    const outcome = provider === GOOGLE ? 'google_failed' : 'microsoft_failed';
    console.error(`Spreadsheet connection for ${provider} failed:`, error.message);
    return response.redirect(`${appUrl()}/?page=workbook&spreadsheet=${outcome}`);
  }
}

export function createSpreadsheetIntegrationsRouter({ listInvoices }) {
  const router = express.Router();

  router.get('/status', (request, response) => {
    if (integrationUnavailable(response)) return;
    const organization = organizationId();
    response.json({
      available: true,
      providers: {
        [GOOGLE]: providerStatus(GOOGLE, getSpreadsheetConnection(organization, GOOGLE)),
        [MICROSOFT]: providerStatus(MICROSOFT, getSpreadsheetConnection(organization, MICROSOFT)),
      },
    });
  });

  for (const provider of [GOOGLE, MICROSOFT]) {
    router.get(`/${provider}/start`, (request, response) => {
      if (integrationUnavailable(response)) return;
      const missing = providerMissing(provider);
      if (missing.length) return response.status(503).json({ error: `Falta configurar: ${missing.join(', ')}.` });
      const state = crypto.randomBytes(32).toString('base64url');
      saveSpreadsheetOAuthState(stateHash(state), organizationId(), provider, Date.now() + 10 * 60 * 1000);
      const authorization = provider === GOOGLE
        ? new URL('https://accounts.google.com/o/oauth2/v2/auth')
        : new URL(`https://login.microsoftonline.com/${encodeURIComponent(microsoftTenant())}/oauth2/v2.0/authorize`);
      authorization.search = new URLSearchParams(provider === GOOGLE ? {
        client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
        redirect_uri: redirectUri(provider),
        response_type: 'code',
        scope: 'openid email https://www.googleapis.com/auth/drive.file',
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: 'true',
        state,
      } : {
        client_id: process.env.MICROSOFT_OAUTH_CLIENT_ID,
        redirect_uri: redirectUri(provider),
        response_type: 'code',
        response_mode: 'query',
        scope: 'offline_access User.Read Files.ReadWrite',
        state,
      }).toString();
      response.redirect(authorization.toString());
    });
    router.get(`/${provider}/callback`, (request, response) => callbackForProvider(provider, request, response, listInvoices));
  }

  router.post('/sync', async (request, response) => {
    if (integrationUnavailable(response)) return;
    const connections = listSpreadsheetConnections(organizationId());
    const allInvoices = listInvoices();
    const invoiceNumbers = Array.isArray(request.body?.invoiceNumbers)
      ? new Set(request.body.invoiceNumbers.map(value => String(value)))
      : null;
    const invoices = invoiceNumbers
      ? allInvoices.filter(invoice => invoiceNumbers.has(String(invoice.invoiceNumber)))
      : allInvoices;
    const results = [];
    for (const connection of connections) {
      try {
        await syncConnection(connection, invoices);
        updateSpreadsheetSync(connection.organizationId, connection.provider);
        results.push({ provider: connection.provider, ok: true, invoices: invoices.length });
      } catch (error) {
        updateSpreadsheetSync(connection.organizationId, connection.provider, error.message);
        results.push({ provider: connection.provider, ok: false, error: error.message });
      }
    }
    response.json({ results });
  });

  router.delete('/:provider', (request, response) => {
    if (integrationUnavailable(response)) return;
    const provider = String(request.params.provider || '');
    if (![GOOGLE, MICROSOFT].includes(provider)) return response.status(404).json({ error: 'Proveedor de hoja no reconocido.' });
    deleteSpreadsheetConnection(organizationId(), provider);
    response.status(204).end();
  });

  return router;
}
