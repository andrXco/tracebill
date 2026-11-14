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
const reportSheet = 'Informe anual';
const chartsSheet = 'Gráficos';
const expenseCategories = ['Tecnología', 'Servicios', 'Logística', 'Suministros', 'Administración'];
const monthLabels = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const invoiceHeaders = [
  'TraceBill ID', 'N° de documento', 'Proveedor', 'NIT / RUT', 'CUFE', 'Fecha de emisión', 'Vencimiento',
  'Subtotal', 'Impuestos', 'Total del documento', 'Moneda', 'Categoría', 'Responsable', 'Estado de revisión', 'Origen',
  'Tipo de documento', 'Estado de pago', 'Valor pagado', 'Saldo pendiente', 'Medio de pago', 'Conceptos de la compra',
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

function invoiceRow(invoice) {
  return [
    invoice.id,
    invoice.invoiceNumber,
    invoice.supplierName,
    invoice.supplierNit,
    invoice.cufe,
    sheetDate(invoice.issueDate),
    invoice.paymentStatus === 'paid' ? '' : sheetDate(invoice.dueDate),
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

function reportGrid(year) {
  const grid = Array.from({ length: 29 }, () => Array(16).fill(''));
  grid[0][0] = 'INFORME ANUAL DE COMPRAS';
  grid[1][0] = 'Control anual de compras y pagos';
  grid[3][0] = 'AÑO DEL INFORME';
  grid[3][1] = year;
  grid[5][0] = 'COMPRAS DEL AÑO';
  grid[5][3] = 'PAGADO';
  grid[5][6] = 'SALDO PENDIENTE';
  grid[5][8] = 'DOCUMENTOS';
  grid[6][0] = '=SUM(H10:H21)';
  grid[6][3] = '=SUM(I10:I21)';
  grid[6][6] = '=SUM(J10:J21)';
  grid[6][8] = `=COUNTIFS('${ledgerSheet}'!F2:F,">="&DATE($B$4,1,1),'${ledgerSheet}'!F2:F,"<"&DATE($B$4+1,1,1),'${ledgerSheet}'!P2:P,"Factura de compra")`;
  grid[8][0] = 'Mes';
  expenseCategories.forEach((category, index) => { grid[8][index + 1] = category; });
  grid[8][6] = 'Otros';
  grid[8][7] = 'Total compras';
  grid[8][8] = 'Pagado';
  grid[8][9] = 'Saldo pendiente';
  monthLabels.forEach((month, index) => {
    const row = index + 10;
    const monthNumber = index + 1;
    grid[row - 1][0] = month;
    expenseCategories.forEach((category, categoryIndex) => {
      grid[row - 1][categoryIndex + 1] = `=SUMIFS('${ledgerSheet}'!$J$2:$J,'${ledgerSheet}'!$F$2:$F,">="&DATE($B$4,${monthNumber},1),'${ledgerSheet}'!$F$2:$F,"<"&EDATE(DATE($B$4,${monthNumber},1),1),'${ledgerSheet}'!$K$2:$K,"COP",'${ledgerSheet}'!$P$2:$P,"Factura de compra",'${ledgerSheet}'!$L$2:$L,"${category}")`;
    });
    grid[row - 1][6] = `=SUMIFS('${ledgerSheet}'!$J$2:$J,'${ledgerSheet}'!$F$2:$F,">="&DATE($B$4,${monthNumber},1),'${ledgerSheet}'!$F$2:$F,"<"&EDATE(DATE($B$4,${monthNumber},1),1),'${ledgerSheet}'!$K$2:$K,"COP",'${ledgerSheet}'!$P$2:$P,"Factura de compra")-SUM(B${row}:F${row})`;
    grid[row - 1][7] = `=SUM(B${row}:G${row})`;
    grid[row - 1][8] = `=SUMIFS('${ledgerSheet}'!$R$2:$R,'${ledgerSheet}'!$F$2:$F,">="&DATE($B$4,${monthNumber},1),'${ledgerSheet}'!$F$2:$F,"<"&EDATE(DATE($B$4,${monthNumber},1),1),'${ledgerSheet}'!$K$2:$K,"COP",'${ledgerSheet}'!$P$2:$P,"Factura de compra")`;
    grid[row - 1][9] = `=SUMIFS('${ledgerSheet}'!$S$2:$S,'${ledgerSheet}'!$F$2:$F,">="&DATE($B$4,${monthNumber},1),'${ledgerSheet}'!$F$2:$F,"<"&EDATE(DATE($B$4,${monthNumber},1),1),'${ledgerSheet}'!$K$2:$K,"COP",'${ledgerSheet}'!$P$2:$P,"Factura de compra")`;
  });
  grid[21][0] = 'TOTAL ANUAL';
  for (let column = 1; column < 10; column += 1) grid[21][column] = `=SUM(${String.fromCharCode(65 + column)}10:${String.fromCharCode(65 + column)}21)`;
  grid[23][0] = 'RESUMEN TRIMESTRAL';
  grid[24][0] = 'Trimestre'; grid[24][1] = 'Compras'; grid[24][2] = 'Pagado'; grid[24][3] = 'Saldo pendiente';
  ['T1', 'T2', 'T3', 'T4'].forEach((quarter, index) => {
    const row = 26 + index; const start = 10 + index * 3; const end = start + 2;
    grid[row - 1][0] = quarter;
    for (let column = 1; column <= 3; column += 1) grid[row - 1][column] = `=SUM(${String.fromCharCode(71 + column)}${start}:${String.fromCharCode(71 + column)}${end})`;
  });
  grid[8][11] = 'COMPRAS POR CATEGORÍA'; grid[8][12] = 'Total COP';
  [...expenseCategories, 'Otros'].forEach((category, index) => {
    const row = index + 10;
    grid[row - 1][11] = category;
    grid[row - 1][12] = category === 'Otros'
      ? '=SUM(H10:H21)-SUM(M10:M14)'
      : `=SUMIFS('${ledgerSheet}'!$J$2:$J,'${ledgerSheet}'!$F$2:$F,">="&DATE($B$4,1,1),'${ledgerSheet}'!$F$2:$F,"<"&DATE($B$4+1,1,1),'${ledgerSheet}'!$K$2:$K,"COP",'${ledgerSheet}'!$P$2:$P,"Factura de compra",'${ledgerSheet}'!$L$2:$L,"${category}")`;
  });
  grid[8][14] = 'ESTADO DE PAGO'; grid[8][15] = 'Total COP';
  ['Pagada', 'Pago parcial', 'Pendiente de pago'].forEach((status, index) => {
    const row = index + 10;
    grid[row - 1][14] = status;
    grid[row - 1][15] = `=SUMIFS('${ledgerSheet}'!$J$2:$J,'${ledgerSheet}'!$F$2:$F,">="&DATE($B$4,1,1),'${ledgerSheet}'!$F$2:$F,"<"&DATE($B$4+1,1,1),'${ledgerSheet}'!$K$2:$K,"COP",'${ledgerSheet}'!$P$2:$P,"Factura de compra",'${ledgerSheet}'!$Q$2:$Q,"${status}")`;
  });
  grid[27][11] = 'Moneda de referencia: COP. Otros valores siguen visibles en el registro y no se convierten.';
  return grid;
}

function reportFormatRequests(sheetId) {
  const green = { red: 0.06, green: 0.42, blue: 0.31 };
  const navy = { red: 0.11, green: 0.18, blue: 0.30 };
  const paleGreen = { red: 0.89, green: 0.96, blue: 0.92 };
  const white = { red: 1, green: 1, blue: 1 };
  return [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { hideGridlines: true, frozenRowCount: 9 } }, fields: 'gridProperties.hideGridlines,gridProperties.frozenRowCount' } },
    ...[[0, 1, 0, 10], [23, 24, 0, 4]].map(([startRowIndex, endRowIndex, startColumnIndex, endColumnIndex]) => ({ mergeCells: { range: { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex }, mergeType: 'MERGE_ALL' } })),
    ...[[5, 6, 0, 2], [5, 6, 3, 5], [5, 6, 6, 8], [5, 6, 8, 10]].map(([startRowIndex, endRowIndex, startColumnIndex, endColumnIndex]) => ({ mergeCells: { range: { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex }, mergeType: 'MERGE_ALL' } })),
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 10 }, cell: { userEnteredFormat: { backgroundColor: navy, textFormat: { bold: true, fontSize: 20, foregroundColor: white }, verticalAlignment: 'MIDDLE' } }, fields: 'userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 48 }, fields: 'pixelSize' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 10 }, cell: { userEnteredFormat: { textFormat: { foregroundColor: { red: 0.36, green: 0.41, blue: 0.49 }, italic: true } } }, fields: 'userEnteredFormat.textFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 2 }, cell: { userEnteredFormat: { backgroundColor: paleGreen, textFormat: { bold: true, foregroundColor: green } } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 5, endRowIndex: 6, startColumnIndex: 0, endColumnIndex: 11 }, cell: { userEnteredFormat: { backgroundColor: green, textFormat: { bold: true, foregroundColor: white, fontSize: 9 }, horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 6, endRowIndex: 7, startColumnIndex: 0, endColumnIndex: 11 }, cell: { userEnteredFormat: { backgroundColor: paleGreen, textFormat: { bold: true, foregroundColor: navy, fontSize: 16 }, horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat' } },
    ...[[0, 2], [3, 5], [6, 8]].map(([startColumnIndex, endColumnIndex]) => ({ repeatCell: { range: { sheetId, startRowIndex: 6, endRowIndex: 7, startColumnIndex, endColumnIndex }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0' } } }, fields: 'userEnteredFormat.numberFormat' } })),
    { repeatCell: { range: { sheetId, startRowIndex: 6, endRowIndex: 7, startColumnIndex: 8, endColumnIndex: 10 }, cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0' } } }, fields: 'userEnteredFormat.numberFormat' } },
    ...[8, 24].map(row => ({ repeatCell: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: row === 8 ? 10 : 4 }, cell: { userEnteredFormat: { backgroundColor: navy, textFormat: { bold: true, foregroundColor: white }, wrapStrategy: 'WRAP', horizontalAlignment: 'CENTER' } }, fields: 'userEnteredFormat' } })),
    { repeatCell: { range: { sheetId, startRowIndex: 8, endRowIndex: 22, startColumnIndex: 1, endColumnIndex: 10 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0;[Red]("$"#,##0);-' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 21, endRowIndex: 22, startColumnIndex: 0, endColumnIndex: 10 }, cell: { userEnteredFormat: { backgroundColor: paleGreen, textFormat: { bold: true, foregroundColor: navy }, borders: { top: { style: 'SOLID_MEDIUM', color: green } } } }, fields: 'userEnteredFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 8, endRowIndex: 15, startColumnIndex: 12, endColumnIndex: 13 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 8, endRowIndex: 13, startColumnIndex: 15, endColumnIndex: 16 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 27, endRowIndex: 28, startColumnIndex: 11, endColumnIndex: 16 }, cell: { userEnteredFormat: { textFormat: { italic: true, foregroundColor: { red: 0.36, green: 0.41, blue: 0.49 }, fontSize: 9 }, wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 115 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 1, endIndex: 10 }, properties: { pixelSize: 132 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 10, endIndex: 11 }, properties: { pixelSize: 24 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 11, endIndex: 16 }, properties: { pixelSize: 150 }, fields: 'pixelSize' } },
  ];
}

function ledgerFormatRequests(sheetId) {
  return [
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 5, endColumnIndex: 7 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd mmm yyyy' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 7, endColumnIndex: 10 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 17, endColumnIndex: 19 }, cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$"#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: 20, endColumnIndex: 21 }, cell: { userEnteredFormat: { wrapStrategy: 'WRAP', verticalAlignment: 'TOP' } }, fields: 'userEnteredFormat.wrapStrategy,userEnteredFormat.verticalAlignment' } },
  ];
}

function chartFormatRequests(sheetId) {
  return [
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 16 }, cell: { userEnteredFormat: { backgroundColor: { red: 0.11, green: 0.18, blue: 0.30 }, textFormat: { bold: true, fontSize: 20, foregroundColor: { red: 1, green: 1, blue: 1 } }, verticalAlignment: 'MIDDLE' } }, fields: 'userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 48 }, fields: 'pixelSize' } },
    { repeatCell: { range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 16 }, cell: { userEnteredFormat: { textFormat: { foregroundColor: { red: 0.36, green: 0.41, blue: 0.49 }, italic: true } } }, fields: 'userEnteredFormat.textFormat' } },
  ];
}

function chartRequests(reportId, chartsId) {
  const chartData = (sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) => ({ sourceRange: { sources: [{ sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex }] } });
  const domain = (sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) => ({ domain: chartData(sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) });
  const series = (sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) => ({ series: chartData(sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex) });
  const common = { overlayPosition: { anchorCell: { sheetId: chartsId, rowIndex: 2, columnIndex: 0 }, widthPixels: 650, heightPixels: 360 } };
  return [
    { addChart: { chart: { spec: { title: 'Compras por mes (COP)', basicChart: { chartType: 'COLUMN', legendPosition: 'NO_LEGEND', headerCount: 0, domains: [domain(reportId, 9, 21, 0, 1)], series: [series(reportId, 9, 21, 7, 8)] } }, position: common } } },
    { addChart: { chart: { spec: { title: 'Compras por categoría (COP)', basicChart: { chartType: 'BAR', legendPosition: 'NO_LEGEND', headerCount: 0, domains: [domain(reportId, 9, 15, 11, 12)], series: [series(reportId, 9, 15, 12, 13)] } }, position: { overlayPosition: { anchorCell: { sheetId: chartsId, rowIndex: 21, columnIndex: 0 }, widthPixels: 650, heightPixels: 360 } } } } },
    { addChart: { chart: { spec: { title: 'Estado de pago (COP)', pieChart: { legendPosition: 'RIGHT_LEGEND', domain: chartData(reportId, 9, 12, 14, 15), series: chartData(reportId, 9, 12, 15, 16) } }, position: { overlayPosition: { anchorCell: { sheetId: chartsId, rowIndex: 2, columnIndex: 8 }, widthPixels: 580, heightPixels: 360 } } } } },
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

async function createGoogleWorkbook(accessToken, invoices) {
  const created = await googleRequest(accessToken, 'https://sheets.googleapis.com/v4/spreadsheets', 'POST', {
    properties: { title: 'Tray Civil - Informe de compras' },
    sheets: [
      { properties: { title: reportSheet, gridProperties: { hideGridlines: true, frozenRowCount: 9 } } },
      { properties: { title: ledgerSheet, gridProperties: { frozenRowCount: 1 } } },
      { properties: { title: chartsSheet, gridProperties: { hideGridlines: true } } },
    ],
  });
  const sheets = created.sheets || [];
  const report = sheets.find(sheet => sheet.properties?.title === reportSheet);
  const invoiceSheet = sheets.find(sheet => sheet.properties?.title === ledgerSheet);
  const charts = sheets.find(sheet => sheet.properties?.title === chartsSheet);
  if (!created.spreadsheetId || !report?.properties?.sheetId || !invoiceSheet?.properties?.sheetId || !charts?.properties?.sheetId) {
    throw new Error('Google creó el libro sin devolver todas las pestañas esperadas.');
  }
  await googleRequest(accessToken, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}:batchUpdate`, 'POST', {
    requests: [
      ...tableFormatRequests(invoiceSheet.properties.sheetId, invoiceHeaders.length),
      ...ledgerFormatRequests(invoiceSheet.properties.sheetId),
      ...reportFormatRequests(report.properties.sheetId),
      { updateSheetProperties: { properties: { sheetId: charts.properties.sheetId, gridProperties: { hideGridlines: true } }, fields: 'gridProperties.hideGridlines' } },
      ...chartFormatRequests(charts.properties.sheetId),
    ],
  });
  const invoiceLastColumn = String.fromCharCode(64 + invoiceHeaders.length);
  await googleWriteValues(accessToken, created.spreadsheetId, `'${ledgerSheet}'!A1:${invoiceLastColumn}1`, [invoiceHeaders]);
  const invoiceRows = jsonValues(invoices.map(invoiceRow));
  if (invoiceRows.length) await googleAppendValues(accessToken, created.spreadsheetId, `'${ledgerSheet}'!A:${invoiceLastColumn}`, invoiceRows);
  const year = new Date().getFullYear();
  await googleWriteFormulas(accessToken, created.spreadsheetId, `'${reportSheet}'!A1:P29`, reportGrid(year));
  await googleWriteValues(accessToken, created.spreadsheetId, `'${chartsSheet}'!A1:P2`, [['ANÁLISIS DE COMPRAS'], ['Tendencias construidas automáticamente a partir del informe anual.']]);
  await googleRequest(accessToken, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}:batchUpdate`, 'POST', { requests: chartRequests(report.properties.sheetId, charts.properties.sheetId) });
  return { workbookId: created.spreadsheetId, workbookUrl: created.spreadsheetUrl, workbookMetadata: {} };
}

async function syncGoogleInvoices(accessToken, connection, invoices, allInvoices) {
  const workbookUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(connection.workbookId)}`;
  const workbook = await googleRequest(accessToken, `${workbookUrl}?fields=sheets(properties(sheetId,title,gridProperties),charts(chartId))`);
  const sheets = workbook.sheets || [];
  let ledger = sheets.find(sheet => sheet.properties?.title === ledgerSheet);
  let report = sheets.find(sheet => sheet.properties?.title === reportSheet);
  let charts = sheets.find(sheet => sheet.properties?.title === chartsSheet);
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
    if (sheetId == null) throw new Error('No se pudo preparar el registro de compras en Google Sheets.');
    ledger = { properties: { sheetId, title: ledgerSheet } };
  }
  let createdReport = false;
  let createdCharts = false;
  if (!report) {
    const created = await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: [{ addSheet: { properties: { title: reportSheet, index: 0, gridProperties: { hideGridlines: true, frozenRowCount: 9 } } } }] });
    const sheetId = created.replies?.[0]?.addSheet?.properties?.sheetId;
    if (sheetId == null) throw new Error('No se pudo preparar el informe anual en Google Sheets.');
    report = { properties: { sheetId, title: reportSheet } };
    createdReport = true;
  }
  if (!charts) {
    const created = await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: [{ addSheet: { properties: { title: chartsSheet, index: 2, gridProperties: { hideGridlines: true } } } }] });
    const sheetId = created.replies?.[0]?.addSheet?.properties?.sheetId;
    if (sheetId == null) throw new Error('No se pudo preparar la pestaña de gráficos en Google Sheets.');
    charts = { properties: { sheetId, title: chartsSheet }, charts: [] };
    createdCharts = true;
  }
  const obsoleteSheets = sheets.filter(sheet => ['Facturas', 'Productos y servicios'].includes(sheet.properties?.title)
    && sheet.properties?.sheetId !== ledger.properties.sheetId);
  if (obsoleteSheets.length) await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', {
    requests: obsoleteSheets.map(sheet => ({ updateSheetProperties: {
      properties: {
        sheetId: sheet.properties.sheetId,
        title: sheet.properties.title === 'Productos y servicios' ? 'Detalle anterior (oculto)' : 'Registro anterior (oculto)',
        hidden: true,
      },
      fields: 'title,hidden',
    } })),
  });
  await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: [
    ...tableFormatRequests(ledger.properties.sheetId, invoiceHeaders.length).filter(request => !request.setBasicFilter),
    ...ledgerFormatRequests(ledger.properties.sheetId),
  ] });
  const lastColumn = String.fromCharCode(64 + invoiceHeaders.length);
  await googleWriteValues(accessToken, connection.workbookId, `'${ledgerSheet}'!A1:${lastColumn}1`, [invoiceHeaders]);
  const rows = jsonValues(((migratedLegacyWorkbook || createdReport) ? allInvoices : invoices).map(invoiceRow));
  await googleSyncRows(accessToken, connection, ledgerSheet, invoiceHeaders.length, rows);
  if (createdReport) {
    await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: reportFormatRequests(report.properties.sheetId) });
  }
  const yearRange = encodeURIComponent(`'${reportSheet}'!B4`);
  const yearResponse = await googleRequest(accessToken, `${workbookUrl}/values/${yearRange}`);
  const reportYearValue = Number(yearResponse.values?.[0]?.[0]);
  const reportYear = Number.isInteger(reportYearValue) && reportYearValue > 1900 ? reportYearValue : new Date().getFullYear();
  await googleWriteFormulas(accessToken, connection.workbookId, `'${reportSheet}'!A1:P29`, reportGrid(reportYear));
  if (createdCharts || !(charts.charts || []).length) {
    await googleWriteValues(accessToken, connection.workbookId, `'${chartsSheet}'!A1:P2`, [['ANÁLISIS DE COMPRAS'], ['Tendencias construidas automáticamente a partir del informe anual.']]);
    await googleRequest(accessToken, `${workbookUrl}:batchUpdate`, 'POST', { requests: [
      { updateSheetProperties: { properties: { sheetId: charts.properties.sheetId, gridProperties: { hideGridlines: true } }, fields: 'gridProperties.hideGridlines' } },
      ...chartFormatRequests(charts.properties.sheetId),
      ...chartRequests(report.properties.sheetId, charts.properties.sheetId),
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
      ? allInvoices.filter(invoice => invoiceNumbers.has(String(invoice.invoiceNumber)) || invoiceNumbers.has(String(invoice.id)))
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
