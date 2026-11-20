import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '../../../..');
export const dataDir = path.resolve(process.env.TRACEBILL_DATA_DIR || path.join(projectRoot, 'data'));
export const uploadDir = path.join(dataDir, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const database = new Database(path.join(dataDir, 'tracebill.sqlite'));
database.pragma('journal_mode = WAL');
database.pragma('foreign_keys = ON');
database.exec(`
  CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    invoice_number TEXT NOT NULL,
    supplier_name TEXT NOT NULL,
    supplier_nit TEXT,
    cufe TEXT,
    issue_date TEXT,
    due_date TEXT,
    currency TEXT NOT NULL DEFAULT 'COP',
    subtotal REAL,
    tax_total REAL,
    total REAL NOT NULL,
    description TEXT,
    owner TEXT NOT NULL DEFAULT 'Laura Gómez',
    category TEXT NOT NULL DEFAULT 'Servicios',
    status TEXT NOT NULL DEFAULT 'Pendiente',
    document_type TEXT NOT NULL DEFAULT 'invoice',
    payment_status TEXT NOT NULL DEFAULT 'unpaid',
    amount_paid REAL NOT NULL DEFAULT 0,
    payment_method TEXT,
    source_type TEXT,
    source_email TEXT,
    source_subject TEXT,
    source_message_id TEXT,
    source_attachment_id TEXT,
    original_file_name TEXT,
    stored_file_name TEXT,
    field_states TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    payment_date TEXT NOT NULL,
    payment_reference TEXT,
    supplier_name TEXT NOT NULL,
    supplier_nit TEXT,
    currency TEXT NOT NULL DEFAULT 'COP',
    amount REAL NOT NULL,
    description TEXT,
    owner TEXT NOT NULL DEFAULT 'Laura Gómez',
    category TEXT NOT NULL DEFAULT 'Servicios',
    status TEXT NOT NULL DEFAULT 'Recibida',
    payment_method TEXT,
    source_type TEXT,
    source_email TEXT,
    source_subject TEXT,
    source_message_id TEXT,
    source_attachment_id TEXT,
    original_file_name TEXT,
    stored_file_name TEXT,
    field_states TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS invoice_taxes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    code TEXT,
    name TEXT NOT NULL,
    rate REAL,
    taxable_amount REAL,
    amount REAL
  );
  CREATE TABLE IF NOT EXISTS invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    line_number TEXT,
    description TEXT NOT NULL,
    item_code TEXT,
    quantity REAL,
    unit_code TEXT,
    unit_price REAL,
    subtotal REAL,
    taxes TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS google_mail_connections (
    organization_id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    encrypted_refresh_token TEXT NOT NULL,
    connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS google_oauth_states (
    state_hash TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS google_mail_messages (
    organization_id TEXT NOT NULL,
    gmail_message_id TEXT NOT NULL,
    thread_id TEXT,
    sender TEXT,
    subject TEXT,
    received_at TEXT,
    snippet TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, gmail_message_id)
  );
`);

const invoiceColumns = new Set(database.pragma('table_info(invoices)').map((column) => column.name));
for (const column of ['source_email', 'source_subject', 'source_message_id', 'source_attachment_id', 'payment_method']) {
  if (!invoiceColumns.has(column)) database.exec(`ALTER TABLE invoices ADD COLUMN ${column} TEXT`);
}
if (!invoiceColumns.has('document_type')) database.exec("ALTER TABLE invoices ADD COLUMN document_type TEXT NOT NULL DEFAULT 'invoice'");
if (!invoiceColumns.has('payment_status')) database.exec("ALTER TABLE invoices ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unpaid'");
if (!invoiceColumns.has('amount_paid')) database.exec('ALTER TABLE invoices ADD COLUMN amount_paid REAL NOT NULL DEFAULT 0');
database.exec("UPDATE invoices SET payment_status = 'paid', amount_paid = total WHERE status = 'Pagada' AND payment_status = 'unpaid'");
database.exec("UPDATE invoices SET status = 'Aprobada' WHERE status IN ('Pagada', 'Vencida')");
database.exec("UPDATE invoices SET status = 'Recibida' WHERE status = 'Pendiente'");
database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS invoices_unique_gmail_attachment
  ON invoices(source_message_id, source_attachment_id)
  WHERE source_message_id IS NOT NULL AND source_attachment_id IS NOT NULL`);
database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS payments_unique_gmail_attachment
  ON payments(source_message_id, source_attachment_id)
  WHERE source_message_id IS NOT NULL AND source_attachment_id IS NOT NULL`);

