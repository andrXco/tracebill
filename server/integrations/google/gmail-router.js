import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import {
  consumeGoogleOAuthState,
  dataDir,
  deleteGoogleMailConnection,
  getGoogleMailConnection,
  hasGoogleMailMessage,
  listGoogleMailMessages,
  saveGoogleMailConnection,
  saveGoogleMailMessage,
  saveGoogleOAuthState,
  uploadDir,
} from '../../infrastructure/persistence/sqlite/database.js';
import { getSpreadsheetConnection } from '../../infrastructure/persistence/sqlite/spreadsheet-store.js';
import { extractPaymentProof, PdfPasswordRequiredError, withReceivedDateFallback } from '../../infrastructure/documents/extractor.js';
import { listInvoiceFilesInZip, readInvoiceFileFromZip } from '../../infrastructure/archives/zip-attachments.js';

const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;
const STATE_TTL_MS = 10 * 60 * 1000;

function organizationId() {
  return process.env.TRACEBILL_ORGANIZATION_ID || 'local-demo';
}

function missingConfiguration() {
  const missing = [
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'GOOGLE_OAUTH_REDIRECT_URI',
    'GOOGLE_TOKEN_ENCRYPTION_KEY',
  ].filter((name) => !process.env[name]);
  if (process.env.GOOGLE_TOKEN_ENCRYPTION_KEY) {
    try { encryptionKey(); } catch { missing.push('GOOGLE_TOKEN_ENCRYPTION_KEY (debe ser base64 de 32 bytes)'); }
  }
  return missing;
}

function encryptionKey() {
  const key = Buffer.from(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || '', 'base64');
  if (key.length !== 32) throw new Error('GOOGLE_TOKEN_ENCRYPTION_KEY debe ser una clave base64 de 32 bytes.');
  return key;
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
}

