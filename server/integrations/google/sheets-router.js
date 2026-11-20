import crypto from 'node:crypto';
import express from 'express';
import { getGoogleMailConnection } from '../../infrastructure/persistence/sqlite/database.js';
import {
  consumeSpreadsheetOAuthState,
  deleteSpreadsheetConnection,
  getSpreadsheetConnection,
  saveSpreadsheetConnection,
  saveSpreadsheetOAuthState,
  updateSpreadsheetSync,
} from '../../infrastructure/persistence/sqlite/spreadsheet-store.js';

const GOOGLE = 'google';
const ledgerSheet = 'Registro de pagos';
const reportSheet = 'Informe anual de pagos';
const chartsSheet = 'Gráficos de pagos';
const historySheet = 'Histórico de facturas';
const historyReportSheet = 'Informe histórico';
const historyChartsSheet = 'Gráficos históricos';
const expenseCategories = ['Tecnología', 'Servicios', 'Logística', 'Suministros', 'Administración'];
const monthLabels = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const historyInvoiceHeaders = [
  'TraceBill ID', 'N° de documento', 'Proveedor', 'NIT / RUT', 'CUFE', 'Fecha de emisión',
  'Subtotal', 'Impuestos', 'Total del documento', 'Moneda', 'Categoría', 'Responsable', 'Estado de revisión', 'Origen',
  'Tipo de documento', 'Medio de pago', 'Conceptos de la compra',
];
const paymentHeaders = [
  'TraceBill ID', 'Fecha de pago', 'Proveedor', 'NIT / RUT', 'Referencia del comprobante', 'Valor pagado',
  'Moneda', 'Categoría', 'Medio de pago', 'Estado de revisión', 'Correo de origen', 'Asunto del correo',
  'Archivo soporte', 'Responsable', 'Concepto',
];

function sheetDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  return Math.floor(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000) + 25569;
}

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

function historyInvoiceRow(invoice) {
  return [
    invoice.id,
    invoice.invoiceNumber,
    invoice.supplierName,
    invoice.supplierNit,
    invoice.cufe,
    sheetDate(invoice.issueDate),
    invoice.subtotal,
    invoice.taxTotal,
    invoice.total,
    invoice.currency || 'COP',
    invoice.category,
    invoice.owner,
    invoice.status,
    invoice.sourceEmail ? `Correo: ${invoice.sourceEmail}` : invoice.sourceType || 'Manual',
    invoice.documentType === 'receipt' ? 'Recibo / comprobante' : 'Factura de compra',
    invoice.paymentMethod,
    (invoice.items || []).map(item => {
      const details = [item.description, item.quantity == null ? '' : `cantidad ${item.quantity}`, item.unitPrice == null ? '' : `unitario ${item.unitPrice}`, item.subtotal == null ? '' : `subtotal ${item.subtotal}`].filter(Boolean);
      return details.join(' · ');
    }).join('\n') || invoice.description,
  ];
}