function nested(sql, invoiceId, rows) {
  const insert = database.prepare(sql);
  for (const row of rows ?? []) insert.run(invoiceId, ...row);
}

function deserialize(row) {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    supplierName: row.supplier_name,
    supplierNit: row.supplier_nit,
    cufe: row.cufe,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    currency: row.currency,
    subtotal: row.subtotal,
    taxTotal: row.tax_total,
    total: row.total,
    description: row.description,
    owner: row.owner,
    category: row.category,
    status: row.status,
    documentType: row.document_type,
    paymentStatus: row.payment_status,
    amountPaid: row.amount_paid,
    paymentMethod: row.payment_method,
    sourceType: row.source_type,
    sourceEmail: row.source_email,
    sourceSubject: row.source_subject,
    sourceMessageId: row.source_message_id,
    sourceAttachmentId: row.source_attachment_id,
    originalFileName: row.original_file_name,
    storedFileName: row.stored_file_name,
    fieldStates: JSON.parse(row.field_states || '{}'),
    createdAt: row.created_at,
    taxes: database.prepare('SELECT code, name, rate, taxable_amount AS taxableAmount, amount FROM invoice_taxes WHERE invoice_id = ?').all(row.id),
    items: database.prepare('SELECT line_number AS lineNumber, description, item_code AS itemCode, quantity, unit_code AS unitCode, unit_price AS unitPrice, subtotal, taxes FROM invoice_items WHERE invoice_id = ?').all(row.id).map((item) => ({ ...item, taxes: JSON.parse(item.taxes || '[]') })),
  };
}

export function listInvoices() {
  return database.prepare('SELECT * FROM invoices ORDER BY created_at DESC').all().map(deserialize);
}

function deserializePayment(row) {
  return {
    id: row.id,
    paymentDate: row.payment_date,
    paymentReference: row.payment_reference,
    supplierName: row.supplier_name,
    supplierNit: row.supplier_nit,
    currency: row.currency,
    amount: row.amount,
    description: row.description,
    owner: row.owner,
    category: row.category,
    status: row.status,
    paymentMethod: row.payment_method,
    sourceType: row.source_type,
    sourceEmail: row.source_email,
    sourceSubject: row.source_subject,
    sourceMessageId: row.source_message_id,
    sourceAttachmentId: row.source_attachment_id,
    originalFileName: row.original_file_name,
    storedFileName: row.stored_file_name,
    fieldStates: JSON.parse(row.field_states || '{}'),
    createdAt: row.created_at,
  };
}

export function listPayments() {
  return database.prepare('SELECT * FROM payments ORDER BY payment_date DESC, created_at DESC').all().map(deserializePayment);
}

export function savePayment(payload) {
  const id = randomUUID();
  database.prepare(`INSERT INTO payments (
    id, payment_date, payment_reference, supplier_name, supplier_nit, currency, amount, description,
    owner, category, status, payment_method, source_type, source_email, source_subject,
    source_message_id, source_attachment_id, original_file_name, stored_file_name, field_states
  ) VALUES (
    @id, @paymentDate, @paymentReference, @supplierName, @supplierNit, @currency, @amount, @description,
    @owner, @category, @status, @paymentMethod, @sourceType, @sourceEmail, @sourceSubject,
    @sourceMessageId, @sourceAttachmentId, @originalFileName, @storedFileName, @fieldStates
  )`).run({
    id,
    paymentDate: payload.paymentDate,
    paymentReference: payload.paymentReference || null,
    supplierName: payload.supplierName,
    supplierNit: payload.supplierNit || null,
    currency: payload.currency || 'COP',
    amount: payload.amount,
    description: payload.description || null,
    owner: payload.owner || 'Laura Gómez',
    category: payload.category || 'Servicios',
    status: payload.status || 'Recibida',
    paymentMethod: payload.paymentMethod || null,
    sourceType: payload.sourceType || null,
    sourceEmail: payload.sourceEmail || null,
    sourceSubject: payload.sourceSubject || null,
    sourceMessageId: payload.sourceMessageId || null,
    sourceAttachmentId: payload.sourceAttachmentId || null,
    originalFileName: payload.originalFileName || null,
    storedFileName: payload.storedFileName || null,
    fieldStates: JSON.stringify(payload.fieldStates || {}),
  });
  return getPayment(id);
}

