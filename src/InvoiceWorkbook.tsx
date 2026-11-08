import { useMemo, useState } from 'react';

export type WorkbookInvoice = {
  id: string;
  provider: string;
  received: string;
  due: string;
  amount: number;
  owner: string;
  status: string;
  category: string;
  invoiceNumber?: string;
  supplierNit?: string | null;
  cufe?: string | null;
  issueDate?: string | null;
  dueDate?: string | null;
  currency?: string;
  subtotal?: number | null;
  taxTotal?: number | null;
  description?: string | null;
  sourceType?: string | null;
  sourceEmail?: string | null;
  originalFileName?: string | null;
  createdAt?: string | null;
  taxes?: { name: string; rate: number | null; amount: number | null }[];
  items?: {
    lineNumber?: string;
    description: string;
    itemCode?: string | null;
    quantity: number | null;
    unitCode?: string | null;
    unitPrice: number | null;
    subtotal: number | null;
    taxes?: { name?: string; amount: number | null }[];
  }[];
};

type Sheet = 'invoices' | 'items';

const money = (value: number | null | undefined, currency = 'COP') =>
  value == null
    ? '—'
    : new Intl.NumberFormat('es-CO', { style: 'currency', currency, maximumFractionDigits: 0 }).format(value);

const date = (value?: string | null) => {
  if (!value) return '—';
  const parsed = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }).format(parsed);
};

function SpreadsheetIcon() {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18m6-18v18"/>
  </svg>;
}