function paymentRow(payment) {
  return [
    payment.id,
    sheetDate(payment.paymentDate),
    payment.supplierName,
    payment.supplierNit,
    payment.paymentReference,
    Number(payment.amount || 0),
    payment.currency || 'COP',
    payment.category,
    payment.paymentMethod,
    payment.status,
    payment.sourceEmail,
    payment.sourceSubject,
    payment.originalFileName,
    payment.owner,
    payment.description,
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

function paymentReportGrid(year) {
  const categories = [...expenseCategories, 'Otros'];
  const grid = Array.from({ length: 29 }, () => Array(13).fill(''));
  grid[0][0] = 'INFORME ANUAL DE PAGOS';
  grid[1][0] = 'Pagos comprobados recibidos por correo';
  grid[3][0] = 'AÑO DEL INFORME';
  grid[3][1] = year;
  grid[5][0] = 'TOTAL PAGADO';
  grid[5][3] = 'PAGOS REGISTRADOS';
  grid[5][6] = 'PROVEEDORES';
  grid[6][0] = '=SUM(G10:G21)';
  grid[6][3] = `=COUNTIFS('${ledgerSheet}'!B2:B,">="&DATE($B$4,1,1),'${ledgerSheet}'!B2:B,"<"&DATE($B$4+1,1,1))`;
  grid[6][6] = `=IFERROR(COUNTA(UNIQUE(FILTER('${ledgerSheet}'!C2:C,'${ledgerSheet}'!B2:B>=DATE($B$4,1,1),'${ledgerSheet}'!B2:B<DATE($B$4+1,1,1)))),0)`;
  grid[8][0] = 'Mes';
  expenseCategories.forEach((category, index) => { grid[8][index + 1] = category; });
  grid[8][6] = 'Total pagado';
  grid[8][8] = 'PAGOS POR CATEGORÍA';
  grid[8][9] = 'Total COP';
  grid[8][11] = 'PAGOS POR PROVEEDOR';
  grid[8][12] = 'Total COP';
  monthLabels.forEach((month, index) => {
    const rowIndex = index + 9;
    const rowNumber = rowIndex + 1;
    const monthNumber = index + 1;
    grid[rowIndex][0] = month;
    expenseCategories.forEach((category, categoryIndex) => {
      grid[rowIndex][categoryIndex + 1] = `=SUMIFS('${ledgerSheet}'!$F$2:$F,'${ledgerSheet}'!$B$2:$B,">="&DATE($B$4,${monthNumber},1),'${ledgerSheet}'!$B$2:$B,"<"&EDATE(DATE($B$4,${monthNumber},1),1),'${ledgerSheet}'!$G$2:$G,"COP",'${ledgerSheet}'!$H$2:$H,"${category}")`;
    });
    grid[rowIndex][6] = `=SUMIFS('${ledgerSheet}'!$F$2:$F,'${ledgerSheet}'!$B$2:$B,">="&DATE($B$4,${monthNumber},1),'${ledgerSheet}'!$B$2:$B,"<"&EDATE(DATE($B$4,${monthNumber},1),1),'${ledgerSheet}'!$G$2:$G,"COP")`;
  });
  grid[21][0] = 'TOTAL ANUAL';
  for (let column = 1; column < 7; column += 1) grid[21][column] = `=SUM(${String.fromCharCode(65 + column)}10:${String.fromCharCode(65 + column)}21)`;
  categories.forEach((category, index) => {
    const row = index + 10;
    grid[row - 1][8] = category;
    grid[row - 1][9] = category === 'Otros'
      ? '=SUM(G10:G21)-SUM(J10:J14)'
      : `=SUMIFS('${ledgerSheet}'!$F$2:$F,'${ledgerSheet}'!$B$2:$B,">="&DATE($B$4,1,1),'${ledgerSheet}'!$B$2:$B,"<"&DATE($B$4+1,1,1),'${ledgerSheet}'!$G$2:$G,"COP",'${ledgerSheet}'!$H$2:$H,"${category}")`;
  });
  grid[9][11] = `=IFERROR(QUERY('${ledgerSheet}'!B2:H,"select C, sum(F) where B >= date '"&TEXT(DATE($B$4,1,1),"yyyy-mm-dd")&"' and B < date '"&TEXT(DATE($B$4+1,1,1),"yyyy-mm-dd")&"' and G = 'COP' group by C label C 'Proveedor', sum(F) 'Total pagado'",0),"")`;
  grid[27][8] = 'Moneda de referencia: COP. Los valores de otras monedas permanecen visibles en el registro.';
  return grid;
}

function paymentReportFormatRequests(sheetId) {
  const green = { red: 0.08, green: 0.43, blue: 0.30 };
  const deepGreen = { red: 0.05, green: 0.34, blue: 0.23 };
  const paleGreen = { red: 0.91, green: 0.97, blue: 0.93 };
  const white = { red: 1, green: 1, blue: 1 };
  const gray = { red: 0.43, green: 0.47, blue: 0.51 };
  return [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { hideGridlines: true, frozenRowCount: 9 } }, fields: 'gridProperties.hideGridlines,gridProperties.frozenRowCount' } },
    ...[[0, 1, 0, 7], [23, 24, 0, 4]].map(([startRowIndex, endRowIndex, startColumnIndex, endColumnIndex]) => ({ mergeCells: { range: { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex }, mergeType: 'MERGE_ALL' } })),
    ...[[5, 6, 0, 2], [5, 6, 3, 5], [5, 6, 6, 8]].map(([startRowIndex, endRowIndex, startColumnIndex, endColumnIndex]) => ({ mergeCells: { range: { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex }, mergeType: 'MERGE_ALL' } })),
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 7 }, cell: { userEnteredFormat: { backgroundColor: deepGreen, textFormat: { bold: true, fontSize: 18, foregroundColor: white }, verticalAlignment: 'MIDDLE' } }, fields: 'userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 42 }, fields: 'pixelSize' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 7 }, cell: { userEnteredFormat: { textFormat: { foregroundColor: gray, fontSize: 9, italic: true } } }, fields: 'userEnteredFormat.textFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 2 }, cell: { userEnteredFormat: { backgroundColor: paleGreen, textFormat: { bold: true, foregroundColor: green } } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 5, endRowIndex: 6, startColumnIndex: 0, endColumnIndex: 8 }, cell: { userEnteredFormat: { backgroundColor: green, textFormat: { bold: true, foregroundColor: white, fontSize: 9 }, horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 6, endRowIndex: 7, startColumnIndex: 0, endColumnIndex: 8 }, cell: { userEnteredFormat: { backgroundColor: paleGreen, textFormat: { bold: true, foregroundColor: deepGreen, fontSize: 15 }, horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 6, endRowIndex: 7, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0' } } }, fields: 'userEnteredFormat.numberFormat' } },
    ...[8, 11].map(startColumnIndex => ({ repeatCell: { range: { sheetId, startRowIndex: 8, endRowIndex: 9, startColumnIndex, endColumnIndex: startColumnIndex + 2 }, cell: { userEnteredFormat: { backgroundColor: green, textFormat: { bold: true, foregroundColor: white, fontSize: 9 }, wrapStrategy: 'WRAP', horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat' } })),
    { repeatCell: { range: { sheetId, startRowIndex: 8, endRowIndex: 9, startColumnIndex: 0, endColumnIndex: 7 }, cell: { userEnteredFormat: { backgroundColor: green, textFormat: { bold: true, foregroundColor: white, fontSize: 9 }, wrapStrategy: 'WRAP', horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 9, endRowIndex: 22, startColumnIndex: 1, endColumnIndex: 7 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0;[Red]("$"#,##0);-' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 9, endColumnIndex: 10 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 21, endRowIndex: 22, startColumnIndex: 0, endColumnIndex: 7 }, cell: { userEnteredFormat: { backgroundColor: paleGreen, textFormat: { bold: true, foregroundColor: deepGreen }, borders: { top: { style: 'SOLID_MEDIUM', color: green } } } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 27, endRowIndex: 28, startColumnIndex: 8, endColumnIndex: 13 }, cell: { userEnteredFormat: { textFormat: { italic: true, foregroundColor: gray, fontSize: 9 }, wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 115 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 1, endIndex: 7 }, properties: { pixelSize: 132 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 7, endIndex: 8 }, properties: { pixelSize: 24 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 8, endIndex: 13 }, properties: { pixelSize: 150 }, fields: 'pixelSize' } },
  ];
}

function paymentLedgerFormatRequests(sheetId) {
  return [
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd mmm yyyy' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 5, endColumnIndex: 6 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 15 }, cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat.wrapStrategy,userEnteredFormat.verticalAlignment' } },
  ];
}

function paymentChartsFormatRequests(sheetId) {
  const deepGreen = { red: 0.05, green: 0.34, blue: 0.23 };
  const white = { red: 1, green: 1, blue: 1 };
  const gray = { red: 0.43, green: 0.47, blue: 0.51 };
  return [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { hideGridlines: true } }, fields: 'gridProperties.hideGridlines' } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 13 }, cell: { userEnteredFormat: { backgroundColor: deepGreen, textFormat: { bold: true, fontSize: 18, foregroundColor: white }, verticalAlignment: 'MIDDLE' } }, fields: 'userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 42 }, fields: 'pixelSize' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 13 }, cell: { userEnteredFormat: { textFormat: { foregroundColor: gray, fontSize: 9, italic: true } } }, fields: 'userEnteredFormat.textFormat' } },
  ];
}

function paymentChartRequests(reportId, chartsId) {
  const chartData = (sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) => ({ sourceRange: { sources: [{ sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex }] } });
  const domain = (startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) => ({ domain: chartData(reportId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) });
  const series = (startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) => ({ series: chartData(reportId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) });
  const green = { red: 0.08, green: 0.43, blue: 0.30 };
  return [
    { addChart: { chart: { spec: { title: 'Pagos por mes (COP)', basicChart: { chartType: 'COLUMN', legendPosition: 'NO_LEGEND', headerCount: 0, domains: [domain(9, 21, 0, 1)], series: [{ ...series(9, 21, 6, 7), color: green }] } }, position: { overlayPosition: { anchorCell: { sheetId: chartsId, rowIndex: 2, columnIndex: 0 }, widthPixels: 620, heightPixels: 340 } } } } },
    { addChart: { chart: { spec: { title: 'Pagos por categoría (COP)', basicChart: { chartType: 'BAR', legendPosition: 'NO_LEGEND', headerCount: 0, domains: [domain(9, 15, 8, 9)], series: [{ ...series(9, 15, 9, 10), color: green }] } }, position: { overlayPosition: { anchorCell: { sheetId: chartsId, rowIndex: 20, columnIndex: 0 }, widthPixels: 620, heightPixels: 340 } } } } },
    { addChart: { chart: { spec: { title: 'Pagos por proveedor (COP)', basicChart: { chartType: 'BAR', legendPosition: 'NO_LEGEND', headerCount: 0, domains: [domain(9, 20, 11, 12)], series: [{ ...series(9, 20, 12, 13), color: green }] } }, position: { overlayPosition: { anchorCell: { sheetId: chartsId, rowIndex: 2, columnIndex: 8 }, widthPixels: 620, heightPixels: 340 } } } } },
  ];
}

function historyInvoiceFormatRequests(sheetId) {
  return [
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 5, endColumnIndex: 6 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd mmm yyyy' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 6, endColumnIndex: 9 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 16, endColumnIndex: 17 }, cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat.wrapStrategy,userEnteredFormat.verticalAlignment' } },
  ];
}

async function googleWriteValues(accessToken, spreadsheetId, range, values, method = 'PUT') {
  const encodedRange = encodeURIComponent(range);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodedRange}?valueInputOption=RAW`;
  return googleRequest(accessToken, url, method, { values });
}

async function googleWriteFormulas(accessToken, spreadsheetId, range, values) {
  const encodedRange = encodeURIComponent(range);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodedRange}?valueInputOption=USER_ENTERED`;
  return googleRequest(accessToken, url, 'PUT', { values });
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

export async function createGoogleWorkbook(accessToken, payments) {
  const created = await googleRequest(accessToken, 'https://sheets.googleapis.com/v4/spreadsheets', 'POST', {
    properties: { title: 'TraceBill S1 - Pagos comprobados' },
    sheets: [
      { properties: { title: reportSheet, gridProperties: { hideGridlines: true, frozenRowCount: 9 } } },
      { properties: { title: ledgerSheet, gridProperties: { frozenRowCount: 1 } } },
      { properties: { title: chartsSheet, gridProperties: { hideGridlines: true } } },
    ],
  });
  const sheets = created.sheets || [];
  const report = sheets.find(sheet => sheet.properties?.title === reportSheet);
  const ledger = sheets.find(sheet => sheet.properties?.title === ledgerSheet);
  const charts = sheets.find(sheet => sheet.properties?.title === chartsSheet);
  if (!created.spreadsheetId || report?.properties?.sheetId == null || ledger?.properties?.sheetId == null || charts?.properties?.sheetId == null) {
    throw new Error('Google creó el libro sin devolver todas las pestañas esperadas.');
  }
  await googleRequest(accessToken, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}:batchUpdate`, 'POST', {
    requests: [
      ...tableFormatRequests(ledger.properties.sheetId, paymentHeaders.length),
      ...paymentLedgerFormatRequests(ledger.properties.sheetId),
      ...paymentReportFormatRequests(report.properties.sheetId),
      ...paymentChartsFormatRequests(charts.properties.sheetId),
    ],
  });
  const paymentLastColumn = String.fromCharCode(64 + paymentHeaders.length);
  await googleWriteValues(accessToken, created.spreadsheetId, `'${ledgerSheet}'!A1:${paymentLastColumn}1`, [paymentHeaders]);
  const paymentRows = jsonValues(payments.map(paymentRow));
  if (paymentRows.length) await googleAppendValues(accessToken, created.spreadsheetId, `'${ledgerSheet}'!A:${paymentLastColumn}`, paymentRows);
  const year = new Date().getFullYear();
  await googleWriteFormulas(accessToken, created.spreadsheetId, `'${reportSheet}'!A1:M29`, paymentReportGrid(year));
  await googleWriteValues(accessToken, created.spreadsheetId, `'${chartsSheet}'!A1:M2`, [['ANÁLISIS DE PAGOS'], ['Tendencias de pagos comprobados por período, categoría y proveedor.']]);
  await googleRequest(accessToken, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}:batchUpdate`, 'POST', { requests: paymentChartRequests(report.properties.sheetId, charts.properties.sheetId) });
  return { workbookId: created.spreadsheetId, workbookUrl: created.spreadsheetUrl, workbookMetadata: { kind: 'payments_only' } };
}

async function syncPaymentWorkbook(accessToken, connection, payments) {
  const workbookUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.workbookId)}`;
  const workbook = await googleRequest(accessToken, `${workbookUrl}?fields=sheets(properties(sheetId,title),charts(chartId))`);
  const sheets = workbook.sheets || [];
  const ledger = sheets.find(sheet => sheet.properties?.title === ledgerSheet);
  const report = sheets.find(sheet => sheet.properties?.title === reportSheet);
  const charts = sheets.find(sheet => sheet.properties?.title === chartsSheet);
  if (!ledger || !report || !charts) throw new Error('Al libro S1 le falta una pestaña de pagos. Crea un libro nuevo para recuperarla.');

  const ledgerValues = await googleColumnValues(accessToken, connection.workbookId, ledgerSheet);
  const lastColumn = String.fromCharCode(64 + paymentHeaders.length);
  if (!ledgerValues.length || ledgerValues[0]?.[0] !== paymentHeaders[0]) {
    await googleWriteValues(accessToken, connection.workbookId, `'${ledgerSheet}'!A1:${lastColumn}1`, [paymentHeaders]);
  }
  await googleSyncRows(accessToken, connection, ledgerSheet, paymentHeaders.length, jsonValues(payments.map(paymentRow)));
  const yearRange = encodeURIComponent(`'${reportSheet}'!B4`);
  const yearResponse = await googleRequest(accessToken, `${workbookUrl}/values/${yearRange}`);
  const yearValue = Number(yearResponse.values?.[0]?.[0]);
  const year = Number.isInteger(yearValue) && yearValue > 1900 ? yearValue : new Date().getFullYear();
  await googleWriteFormulas(accessToken, connection.workbookId, `'${reportSheet}'!A1:M29`, paymentReportGrid(year));
  if (!(charts.charts || []).length) {
    await googleWriteValues(accessToken, connection.workbookId, `'${chartsSheet}'!A1:M2`, [['ANÁLISIS DE PAGOS'], ['Tendencias de pagos comprobados por período, categoría y proveedor.']]);
    await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: paymentChartRequests(report.properties.sheetId, charts.properties.sheetId) });
  }
}

export async function syncGooglePayments(accessToken, connection, payments, allPayments, allInvoices) {
  const workbookUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.workbookId)}`;
  const getWorkbook = () => googleRequest(accessToken, `${workbookUrl}?fields=sheets(properties(sheetId,title,gridProperties),charts(chartId))`);
  let workbook = await getWorkbook();
  const sheets = workbook.sheets || [];
  const names = new Set(sheets.map(sheet => sheet.properties?.title));
  const renameTargets = [
    ['Registro de compras', 'Registro de compras histórico'],
    ['Facturas', 'Registro anterior de facturas'],
    ['Informe anual', historyReportSheet],
    ['Gráficos', historyChartsSheet],
    ['Productos y servicios', 'Detalle histórico'],
  ];
  const renameRequests = [];
  for (const [oldName, preferredName] of renameTargets) {
    const legacy = sheets.find(sheet => sheet.properties?.title === oldName);
    if (!legacy) continue;
    let newName = preferredName;
    if (names.has(newName)) newName = `${preferredName} anterior`;
    names.add(newName);
    renameRequests.push({ updateSheetProperties: {
      properties: { sheetId: legacy.properties.sheetId, title: newName },
      fields: 'title',
    } });
  }
  if (renameRequests.length) {
    await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: renameRequests });
    workbook = await getWorkbook();
  }
  let currentSheets = workbook.sheets || [];
  let addedHistory = false;
  let addedLedger = false;
  let addedReport = false;
  let addedCharts = false;
  const addRequests = [];
  const addSheet = (title, gridProperties) => {
    addRequests.push({ addSheet: { properties: { title, ...(gridProperties ? { gridProperties } : {}) } } });
  };
  if (!currentSheets.some(sheet => sheet.properties?.title === historySheet)) { addSheet(historySheet, { frozenRowCount: 1 }); addedHistory = true; }
  if (!currentSheets.some(sheet => sheet.properties?.title === ledgerSheet)) { addSheet(ledgerSheet, { frozenRowCount: 1 }); addedLedger = true; }
  if (!currentSheets.some(sheet => sheet.properties?.title === reportSheet)) { addSheet(reportSheet, { hideGridlines: true, frozenRowCount: 9 }); addedReport = true; }
  if (!currentSheets.some(sheet => sheet.properties?.title === chartsSheet)) { addSheet(chartsSheet, { hideGridlines: true }); addedCharts = true; }
  if (addRequests.length) await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: addRequests });
  workbook = await getWorkbook();
  currentSheets = workbook.sheets || [];
  const history = currentSheets.find(sheet => sheet.properties?.title === historySheet);
  const ledger = currentSheets.find(sheet => sheet.properties?.title === ledgerSheet);
  const report = currentSheets.find(sheet => sheet.properties?.title === reportSheet);
  const charts = currentSheets.find(sheet => sheet.properties?.title === chartsSheet);
  if (!history || !ledger || !report || !charts) throw new Error('No se pudieron preparar todas las pestañas de pagos en Google Sheets.');
  const formatRequests = [
    ...(addedHistory ? [...tableFormatRequests(history.properties.sheetId, historyInvoiceHeaders.length), ...historyInvoiceFormatRequests(history.properties.sheetId)] : []),
    ...(addedLedger ? tableFormatRequests(ledger.properties.sheetId, paymentHeaders.length) : []),
    ...(addedLedger ? paymentLedgerFormatRequests(ledger.properties.sheetId) : []),
    ...(addedReport ? paymentReportFormatRequests(report.properties.sheetId) : []),
    ...(addedCharts ? paymentChartsFormatRequests(charts.properties.sheetId) : []),
  ];
  if (formatRequests.length) await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: formatRequests });
  const historyLastColumn = String.fromCharCode(64 + historyInvoiceHeaders.length);
  const paymentLastColumn = String.fromCharCode(64 + paymentHeaders.length);
  const historyValues = await googleColumnValues(accessToken, connection.workbookId, historySheet);
  if (!historyValues.length || historyValues[0]?.[0] !== historyInvoiceHeaders[0]) {
    await googleWriteValues(accessToken, connection.workbookId, `'${historySheet}'!A1:${historyLastColumn}1`, [historyInvoiceHeaders]);
  }
  const ledgerValues = await googleColumnValues(accessToken, connection.workbookId, ledgerSheet);
  if (!ledgerValues.length || ledgerValues[0]?.[0] !== paymentHeaders[0]) {
    await googleWriteValues(accessToken, connection.workbookId, `'${ledgerSheet}'!A1:${paymentLastColumn}1`, [paymentHeaders]);
  }
  await googleSyncRows(accessToken, connection, historySheet, historyInvoiceHeaders.length, jsonValues(allInvoices.map(historyInvoiceRow)));
  await googleSyncRows(accessToken, connection, ledgerSheet, paymentHeaders.length, jsonValues(allPayments.map(paymentRow)));
  const yearRange = encodeURIComponent(`'${reportSheet}'!B4`);
  const yearResponse = await googleRequest(accessToken, `${workbookUrl}/values/${yearRange}`);
  const reportYearValue = Number(yearResponse.values?.[0]?.[0]);
  const reportYear = Number.isInteger(reportYearValue) && reportYearValue > 1900 ? reportYearValue : new Date().getFullYear();
  await googleWriteFormulas(accessToken, connection.workbookId, `'${reportSheet}'!A1:M29`, paymentReportGrid(reportYear));
  if (!(charts.charts || []).length) {
    await googleWriteValues(accessToken, connection.workbookId, `'${chartsSheet}'!A1:M2`, [['ANÁLISIS DE PAGOS'], ['Tendencias de pagos comprobados por período, categoría y proveedor.']]);
    await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: [
      ...paymentChartRequests(report.properties.sheetId, charts.properties.sheetId),
    ] });
  }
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
    workbookKind: connection?.workbookMetadata?.kind || 'legacy',
    previousWorkbookUrl: connection?.workbookMetadata?.previousWorkbookUrl || null,
    lastSyncAt: connection?.lastSyncAt || null,
    lastError: connection?.lastError || null,
  };
}