export function getPayment(id) {
  const row = database.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  return row ? deserializePayment(row) : null;
}

export function updatePayment(id, payload) {
  const current = getPayment(id);
  if (!current) return null;
  database.prepare(`UPDATE payments SET status = ?, payment_method = ?, amount = ?, payment_date = ?,
    payment_reference = ?, supplier_name = ?, supplier_nit = ?, currency = ?, category = ?, description = ?
    WHERE id = ?`).run(
    payload.status ?? current.status,
    payload.paymentMethod ?? current.paymentMethod,
    payload.amount ?? current.amount,
    payload.paymentDate ?? current.paymentDate,
    payload.paymentReference ?? current.paymentReference,
    payload.supplierName ?? current.supplierName,
    payload.supplierNit ?? current.supplierNit,
    payload.currency ?? current.currency,
    payload.category ?? current.category,
    payload.description ?? current.description,
    id,
  );
  return getPayment(id);
}

export function saveInvoice(payload) {
  const id = randomUUID();
  const transaction = database.transaction(() => {
    database.prepare(`INSERT INTO invoices (
      id, invoice_number, supplier_name, supplier_nit, cufe, issue_date, due_date, currency,
      subtotal, tax_total, total, description, owner, category, status, source_type,
      source_email, source_subject, source_message_id, source_attachment_id,
      original_file_name, stored_file_name, field_states, document_type, payment_status, amount_paid, payment_method
    ) VALUES (
      @id, @invoiceNumber, @supplierName, @supplierNit, @cufe, @issueDate, @dueDate, @currency,
      @subtotal, @taxTotal, @total, @description, @owner, @category, @status, @sourceType,
      @sourceEmail, @sourceSubject, @sourceMessageId, @sourceAttachmentId,
      @originalFileName, @storedFileName, @fieldStates, @documentType, @paymentStatus, @amountPaid, @paymentMethod
    )`).run({
      id,
      invoiceNumber: payload.invoiceNumber,
      supplierName: payload.supplierName,
      supplierNit: payload.supplierNit || null,
      cufe: payload.cufe || null,
      issueDate: payload.issueDate || null,
      dueDate: payload.dueDate || null,
      currency: payload.currency || 'COP',
      subtotal: payload.subtotal ?? null,
      taxTotal: payload.taxTotal ?? null,
      total: payload.total,
      description: payload.description || null,
      owner: payload.owner || 'Laura Gómez',
      category: payload.category || 'Servicios',
      status: payload.status || 'Pendiente',
      sourceType: payload.sourceType || null,
      sourceEmail: payload.sourceEmail || null,
      sourceSubject: payload.sourceSubject || null,
      sourceMessageId: payload.sourceMessageId || null,
      sourceAttachmentId: payload.sourceAttachmentId || null,
      originalFileName: payload.originalFileName || null,
      storedFileName: payload.storedFileName || null,
      fieldStates: JSON.stringify(payload.fieldStates || {}),
      documentType: payload.documentType || 'invoice',
      paymentStatus: payload.paymentStatus || 'unpaid',
      amountPaid: Number(payload.amountPaid || 0),
      paymentMethod: payload.paymentMethod || null,
    });
    nested('INSERT INTO invoice_taxes (invoice_id, code, name, rate, taxable_amount, amount) VALUES (?, ?, ?, ?, ?, ?)', id,
      (payload.taxes || []).map((tax) => [tax.code || null, tax.name || 'Impuesto', tax.rate ?? null, tax.taxableAmount ?? null, tax.amount ?? null]));
    nested('INSERT INTO invoice_items (invoice_id, line_number, description, item_code, quantity, unit_code, unit_price, subtotal, taxes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id,
      (payload.items || []).map((item, index) => [item.lineNumber || String(index + 1), item.description || 'Producto', item.itemCode || null, item.quantity ?? null, item.unitCode || null, item.unitPrice ?? null, item.subtotal ?? null, JSON.stringify(item.taxes || [])]));
  });
  transaction();
  return getInvoice(id);
}