export function InvoiceWorkbook({
  invoices,
  initialInvoiceId,
  onBack,
}: {
  invoices: WorkbookInvoice[];
  initialInvoiceId?: string;
  onBack: () => void;
}) {
  const [sheet, setSheet] = useState<Sheet>('invoices');
  const [search, setSearch] = useState('');
  const visibleInvoices = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('es-CO');
    if (!query) return invoices;
    return invoices.filter(invoice => [
      invoice.invoiceNumber || invoice.id,
      invoice.provider,
      invoice.supplierNit,
      invoice.cufe,
      invoice.status,
      invoice.category,
      invoice.owner,
    ].join(' ').toLocaleLowerCase('es-CO').includes(query));
  }, [invoices, search]);
  const byCurrency = (amountFor: (invoice: WorkbookInvoice) => number) => {
    const totals = new Map<string, number>();
    invoices.forEach(invoice => {
      const currency = invoice.currency || 'COP';
      totals.set(currency, (totals.get(currency) || 0) + amountFor(invoice));
    });
    return Array.from(totals, ([currency, amount]) => money(amount, currency)).join(' · ') || money(0);
  };
  const total = byCurrency(invoice => invoice.amount);
  const subtotal = byCurrency(invoice => invoice.subtotal ?? invoice.amount);
  const taxes = byCurrency(invoice => invoice.taxTotal ?? 0);
  const highlightedRow = visibleInvoices.findIndex(invoice => invoice.id === initialInvoiceId);
  const itemRows = visibleInvoices.flatMap(invoice => (invoice.items || []).map((item, index) => ({ invoice, item, index })));

  return <section className="invoice-workbook" aria-label="Libro de facturas en TraceBill">
    <div className="workbook-heading">
      <div className="workbook-title-group">
        <span className="workbook-icon"><SpreadsheetIcon/></span>
        <div><span className="eyebrow">LIBRO DE FACTURAS</span><h2>Facturas registradas</h2><p>Consulta y organiza las facturas en una hoja dentro de TraceBill.</p></div>
      </div>
      <div className="workbook-heading-actions"><span className="workbook-local-badge"><i/>Disponible en la aplicación</span><button className="secondary" onClick={onBack}>Volver a facturas</button></div>
    </div>

    <div className="workbook-summary" aria-label="Resumen del libro">
      <div><span>Facturas</span><strong>{invoices.length}</strong><small>Registros guardados</small></div>
      <div><span>Subtotal</span><strong title={subtotal}>{subtotal}</strong><small>Antes de impuestos · por moneda</small></div>
      <div><span>Impuestos</span><strong title={taxes}>{taxes}</strong><small>IVA y otros tributos · por moneda</small></div>
      <div className="workbook-total"><span>Total por moneda</span><strong title={total}>{total}</strong><small>Suma de facturas</small></div>
    </div>

    <div className="workbook-toolbar">
      <div className="workbook-tabs" role="tablist" aria-label="Hojas del libro">
        <button role="tab" aria-selected={sheet === 'invoices'} className={sheet === 'invoices' ? 'active' : ''} onClick={() => setSheet('invoices')}>Facturas <b>{visibleInvoices.length}</b></button>
        <button role="tab" aria-selected={sheet === 'items'} className={sheet === 'items' ? 'active' : ''} onClick={() => setSheet('items')}>Productos y servicios <b>{itemRows.length}</b></button>
      </div>
      <label className="workbook-search"><span aria-hidden="true">⌕</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar en el libro" aria-label="Buscar en el libro"/></label>
    </div>

    <div className="workbook-grid-frame">
      <div className="workbook-grid-scroll">
        {sheet === 'invoices' ? <table className="workbook-grid">
          <thead><tr className="workbook-letters"><th className="row-number">#</th>{['A','B','C','D','E','F','G','H','I','J','K','L','M','N'].map(letter => <th key={letter}>{letter}</th>)}</tr>
            <tr><th className="row-number">1</th><th>N° factura</th><th>Proveedor</th><th>NIT / RUT</th><th>CUFE</th><th>Emisión</th><th>Vencimiento</th><th>Subtotal</th><th>Impuestos</th><th>Total</th><th>Moneda</th><th>Categoría</th><th>Responsable</th><th>Estado</th><th>Origen</th></tr></thead>
          <tbody>{visibleInvoices.map((invoice, index) => <tr key={invoice.id} className={invoice.id === initialInvoiceId ? 'highlighted' : ''}>
            <th className="row-number">{index + 2}</th><td className="workbook-number-cell">{invoice.invoiceNumber || invoice.id}</td><td>{invoice.provider || '—'}</td><td>{invoice.supplierNit || '—'}</td><td className="workbook-cufe">{invoice.cufe || '—'}</td><td>{date(invoice.issueDate) === '—' ? invoice.received : date(invoice.issueDate)}</td><td>{date(invoice.dueDate) === '—' ? invoice.due : date(invoice.dueDate)}</td><td className="numeric-cell">{money(invoice.subtotal ?? invoice.amount, invoice.currency)}</td><td className="numeric-cell">{money(invoice.taxTotal, invoice.currency)}</td><td className="numeric-cell workbook-amount">{money(invoice.amount, invoice.currency)}</td><td>{invoice.currency || 'COP'}</td><td>{invoice.category}</td><td>{invoice.owner}</td><td><span className={`workbook-status ${invoice.status.toLowerCase().replaceAll(' ', '-')}`}>{invoice.status}</span></td><td>{invoice.sourceEmail ? 'Correo' : invoice.sourceType ? invoice.sourceType.toUpperCase() : 'Manual'}</td>
          </tr>)}</tbody>
        </table> : <table className="workbook-grid item-sheet">
          <thead><tr className="workbook-letters"><th className="row-number">#</th>{['A','B','C','D','E','F','G','H'].map(letter => <th key={letter}>{letter}</th>)}</tr>
            <tr><th className="row-number">1</th><th>N° factura</th><th>Proveedor</th><th>Línea</th><th>Producto o servicio</th><th>Cantidad</th><th>Valor unitario</th><th>Impuesto</th><th>Subtotal</th></tr></thead>
          <tbody>{itemRows.map(({ invoice, item, index }, row) => <tr key={`${invoice.id}-${index}`}>
            <th className="row-number">{row + 2}</th><td className="workbook-number-cell">{invoice.invoiceNumber || invoice.id}</td><td>{invoice.provider || '—'}</td><td>{item.lineNumber || index + 1}</td><td>{item.description || '—'}</td><td className="numeric-cell">{item.quantity ?? '—'}</td><td className="numeric-cell">{money(item.unitPrice, invoice.currency)}</td><td className="numeric-cell">{money(item.taxes?.reduce((sum, tax) => sum + (tax.amount ?? 0), 0), invoice.currency)}</td><td className="numeric-cell workbook-amount">{money(item.subtotal, invoice.currency)}</td>
          </tr>)}</tbody>
        </table>}
        {sheet === 'invoices' && visibleInvoices.length === 0 && <div className="workbook-empty">No hay facturas que coincidan con la búsqueda.</div>}
        {sheet === 'items' && itemRows.length === 0 && <div className="workbook-empty">Las facturas registradas no tienen productos o servicios detallados.</div>}
      </div>
      <div className="workbook-grid-footer"><span><i/> Libro guardado en TraceBill</span><span>{sheet === 'invoices' ? `${visibleInvoices.length} filas` : `${itemRows.length} filas`}</span></div>
    </div>
    {highlightedRow >= 0 && <p className="workbook-save-note" role="status">La factura recién registrada está resaltada en la hoja.</p>}
  </section>;
}