function decrypt(value) {
  const [ivPart, tagPart, encryptedPart] = value.split('.');
  if (!ivPart || !tagPart || !encryptedPart) throw new Error('Token guardado en un formato no válido.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

function appUrl(query = '') {
  const base = process.env.TRACEBILL_APP_URL || 'http://localhost:5173';
  return new URL(`/${query}`, base).toString();
}

function callbackResult(name) {
  return appUrl(`?page=settings&tab=Integraciones&google=${encodeURIComponent(name)}`);
}

async function parseJson(response, fallback) {
  let body;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok) {
    const detail = body?.error_description || body?.error?.message || body?.error || fallback;
    throw new Error(String(detail));
  }
  return body;
}

async function exchangeCode(code) {
  const body = new URLSearchParams({
    code,
    client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
    client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    redirect_uri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
    grant_type: 'authorization_code',
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  return parseJson(response, 'Google no pudo completar la autorización.');
}

async function refreshAccessToken(connection) {
  const refreshToken = decrypt(connection.encryptedRefreshToken);
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
    client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const token = await parseJson(response, 'No se pudo renovar el permiso de Google. Vuelve a conectar el buzón.');
  return token.access_token;
}

async function gmailRequest(accessToken, endpoint) {
  const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${endpoint}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return parseJson(response, 'No se pudo consultar Gmail.');
}

function headersOf(message) {
  return Object.fromEntries((message.payload?.headers || []).map(({ name, value }) => [name.toLowerCase(), value]));
}

function collectAttachments(part, result = []) {
  if (!part) return result;
  const filename = path.basename(part.filename || '');
  const extension = path.extname(filename).toLowerCase();
  if (filename && ['.pdf', '.xml', '.zip'].includes(extension) && (part.body?.attachmentId || part.body?.data)) {
    result.push({
      id: part.body.attachmentId || `part:${part.partId}`,
      partId: part.partId,
      name: filename,
      mimeType: part.mimeType || (extension === '.pdf' ? 'application/pdf' : extension === '.zip' ? 'application/zip' : 'application/xml'),
      size: Number(part.body.size || 0),
    });
  }
  for (const child of part.parts || []) collectAttachments(child, result);
  return result;
}

function mapMessage(message) {
  const headers = headersOf(message);
  return {
    id: message.id,
    threadId: message.threadId,
    sender: headers.from || '',
    subject: headers.subject || '(Sin asunto)',
    receivedAt: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : '',
    snippet: '',
    attachments: collectAttachments(message.payload),
  };
}

function decodeBase64Url(value) {
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64');
}

function ensureConfigured(response) {
  const missing = missingConfiguration();
  if (missing.length) {
    response.status(503).json({ error: 'La conexión de Google todavía no está configurada en el servidor.', missing });
    return false;
  }
  try { encryptionKey(); } catch (error) {
    response.status(503).json({ error: error.message });
    return false;
  }
  return true;
}

function ensureLocalTenantMode(response) {
  if (process.env.NODE_ENV === 'production') {
    response.status(503).json({ error: 'La integración de Gmail está limitada al entorno local hasta que TraceBill tenga autenticación y aislamiento por empresa.' });
    return false;
  }
  return true;
}

export function createGoogleMailRouter() {
  const router = Router();

  router.get('/status', (_request, response) => {
    if (!ensureLocalTenantMode(response)) return;
    const organization = organizationId();
    const connection = getGoogleMailConnection(organization);
    response.json({
      configured: missingConfiguration().length === 0,
      missing: missingConfiguration(),
      connected: Boolean(connection),
      email: connection?.email || null,
      connectedAt: connection?.connectedAt || null,
      messages: connection ? listGoogleMailMessages(organization) : [],
    });
  });

  router.get('/start', (request, response) => {
    if (!ensureLocalTenantMode(response) || !ensureConfigured(response)) return;
    const state = crypto.randomBytes(32).toString('base64url');
    const stateHash = crypto.createHash('sha256').update(state).digest('hex');
    const organization = organizationId();
    saveGoogleOAuthState(stateHash, organization, Date.now() + STATE_TTL_MS);
    const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const sheetsConnection = getSpreadsheetConnection(organization, 'google');
    authorization.search = new URLSearchParams({
      client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
      redirect_uri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
      response_type: 'code',
      scope: GMAIL_READ_SCOPE,
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent',
      ...(sheetsConnection?.email ? { login_hint: sheetsConnection.email } : {}),
      state,
    }).toString();
    response.redirect(authorization.toString());
  });

  router.get('/callback', async (request, response) => {
    if (!ensureLocalTenantMode(response) || !ensureConfigured(response)) return;
    if (request.query.error) return response.redirect(callbackResult('denied'));
    const state = String(request.query.state || '');
    const code = String(request.query.code || '');
    if (!state || !code) return response.redirect(callbackResult('invalid_state'));
    const stateHash = crypto.createHash('sha256').update(state).digest('hex');
    const organization = consumeGoogleOAuthState(stateHash);
    if (!organization) return response.redirect(callbackResult('invalid_state'));

    try {
      const token = await exchangeCode(code);
      const accessToken = token.access_token;
      const profile = await gmailRequest(accessToken, 'profile');
      const previousConnection = getGoogleMailConnection(organization);
      const sheetsConnection = getSpreadsheetConnection(organization, 'google');
      if (sheetsConnection?.email && sheetsConnection.email.toLowerCase() !== String(profile.emailAddress || '').toLowerCase()) {
        return response.redirect(callbackResult('account_mismatch'));
      }
      const refreshToken = token.refresh_token || (previousConnection && decrypt(previousConnection.encryptedRefreshToken));
      if (!refreshToken) return response.redirect(callbackResult('missing_refresh_token'));
      saveGoogleMailConnection({
        organizationId: organization,
        email: profile.emailAddress,
        encryptedRefreshToken: encrypt(refreshToken),
      });
      return response.redirect(callbackResult('connected'));
    } catch (error) {
      console.error('Google OAuth callback failed:', error.message);
      return response.redirect(callbackResult('oauth_failed'));
    }
  });

  router.post('/sync', async (_request, response) => {
    if (!ensureLocalTenantMode(response) || !ensureConfigured(response)) return;
    const organization = organizationId();
    const connection = getGoogleMailConnection(organization);
    if (!connection) return response.status(409).json({ error: 'Conecta primero una cuenta de Google.' });
    try {
      response.json(await syncOrganizationMailbox(organization, connection));
    } catch (error) {
      console.error('Gmail sync failed:', error.message);
      response.status(502).json({ error: 'No se pudo sincronizar Gmail. Si el permiso venció, desconecta y vuelve a conectar la cuenta.' });
    }
  });

  router.post('/messages/:messageId/attachments/:attachmentId/extract', async (request, response) => {
    if (!ensureLocalTenantMode(response) || !ensureConfigured(response)) return;
    const organization = organizationId();
    const connection = getGoogleMailConnection(organization);
    if (!connection) return response.status(409).json({ error: 'Conecta primero una cuenta de Google.' });
    const cachedMessage = listGoogleMailMessages(organization).find((item) => item.id === request.params.messageId);
    const cachedAttachment = cachedMessage?.attachments.find((item) => item.id === request.params.attachmentId);
    if (!cachedMessage || !cachedAttachment) return response.status(404).json({ error: 'No se encontró ese adjunto sincronizado.' });
    if (cachedAttachment.size > MAX_ATTACHMENT_SIZE) return response.status(413).json({ error: 'El adjunto supera el límite de 10 MB.' });

    try {
      const accessToken = await refreshAccessToken(connection);
      const result = await gmailRequest(accessToken, `messages/${encodeURIComponent(cachedMessage.id)}?format=full`);
      const currentAttachments = collectAttachments(result.payload);
      const attachment = currentAttachments.find((item) => item.id === cachedAttachment.id)
        || currentAttachments.find((item) => item.name === cachedAttachment.name && item.size === cachedAttachment.size);
      if (!attachment) return response.status(404).json({ error: 'El adjunto ya no aparece en este correo de Gmail. Sincroniza de nuevo y prueba otra vez.' });
      const part = collectParts(result.payload).find((candidate) => candidate.body?.attachmentId === attachment.id || (!candidate.body?.attachmentId && `part:${candidate.partId}` === attachment.id));
      if (!part) return response.status(404).json({ error: 'Gmail ya no devolvió el contenido de este adjunto. Sincroniza de nuevo y prueba otra vez.' });
      let encoded = part.body?.data;
      if (!encoded) {
        if (attachment.id.startsWith('part:')) return response.status(404).json({ error: 'Gmail no entregó el contenido de este adjunto. Sincroniza de nuevo y prueba otra vez.' });
        const downloaded = await gmailRequest(accessToken, `messages/${encodeURIComponent(cachedMessage.id)}/attachments/${encodeURIComponent(attachment.id)}`);
        encoded = downloaded.data;
      }
      const attachmentBuffer = decodeBase64Url(encoded || '');
      if (!attachmentBuffer.length) return response.status(422).json({ error: 'El adjunto llegó vacío.' });
      if (attachmentBuffer.length > MAX_ATTACHMENT_SIZE) return response.status(413).json({ error: 'El adjunto supera el límite de 10 MB.' });

      const isZip = path.extname(attachment.name).toLowerCase() === '.zip';
      let document = { name: attachment.name, extension: path.extname(attachment.name).toLowerCase(), buffer: attachmentBuffer };
      let sourceAttachmentId = attachment.id;
      if (isZip) {
        const entries = listInvoiceFilesInZip(attachmentBuffer);
        if (!entries.length) return response.status(422).json({ error: 'El ZIP no contiene comprobantes PDF o XML.' });
        if (request.body?.entryIndex == null) return response.json({ requiresSelection: true, entries });
        const entryIndex = Number(request.body.entryIndex);
        if (!Number.isInteger(entryIndex)) return response.status(400).json({ error: 'Selecciona un archivo válido dentro del ZIP.' });
        document = readInvoiceFileFromZip(attachmentBuffer, entryIndex);
        sourceAttachmentId = `${attachment.id}:zip:${entryIndex}`;
      }

      const file = {
        originalname: document.name,
        mimetype: document.extension === '.pdf' ? 'application/pdf' : 'application/xml',
        size: document.buffer.length,
        buffer: document.buffer,
      };
      const password = typeof request.body?.password === 'string' ? request.body.password : '';
      const extraction = withReceivedDateFallback(
        await extractPaymentProof(file, dataDir, { password }),
        cachedMessage.receivedAt,
      );
      const sourceRef = crypto.randomUUID();
      const extension = document.extension;
      await fs.writeFile(path.join(uploadDir, `${sourceRef}${extension}`), document.buffer, { flag: 'wx' });
      response.json({
        ...extraction,
        sourceRef,
        originalFileName: document.name,
        fileSize: document.buffer.length,
        sourceEmail: cachedMessage.sender,
        sourceSubject: cachedMessage.subject,
        sourceMessageId: cachedMessage.id,
        sourceAttachmentId,
      });
    } catch (error) {
      if (error instanceof PdfPasswordRequiredError) {
        return response.status(422).json({ error: error.message, requiresPassword: true, incorrectPassword: error.incorrect });
      }
      console.error('Gmail attachment extraction failed:', error.message);
      response.status(422).json({ error: error.message || 'No se pudo extraer el comprobante del adjunto.' });
    }
  });

  router.delete('/connection', async (_request, response) => {
    if (!ensureLocalTenantMode(response)) return;
    const organization = organizationId();
    const connection = getGoogleMailConnection(organization);
    if (connection) {
      try {
        const token = decrypt(connection.encryptedRefreshToken);
        if (process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET) {
          await fetch('https://oauth2.googleapis.com/revoke', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token }),
          });
        }
      } catch (error) {
        console.error('Google token revocation failed:', error.message);
      }
      deleteGoogleMailConnection(organization);
    }
    response.status(204).end();
  });

  return router;
}