export function getInvoice(id) {
  const row = database.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
  return row ? deserialize(row) : null;
}

export function updateInvoice(id, payload) {
  const current = getInvoice(id);
  if (!current) return null;
  database.prepare(`UPDATE invoices SET status = ?, payment_status = ?, amount_paid = ?, payment_method = ? WHERE id = ?`)
    .run(payload.status ?? current.status, payload.paymentStatus ?? current.paymentStatus,
      payload.amountPaid ?? current.amountPaid, payload.paymentMethod ?? current.paymentMethod, id);
  return getInvoice(id);
}

export function saveGoogleOAuthState(stateHash, organizationId, expiresAt) {
  database.transaction(() => {
    database.prepare('DELETE FROM google_oauth_states WHERE expires_at < ?').run(Date.now());
    database.prepare('INSERT INTO google_oauth_states (state_hash, organization_id, expires_at) VALUES (?, ?, ?)')
      .run(stateHash, organizationId, expiresAt);
  })();
}

export function consumeGoogleOAuthState(stateHash) {
  return database.transaction(() => {
    const row = database.prepare('SELECT organization_id, expires_at FROM google_oauth_states WHERE state_hash = ?').get(stateHash);
    database.prepare('DELETE FROM google_oauth_states WHERE state_hash = ?').run(stateHash);
    if (!row || row.expires_at < Date.now()) return null;
    return row.organization_id;
  })();
}

export function getGoogleMailConnection(organizationId) {
  return database.prepare(`SELECT organization_id AS organizationId, email,
    encrypted_refresh_token AS encryptedRefreshToken, connected_at AS connectedAt
    FROM google_mail_connections WHERE organization_id = ?`).get(organizationId) ?? null;
}

export function saveGoogleMailConnection({ organizationId, email, encryptedRefreshToken }) {
  database.prepare(`INSERT INTO google_mail_connections (organization_id, email, encrypted_refresh_token)
    VALUES (@organizationId, @email, @encryptedRefreshToken)
    ON CONFLICT(organization_id) DO UPDATE SET email = excluded.email,
      encrypted_refresh_token = excluded.encrypted_refresh_token, connected_at = CURRENT_TIMESTAMP`)
    .run({ organizationId, email, encryptedRefreshToken });
}

export function deleteGoogleMailConnection(organizationId) {
  database.transaction(() => {
    database.prepare('DELETE FROM google_mail_connections WHERE organization_id = ?').run(organizationId);
    database.prepare('DELETE FROM google_mail_messages WHERE organization_id = ?').run(organizationId);
  })();
}

export function saveGoogleMailMessage({ organizationId, message }) {
  database.prepare(`INSERT INTO google_mail_messages (
    organization_id, gmail_message_id, thread_id, sender, subject, received_at, snippet, attachments_json
  ) VALUES (@organizationId, @id, @threadId, @sender, @subject, @receivedAt, @snippet, @attachmentsJson)
  ON CONFLICT(organization_id, gmail_message_id) DO UPDATE SET
    thread_id = excluded.thread_id, sender = excluded.sender, subject = excluded.subject,
    received_at = excluded.received_at, snippet = excluded.snippet,
    attachments_json = excluded.attachments_json, synced_at = CURRENT_TIMESTAMP`).run({
    organizationId,
    id: message.id,
    threadId: message.threadId || null,
    sender: message.sender || null,
    subject: message.subject || '(Sin asunto)',
    receivedAt: message.receivedAt || null,
    snippet: message.snippet || '',
    attachmentsJson: JSON.stringify(message.attachments || []),
  });
}

export function listGoogleMailMessages(organizationId) {
  return database.prepare(`SELECT gmail_message_id AS id, thread_id AS threadId, sender, subject,
    received_at AS receivedAt, snippet, attachments_json AS attachmentsJson, synced_at AS syncedAt
    FROM google_mail_messages WHERE organization_id = ? ORDER BY received_at DESC LIMIT 50`).all(organizationId)
    .map((row) => ({ ...row, attachments: JSON.parse(row.attachmentsJson || '[]'), attachmentsJson: undefined }));
}

export function hasGoogleMailMessage(organizationId, messageId) {
  return Boolean(database.prepare('SELECT 1 FROM google_mail_messages WHERE organization_id = ? AND gmail_message_id = ?').get(organizationId, messageId));
}