function integrationUnavailable(response) {
  if (appAvailable()) return false;
  response.status(503).json({ error: 'Las hojas externas requieren una sesión autenticada y asociada a una organización antes de habilitarse en producción.' });
  return true;
}

async function callbackForGoogle(request, response, listInvoices, listPayments) {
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
      : await createGoogleWorkbook(tokens.access_token, listPayments());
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

export function createSpreadsheetIntegrationsRouter({ listInvoices, listPayments }) {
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

  router.get('/google/callback', (request, response) => callbackForGoogle(request, response, listInvoices, listPayments));

  router.post('/google/workbook', async (_request, response) => {
    if (integrationUnavailable(response)) return;
    const connection = getSpreadsheetConnection(organizationId(), GOOGLE);
    if (!connection) return response.status(409).json({ error: 'Conecta primero Google Sheets.' });
    if (connection.workbookMetadata?.kind === 'payments_only') return response.json(providerStatus(connection));
    try {
      const token = await googleAccessToken(connection);
      const workbook = await createGoogleWorkbook(token, listPayments());
      saveSpreadsheetConnection({
        ...connection,
        ...workbook,
        workbookMetadata: { ...workbook.workbookMetadata, previousWorkbookUrl: connection.workbookUrl },
      });
      updateSpreadsheetSync(connection.organizationId, GOOGLE);
      response.status(201).json(providerStatus(getSpreadsheetConnection(connection.organizationId, GOOGLE)));
    } catch (error) {
      response.status(502).json({ error: error.message || 'No se pudo crear el libro S1.' });
    }
  });

  router.post('/sync', async (request, response) => {
    if (integrationUnavailable(response)) return;
    const connection = getSpreadsheetConnection(organizationId(), GOOGLE);
    if (!connection) return response.status(409).json({ error: 'Conecta primero Google Sheets.' });
    const allPayments = listPayments();
    const paymentIds = Array.isArray(request.body?.paymentIds)
      ? new Set(request.body.paymentIds.map(value => String(value)))
      : null;
    const payments = paymentIds
      ? allPayments.filter(payment => paymentIds.has(String(payment.id)))
      : allPayments;
    try {
      const token = await googleAccessToken(connection);
      if (connection.workbookMetadata?.kind === 'payments_only') await syncPaymentWorkbook(token, connection, allPayments);
      else await syncGooglePayments(token, connection, payments, allPayments, listInvoices());
      updateSpreadsheetSync(connection.organizationId, GOOGLE);
      response.json({ results: [{ provider: GOOGLE, ok: true, payments: payments.length }] });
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