function collectParts(part, result = []) {
  if (!part) return result;
  result.push(part);
  for (const child of part.parts || []) collectParts(child, result);
  return result;
}

async function syncOrganizationMailbox(organization, connection = getGoogleMailConnection(organization)) {
  if (!connection) return { messages: [], checked: 0, found: 0 };
  const accessToken = await refreshAccessToken(connection);
  const query = encodeURIComponent('in:inbox newer_than:90d has:attachment {filename:pdf filename:xml filename:zip}');
  const page = await gmailRequest(accessToken, `messages?q=${query}&maxResults=50`);
  let found = 0;
  for (const listed of page.messages || []) {
    if (hasGoogleMailMessage(organization, listed.id)) continue;
    const detail = await gmailRequest(accessToken, `messages/${encodeURIComponent(listed.id)}?format=full`);
    const message = mapMessage(detail);
    if (message.attachments.length === 0) continue;
    saveGoogleMailMessage({ organizationId: organization, message });
    found += 1;
  }
  return { messages: listGoogleMailMessages(organization), checked: (page.messages || []).length, found };
}

export function startGoogleMailSyncScheduler() {
  if (process.env.NODE_ENV === 'production' || missingConfiguration().length > 0) return null;
  let running = false;
  const poll = async () => {
    if (running) return;
    running = true;
    try {
      await syncOrganizationMailbox(organizationId());
    } catch (error) {
      console.error('Scheduled Gmail sync failed:', error.message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(poll, 5 * 60 * 1000);
  timer.unref();
  poll();
  return timer;
}
