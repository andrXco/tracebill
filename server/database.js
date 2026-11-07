import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const here = path.dirname(fileURLToPath(import.meta.url));
export const dataDir = path.resolve(process.env.TRACEBILL_DATA_DIR || path.join(here, '..', 'data'));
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
    source_type TEXT,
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
`);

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
    sourceType: row.source_type,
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

export function saveInvoice(payload) {
  const id = randomUUID();
  const transaction = database.transaction(() => {
    database.prepare(`INSERT INTO invoices (
      id, invoice_number, supplier_name, supplier_nit, cufe, issue_date, due_date, currency,
      subtotal, tax_total, total, description, owner, category, status, source_type,
      original_file_name, stored_file_name, field_states
    ) VALUES (
      @id, @invoiceNumber, @supplierName, @supplierNit, @cufe, @issueDate, @dueDate, @currency,
      @subtotal, @taxTotal, @total, @description, @owner, @category, @status, @sourceType,
      @originalFileName, @storedFileName, @fieldStates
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
      originalFileName: payload.originalFileName || null,
      storedFileName: payload.storedFileName || null,
      fieldStates: JSON.stringify(payload.fieldStates || {}),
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
