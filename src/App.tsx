import { useEffect, useMemo, useRef, useState } from 'react';
import { InvoiceWorkbook, type WorkbookInvoice } from './InvoiceWorkbook';

type Page = 'dashboard' | 'invoices' | 'create' | 'alerts' | 'reports' | 'settings' | 'workbook';
type Invoice = WorkbookInvoice;

type Tax = { code?: string; name: string; rate: number | null; taxableAmount?: number | null; amount: number | null };
type Item = { lineNumber?: string; description: string; itemCode?: string; quantity: number | null; unitCode?: string; unitPrice: number | null; subtotal: number | null; taxes: Tax[] };
type Draft = {
  invoiceNumber: string; supplierName: string; supplierNit: string; cufe: string;
  issueDate: string; dueDate: string; currency: string; subtotal: string; taxTotal: string;
  total: string; description: string; owner: string; category: string; taxes: Tax[]; items: Item[];
  fieldStates: Record<string, { status: 'extracted' | 'missing' | 'review'; source?: string | null }>;
  sourceType: string; sourceRef: string; originalFileName: string; extractionNotes: string[];
  sourceEmail: string; sourceSubject: string; sourceMessageId: string; sourceAttachmentId: string;
  documentType: string; paymentStatus: string; amountPaid: string; paymentMethod: string;
};
type GmailAttachment = { id: string; name: string; mimeType: string; size: number };
type ArchiveEntry = { index: number; name: string; size: number; extension: string };
type AttachmentDialogState = { message: GmailMessage; attachment: GmailAttachment; entries: ArchiveEntry[]; entryIndex?: number; needsPassword: boolean; incorrectPassword: boolean };
type GmailMessage = { id: string; threadId: string; sender: string; subject: string; receivedAt: string; snippet: string; attachments: GmailAttachment[] };
type GoogleStatus = { configured: boolean; missing: string[]; connected: boolean; email: string | null; connectedAt: string | null; messages: GmailMessage[] };

const reviewStates = ['Recibida', 'En revisión', 'Aprobada'];

const nav = [
  ['dashboard', 'grid', 'Dashboard'], ['invoices', 'file', 'Facturas'], ['alerts', 'bell', 'Alertas'],
  ['reports', 'chart', 'Reportes'], ['settings', 'gear', 'Configuración'],
] as const;

const statusClass: Record<string, string> = {
  Recibida: 'blue', Pendiente: 'amber', 'En revisión': 'cyan',
  Aprobada: 'green', Pagada: 'emerald', Vencida: 'red',
};
const money = (value: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(value);

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></>,
    file: <><path d="M6 2h8l4 4v16H6z"/><path d="M14 2v5h5M9 12h6M9 16h6"/></>,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></>,
    chart: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></>,
    gear: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a2 2 0 0 0 .4 2.2l.1.1-2.6 2.6-.1-.1a2 2 0 0 0-2.2-.4 2 2 0 0 0-1.2 1.8V22h-3.6v-.8A2 2 0 0 0 9 19.4a2 2 0 0 0-2.2.4l-.1.1-2.6-2.6.1-.1A2 2 0 0 0 4.6 15a2 2 0 0 0-1.8-1.2H2v-3.6h.8A2 2 0 0 0 4.6 9a2 2 0 0 0-.4-2.2l-.1-.1 2.6-2.6.1.1A2 2 0 0 0 9 4.6a2 2 0 0 0 1.2-1.8V2h3.6v.8A2 2 0 0 0 15 4.6a2 2 0 0 0 2.2-.4l.1-.1 2.6 2.6-.1.1a2 2 0 0 0-.4 2.2 2 2 0 0 0 1.8 1.2h.8v3.6h-.8A2 2 0 0 0 19.4 15z"/></>,
    search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></>,
    plus: <path d="M12 5v14M5 12h14"/>,
    menu: <path d="M4 7h16M4 12h16M4 17h16"/>,
    close: <path d="m6 6 12 12M18 6 6 18"/>,
    arrow: <path d="m9 18 6-6-6-6"/>,
    upload: <><path d="M12 16V4m0 0L7 9m5-5 5 5"/><path d="M4 15v5h16v-5"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
    download: <><path d="M12 3v12m0 0 5-5m-5 5-5-5"/><path d="M4 19h16"/></>,
    mail: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></>,
    refresh: <><path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M5.6 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.4-3"/></>,
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    dots: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function Status({ value }: { value: string }) {
  return <span className={`status ${statusClass[value] || 'blue'}`}><i />{value}</span>;
}

function Sidebar({ page, setPage, open, close }: { page: Page; setPage: (p: Page) => void; open: boolean; close: () => void }) {
  return <>
    {open && <button className="scrim" onClick={close} aria-label="Cerrar menú" />}
    <aside className={open ? 'sidebar open' : 'sidebar'}>
      <div className="brand"><span className="brand-mark"><Icon name="file" size={19}/></span><strong>TraceBill</strong></div>
      <nav>
        {nav.map(([id, icon, label]) => <button key={id} className={page === id || (page === 'create' && id === 'invoices') || (page === 'workbook' && id === 'invoices') ? 'active' : ''} onClick={() => { setPage(id); close(); }}>
          <Icon name={icon}/><span>{label}</span>{id === 'alerts' && <b className="badge">3</b>}
        </button>)}
      </nav>
      <div className="sidebar-user"><span className="avatar">LG</span><div><strong>Laura Gómez</strong><small>Administradora</small></div><Icon name="dots"/></div>
    </aside>
  </>;
}

function Header({ title, subtitle, onMenu, onNotices }: { title: string; subtitle: string; onMenu: () => void; onNotices: () => void }) {
  return <header className="topbar">
    <button className="mobile-menu icon-btn" onClick={onMenu}><Icon name="menu"/></button>
    <div className="page-title"><h1>{title}</h1><p>{subtitle}</p></div>
    <div className="top-actions">
      <button className="notice-btn" onClick={onNotices}><Icon name="bell"/><i /></button>
      <div className="user-label"><div><strong>Laura Gómez</strong><small>Tecno Construcciones S.A.</small></div><span className="avatar">LG</span></div>
    </div>
  </header>;
}

function Stats({ invoices, onPick }: { invoices: Invoice[]; onPick?: (status: string) => void }) {
  const balance = (invoice: Invoice) => Math.max(0, invoice.amount - Number(invoice.amountPaid || 0));
  const items = [
    ['Recibida','Por revisar', invoices.filter(i => i.status === 'Recibida').length, 'blue'],
    ['', 'Por pagar', invoices.filter(i => i.documentType !== 'receipt' && balance(i) > 0).length, 'amber'],
    ['', 'Pagadas', invoices.filter(i => i.paymentStatus === 'paid').length, 'emerald'],
    ['', 'Registradas', invoices.length, 'cyan'],
  ];
  return <div className="stats">{items.map(([key, label, count, tone]) => {
    return <button className="stat-card" key={label} onClick={() => key && onPick?.(key)}>
      <span className={`stat-icon ${tone}`}><Icon name={key === 'Pagada' ? 'check' : 'file'} size={17}/></span>
      <strong>{count}</strong><span>{label}</span><small>{key ? 'Ver facturas' : 'En este libro'}</small>
    </button>;
  })}</div>;
}

function Dashboard({ invoices, goInvoices, openInvoice }: { invoices: Invoice[]; goInvoices: (status?: string) => void; openInvoice: (i: Invoice) => void }) {
  const chart = reviewStates.map((status, index) => [status, invoices.filter(invoice => invoice.status === status).length, ['blue', 'cyan', 'green'][index]]);
  const peak = Math.max(1, ...chart.map(([, count]) => Number(count)));
  const upcoming = invoices.filter(invoice => invoice.documentType !== 'receipt' && invoice.paymentStatus !== 'paid' && invoice.dueDate && invoice.dueDate >= new Date().toISOString().slice(0,10)).sort((a,b) => (a.dueDate || '').localeCompare(b.dueDate || '')).slice(0,3);
  return <>
    <Stats invoices={invoices} onPick={goInvoices}/>
    <div className="dashboard-grid">
      <section className="card chart-card"><div className="section-head"><div><h2>Distribución por estado de revisión</h2><p>Todas las facturas registradas</p></div></div>
        <div className="bars">{chart.map(([name, count, color]) => <div className="bar-item" key={String(name)}><b style={{height: `${Number(count) ? Math.max(8, Number(count) / peak * 100) : 3}%`}} className={String(color)} title={`${count} facturas`} /><span>{name} ({count})</span></div>)}</div>
      </section>
      <section className="card due-card"><div className="section-head"><div><h2>Próximas a vencer</h2><p>Requieren tu atención</p></div><button className="link" onClick={() => goInvoices()}>Ver todas</button></div>
        {upcoming.map((i, idx) =>
          <button className="due-row" key={i.id} onClick={() => openInvoice(i)}><span className={`date-box ${idx === 0 ? 'urgent' : ''}`}><b>{(i.dueDate || '').slice(8,10)}</b><small>{(i.dueDate || '').slice(5,7)}</small></span><span><strong>{i.provider}</strong><small>{dateLabel(i.dueDate || '')}</small></span><span><b>{money(Math.max(0, i.amount - Number(i.amountPaid || 0)))}</b><Status value={i.paymentStatus === 'partial' ? 'Pago parcial' : 'Pendiente'}/></span></button>
        )}
        {upcoming.length === 0 && <p className="empty-report">No tienes pagos próximos registrados.</p>}
      </section>
    </div>
    <section className="card recent"><div className="section-head"><div><h2>Facturas recientes</h2><p>Últimos movimientos registrados</p></div><button className="link" onClick={() => goInvoices()}>Ver todas <Icon name="arrow" size={14}/></button></div>
      <InvoiceTable invoices={invoices.slice(0,5)} openInvoice={openInvoice}/>
    </section>
  </>;
}

function InvoiceTable({ invoices, openInvoice }: { invoices: Invoice[]; openInvoice: (i: Invoice) => void }) {
  return <div className="table-wrap"><table><thead><tr><th>N° factura</th><th>Proveedor</th><th>Emisión</th><th>Vencimiento</th><th>Valor</th><th>Responsable</th><th>Revisión</th><th>Pago / saldo</th><th /></tr></thead>
    <tbody>{invoices.map(i => <tr key={i.id} onClick={() => openInvoice(i)}><td><button className="invoice-id">{i.id}</button></td><td><strong>{i.provider}</strong><small>{i.category}</small></td><td>{i.received}</td><td>{i.due}</td><td><strong>{money(i.amount)}</strong></td><td>{i.owner}</td><td><Status value={i.status}/></td><td><strong>{i.paymentStatus === 'paid' ? 'Pagada' : i.paymentStatus === 'partial' ? 'Parcial' : 'Pendiente'}</strong><small>Saldo: {money(Math.max(0, i.amount - Number(i.amountPaid || 0)))}</small></td><td><button className="row-arrow" aria-label="Ver detalle"><Icon name="arrow" size={16}/></button></td></tr>)}</tbody>
  </table>{invoices.length === 0 && <div className="empty"><Icon name="search" size={28}/><strong>No encontramos facturas</strong><span>Prueba ajustando los filtros.</span></div>}</div>;
}

function Invoices({ invoices, initialStatus, create, openInvoice, openWorkbook }: { invoices: Invoice[]; initialStatus: string; create: () => void; openInvoice: (i: Invoice) => void; openWorkbook: () => void }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState(initialStatus);
  const [provider, setProvider] = useState('');
  const shown = useMemo(() => invoices.filter(i =>
    (!search || `${i.id} ${i.provider}`.toLowerCase().includes(search.toLowerCase())) &&
    (!status || i.status === status) && (!provider || i.provider === provider)
  ), [invoices, search, status, provider]);
  return <>
    <div className="toolbar">
      <label className="search"><Icon name="search"/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar factura o proveedor..." /></label>
      <select value={status} onChange={e => setStatus(e.target.value)}><option value="">Todos los estados de revisión</option>{reviewStates.map(s => <option key={s}>{s}</option>)}</select>
      <select value={provider} onChange={e => setProvider(e.target.value)}><option value="">Todos los proveedores</option>{[...new Set(invoices.map(i => i.provider))].map(p => <option key={p}>{p}</option>)}</select>
      <button className="secondary workbook-open-button" onClick={openWorkbook}><Icon name="file"/> Ver Google Sheets</button>
      <button className="primary" onClick={create}><Icon name="plus"/> Registrar factura</button>
    </div>
    <div className="filter-chips">{reviewStates.map(s => <button className={status === s ? 'selected' : ''} onClick={() => setStatus(status === s ? '' : s)} key={s}><i className={statusClass[s]}/>{s} <b>{invoices.filter(i => i.status === s).length}</b></button>)}</div>
    <section className="card invoice-list"><div className="list-title"><div><h2>Listado de facturas</h2><p>{shown.length} resultados</p></div><button className="secondary" onClick={() => { setSearch(''); setStatus(''); setProvider(''); }}>Limpiar filtros</button></div><InvoiceTable invoices={shown} openInvoice={openInvoice}/></section>
  </>;
}

function dateLabel(value: string) {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }).format(date);
}

function statusLabel(status?: string) {
  if (status === 'extracted') return 'Extraído';
  if (status === 'missing') return 'Falta';
  if (status === 'review') return 'Revisar';
  return undefined;
}

function invoiceFromApi(invoice: any): Invoice {
  return {
    id: invoice.invoiceNumber,
    databaseId: invoice.id,
    provider: invoice.supplierName,
    received: dateLabel(invoice.issueDate),
    due: dateLabel(invoice.dueDate),
    amount: Number(invoice.total || 0),
    invoiceNumber: invoice.invoiceNumber,
    supplierNit: invoice.supplierNit || null,
    cufe: invoice.cufe || null,
    issueDate: invoice.issueDate || null,
    dueDate: invoice.dueDate || null,
    currency: invoice.currency || 'COP',
    subtotal: invoice.subtotal ?? null,
    taxTotal: invoice.taxTotal ?? null,
    description: invoice.description || null,
    sourceType: invoice.sourceType || null,
    originalFileName: invoice.originalFileName || null,
    createdAt: invoice.createdAt || null,
    taxes: invoice.taxes || [],
    items: invoice.items || [],
    owner: invoice.owner || 'Laura Gómez',
    status: invoice.status || 'Recibida',
    documentType: invoice.documentType || 'invoice',
    paymentStatus: invoice.paymentStatus || 'unpaid',
    amountPaid: Number(invoice.amountPaid || 0),
    paymentMethod: invoice.paymentMethod || null,
    category: invoice.category || 'Servicios',
    sourceEmail: invoice.sourceEmail || null,
    sourceSubject: invoice.sourceSubject || null,
    storedFileName: invoice.storedFileName || null,
  };
}

const emptyDraft = (): Draft => ({
  invoiceNumber: '', supplierName: '', supplierNit: '', cufe: '', issueDate: '', dueDate: '',
  currency: 'COP', subtotal: '', taxTotal: '', total: '', description: '', owner: 'Laura Gómez',
  category: 'Servicios', taxes: [], items: [], fieldStates: {}, sourceType: '', sourceRef: '',
  originalFileName: '', extractionNotes: [], sourceEmail: '', sourceSubject: '', sourceMessageId: '', sourceAttachmentId: '',
  documentType: 'invoice', paymentStatus: 'unpaid', amountPaid: '0', paymentMethod: '',
});

function draftFromExtraction(result: any, fallbackName = ''): Draft {
  return {
    ...emptyDraft(), invoiceNumber: result.invoiceNumber || '', supplierName: result.supplierName || '',
    supplierNit: result.supplierNit || '', cufe: result.cufe || '', issueDate: result.issueDate || '',
    dueDate: result.dueDate || '', currency: result.currency || 'COP',
    subtotal: result.subtotal == null ? '' : String(result.subtotal),
    taxTotal: result.taxTotal == null ? '' : String(result.taxTotal),
    total: result.total == null ? '' : String(result.total), description: result.description || '',
    taxes: result.taxes || [], items: result.items || [], fieldStates: result.fieldStates || {},
    sourceType: result.sourceType || 'xml', sourceRef: result.sourceRef || '',
    originalFileName: result.originalFileName || fallbackName, extractionNotes: result.extractionNotes || [],
    sourceEmail: result.sourceEmail || '', sourceSubject: result.sourceSubject || '',
    sourceMessageId: result.sourceMessageId || '', sourceAttachmentId: result.sourceAttachmentId || '',
  };
}

function CreateInvoice({ save, cancel, initialDraft }: { save: (i: Invoice) => void; cancel: () => void; initialDraft?: Draft | null }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<Draft>(() => initialDraft || emptyDraft());
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const update = (key: keyof Draft, value: any) => setForm(current => ({
    ...current, [key]: value,
    ...((key === 'taxes' || key === 'items') && current.fieldStates[key] ? { fieldStates: { ...current.fieldStates, [key]: { ...current.fieldStates[key], status: 'review' } } } : {}),
  }));
  const updateValue = (key: keyof Draft, value: any, fieldName?: string) => setForm(current => ({
    ...current, [key]: value,
    ...(fieldName && current.fieldStates[fieldName] ? { fieldStates: { ...current.fieldStates, [fieldName]: { ...current.fieldStates[fieldName], status: 'review' } } } : {}),
  }));
  const upload = async (file?: File) => {
    if (!file) return;
    setError(''); setProcessing(true);
    try {
      const body = new FormData(); body.append('file', file);
      const response = await fetch('/api/invoices/extract', { method: 'POST', body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo leer la factura.');
      setForm(draftFromExtraction(result, file.name));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo procesar el archivo.');
    } finally {
      setProcessing(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };
  const submit = async () => {
    setError(''); setSaving(true);
    try {
      const response = await fetch('/api/invoices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        ...form, total: Number(form.total), subtotal: form.subtotal === '' ? null : Number(form.subtotal),
        taxTotal: form.taxTotal === '' ? null : Number(form.taxTotal), status: 'Recibida',
        amountPaid: form.paymentStatus === 'paid' ? Number(form.total) : Number(form.amountPaid || 0),
      }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo guardar la factura.');
      save(invoiceFromApi(result));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar la factura.');
    } finally { setSaving(false); }
  };
  const fieldStatus = (key: string) => statusLabel(form.fieldStates[key]?.status);
  const updateTax = (index: number, key: keyof Tax, value: any) => update('taxes', form.taxes.map((tax, i) => i === index ? { ...tax, [key]: value } : tax));
  const updateItem = (index: number, key: keyof Item, value: any) => update('items', form.items.map((item, i) => i === index ? { ...item, [key]: value } : item));
  return <>
    <div className="ai-banner"><span><Icon name={form.sourceType ? 'check' : 'upload'}/><span><strong>{form.sourceType ? 'Extracción de factura lista para revisar' : 'Carga y extracción de factura'}</strong><small>{form.sourceType ? 'Confirma los datos, impuestos y productos antes de registrar.' : 'Sube un XML DIAN o PDF. El PDF se lee con texto local u OCR en español.'}</small></span></span><b>{form.sourceType === 'xml' ? 'XML DIAN' : form.sourceType === 'pdf_ocr' ? 'PDF · OCR' : form.sourceType === 'pdf_text' ? 'PDF · texto' : 'Local'}</b></div>
    <div className="create-grid">
      <div>
        <section className="card upload-card"><div className="section-head"><div><h2>Documento de factura</h2><p>{form.originalFileName || 'XML DIAN o PDF · Máximo 10 MB'}</p></div>{form.sourceType && <span className="processed"><Icon name="check" size={14}/> Procesado</span>}</div>
          <input ref={inputRef} type="file" accept=".xml,.pdf,application/xml,text/xml,application/pdf" hidden onChange={e => upload(e.target.files?.[0])}/>
          <button className="document-preview" onClick={() => inputRef.current?.click()} disabled={processing}>
            <span className="pdf">{form.originalFileName.toLowerCase().endsWith('.xml') ? 'XML' : 'PDF'}</span><span><strong>{processing ? 'Extrayendo datos…' : form.originalFileName || 'Selecciona un documento'}</strong><small>{processing ? 'El procesamiento se realiza en este equipo' : form.sourceType ? 'Archivo procesado y listo para revisar' : 'XML o PDF · Extracción local · Máx. 10 MB'}</small></span><span className="secondary"><Icon name="upload" size={15}/>{form.originalFileName ? 'Cambiar archivo' : 'Subir archivo'}</span>
          </button>
          {form.sourceEmail && <p className="email-origin-note"><Icon name="mail" size={14}/><span>Recibida desde <strong>{form.sourceEmail}</strong><small>{form.sourceSubject}</small></span></p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {form.extractionNotes.map(note => <p className="review-note" key={note}>{note}</p>)}
        </section>
        <section className="card form-card"><div className="section-head"><div><h2>Datos de la factura {form.sourceType && <span className="ai-tag">{form.sourceType === 'xml' ? 'XML DIAN' : 'Extraído'}</span>}</h2><p>Los campos se pueden corregir antes de guardar</p></div></div>
          <div className="form-grid">
            <Field label="N° de factura" status={fieldStatus('invoiceNumber')}><input value={form.invoiceNumber} onChange={e => updateValue('invoiceNumber', e.target.value, 'invoiceNumber')}/></Field>
            <Field label="Proveedor" status={fieldStatus('supplierName')}><input value={form.supplierName} onChange={e => updateValue('supplierName', e.target.value, 'supplierName')}/></Field>
            <Field label="NIT / RUT del proveedor" status={fieldStatus('supplierNit')}><input value={form.supplierNit} onChange={e => updateValue('supplierNit', e.target.value, 'supplierNit')}/></Field>
            <Field label="CUFE" status={fieldStatus('cufe')}><input value={form.cufe} onChange={e => updateValue('cufe', e.target.value, 'cufe')}/></Field>
            <Field label="Fecha de emisión" status={fieldStatus('issueDate')}><input type="date" value={form.issueDate} onChange={e => updateValue('issueDate', e.target.value, 'issueDate')}/></Field>
            <Field label="Fecha de vencimiento" status={fieldStatus('dueDate')}><input type="date" value={form.dueDate} onChange={e => updateValue('dueDate', e.target.value, 'dueDate')}/></Field>
            <Field label="Tipo de documento"><select value={form.documentType} onChange={e => update('documentType', e.target.value)}><option value="invoice">Factura electrónica de compra</option><option value="receipt">Recibo o comprobante de pago</option></select></Field>
            {form.documentType === 'receipt' && <p className="review-note field wide">Se guardará como soporte; no se sumará al saldo de facturas por pagar.</p>}
            <Field label="Situación del pago"><select value={form.paymentStatus} onChange={e => { update('paymentStatus', e.target.value); if (e.target.value === 'paid') update('amountPaid', form.total); if (e.target.value === 'unpaid') update('amountPaid', '0'); }}><option value="unpaid">Pendiente de pago</option><option value="partial">Pago parcial</option><option value="paid">Pagada</option></select></Field>
            {form.paymentStatus !== 'unpaid' && <Field label="Valor pagado"><input type="number" min="0" max={form.total || undefined} value={form.amountPaid} onChange={e => update('amountPaid', e.target.value)}/></Field>}
            <Field label="Medio de pago"><select value={form.paymentMethod} onChange={e => update('paymentMethod', e.target.value)}><option value="">Sin especificar</option><option>Transferencia</option><option>Tarjeta</option><option>Efectivo</option><option>Otro</option></select></Field>
            <Field label="Subtotal" status={fieldStatus('subtotal')}><input type="number" value={form.subtotal} onChange={e => updateValue('subtotal', e.target.value, 'subtotal')}/></Field>
            <Field label="Impuestos" status={fieldStatus('taxTotal')}><input type="number" value={form.taxTotal} onChange={e => updateValue('taxTotal', e.target.value, 'taxTotal')}/></Field>
            <Field label="Valor total" status={fieldStatus('total')}><input type="number" value={form.total} onChange={e => updateValue('total', e.target.value, 'total')}/></Field>
            <Field label="Moneda" status={fieldStatus('currency')}><select value={form.currency} onChange={e => updateValue('currency', e.target.value, 'currency')}><option>COP</option><option>USD</option><option>EUR</option></select></Field>
            <Field label="Categoría"><select value={form.category} onChange={e => update('category', e.target.value)}><option>Tecnología</option><option>Servicios</option><option>Suministros</option><option>Logística</option><option>Administración</option></select></Field>
            <Field label="Concepto / Descripción" wide><textarea value={form.description} onChange={e => update('description', e.target.value)}/></Field>
            <div className="invoice-detail-editor field wide"><div className="editor-head"><strong>Impuestos extraídos {fieldStatus('taxes') && <small className={`field-status ${fieldStatus('taxes') === 'Extraído' ? 'extracted' : fieldStatus('taxes') === 'Falta' ? 'missing' : 'review'}`}>{fieldStatus('taxes')}</small>}</strong><button className="link" type="button" onClick={() => update('taxes', [...form.taxes, { name: 'Impuesto', rate: null, amount: null }])}>+ Agregar impuesto</button></div>
              {form.taxes.length ? form.taxes.map((tax, index) => <div className="editable-row tax-row" key={`tax-${index}`}><input aria-label="Nombre del impuesto" value={tax.name} onChange={e => updateTax(index, 'name', e.target.value)}/><input aria-label="Tarifa porcentual" type="number" placeholder="%" value={tax.rate ?? ''} onChange={e => updateTax(index, 'rate', e.target.value === '' ? null : Number(e.target.value))}/><input aria-label="Valor del impuesto" type="number" placeholder="Valor" value={tax.amount ?? ''} onChange={e => updateTax(index, 'amount', e.target.value === '' ? null : Number(e.target.value))}/><button className="remove-row" type="button" onClick={() => update('taxes', form.taxes.filter((_, i) => i !== index))}>Quitar</button></div>) : <small className="muted-note">No se encontraron impuestos en el archivo.</small>}
            </div>
            <div className="invoice-detail-editor field wide"><div className="editor-head"><strong>Productos o servicios {fieldStatus('items') && <small className={`field-status ${fieldStatus('items') === 'Extraído' ? 'extracted' : fieldStatus('items') === 'Falta' ? 'missing' : 'review'}`}>{fieldStatus('items')}</small>}</strong><button className="link" type="button" onClick={() => update('items', [...form.items, { description: '', quantity: 1, unitPrice: null, subtotal: null, taxes: [] }])}>+ Agregar producto</button></div>
              {form.items.length ? form.items.map((item, index) => <div className="editable-row item-row" key={`item-${index}`}><input aria-label="Descripción de producto" placeholder="Producto o servicio" value={item.description} onChange={e => updateItem(index, 'description', e.target.value)}/><input aria-label="Cantidad" type="number" placeholder="Cantidad" value={item.quantity ?? ''} onChange={e => updateItem(index, 'quantity', e.target.value === '' ? null : Number(e.target.value))}/><input aria-label="Precio unitario" type="number" placeholder="Precio unitario" value={item.unitPrice ?? ''} onChange={e => updateItem(index, 'unitPrice', e.target.value === '' ? null : Number(e.target.value))}/><input aria-label="Subtotal de producto" type="number" placeholder="Subtotal" value={item.subtotal ?? ''} onChange={e => updateItem(index, 'subtotal', e.target.value === '' ? null : Number(e.target.value))}/><input aria-label="Impuesto de producto" type="number" placeholder="Impuesto" value={item.taxes[0]?.amount ?? ''} onChange={e => updateItem(index, 'taxes', [{ ...(item.taxes[0] || { name: 'IVA', code: '01' }), amount: e.target.value === '' ? null : Number(e.target.value) }, ...item.taxes.slice(1)])}/><button className="remove-row" type="button" onClick={() => update('items', form.items.filter((_, i) => i !== index))}>Quitar</button></div>) : <small className="muted-note">No se encontraron productos en el archivo.</small>}
            </div>
          </div>
        </section>
      </div>
      <aside className="create-aside">
        <section className="card summary"><div className="section-head"><h2>Resumen de revisión</h2><b>{form.sourceType ? `${Object.values(form.fieldStates).filter(x => x.status !== 'missing').length} campos leídos` : 'Sin procesar'}</b></div><dl><dt>N° Factura</dt><dd>{form.invoiceNumber || '—'}</dd><dt>Proveedor</dt><dd>{form.supplierName || '—'}</dd><dt>Vencimiento</dt><dd>{dateLabel(form.dueDate)}</dd><dt>Valor total</dt><dd className="accent">{form.total ? money(Number(form.total)) : '—'}</dd><dt>Revisión inicial</dt><dd><Status value="Recibida"/></dd><dt>Situación del pago</dt><dd>{form.paymentStatus === 'paid' ? 'Pagada' : form.paymentStatus === 'partial' ? 'Pago parcial' : 'Pendiente'}</dd><dt>Saldo estimado</dt><dd>{form.total ? money(Math.max(0, Number(form.total) - (form.paymentStatus === 'paid' ? Number(form.total) : Number(form.amountPaid || 0)))) : '—'}</dd></dl></section>
        <section className="card assignment"><h2>Asignación y seguimiento</h2><Field label="Responsable"><select value={form.owner} onChange={e => update('owner', e.target.value)}><option>Laura Gómez</option><option>Carlos Ruiz</option><option>María López</option></select></Field><Field label="Centro de costo"><select><option>Tecnología</option><option>Administración</option></select></Field>
          <h3>Requisitos de registro</h3>{[[!!form.sourceRef, 'Archivo adjunto'],[!!form.invoiceNumber, 'N° de factura completado'],[!!form.supplierName, 'Proveedor seleccionado'],[!!form.issueDate && !!form.total, 'Fechas y valor ingresados']].map(([ok, label]) => <p className={ok ? 'check-line' : 'check-line incomplete'} key={String(label)}><Icon name={ok ? 'check' : 'close'} size={13}/>{label}</p>)}
        </section>
      </aside>
    </div>
    <div className="action-bar"><div><button className="ghost" onClick={cancel}>Cancelar</button></div><button className="primary" onClick={submit} disabled={saving || processing}><Icon name="plus"/>{saving ? 'Guardando…' : 'Registrar factura'}</button></div>
  </>;
}

function Field({ label, wide, status, children }: { label: string; wide?: boolean; status?: string; children: React.ReactNode }) {
  const tone = status === 'Extraído' ? 'extracted' : status === 'Falta' ? 'missing' : 'review';
  return <label className={wide ? 'field wide' : 'field'}><span className="field-label">{label}{status && <small className={`field-status ${tone}`}>{status}</small>}</span>{children}</label>;
}

function Alerts({ invoices, openInvoice }: { invoices: Invoice[]; openInvoice: (i: Invoice) => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const items = invoices.filter(invoice => invoice.documentType !== 'receipt' && invoice.paymentStatus !== 'paid' && invoice.dueDate)
    .map(invoice => ({ invoice, days: Math.ceil((new Date(`${invoice.dueDate}T12:00:00`).getTime() - new Date(`${today}T12:00:00`).getTime()) / 86400000) }))
    .filter(item => item.days <= 7).map(({ invoice, days }) => ({
      title: days < 0 ? 'Factura vencida' : days === 0 ? 'Vence hoy' : `Vence en ${days} ${days === 1 ? 'día' : 'días'}`,
      text: `${invoice.provider} · saldo ${money(Math.max(0, invoice.amount - Number(invoice.amountPaid || 0)))}`,
      tone: days < 0 ? 'red' : 'amber', invoice, time: dateLabel(invoice.dueDate || ''),
    }));
  const [read, setRead] = useState<string[]>([]);
  return <div className="two-col"><section className="card alert-list"><div className="section-head"><div><h2>Centro de alertas</h2><p>Eventos que requieren seguimiento</p></div><button className="secondary" onClick={() => setRead(items.map(x => x.title))}>Marcar todas como leídas</button></div>
    {items.length ? items.map(x => <button className={`alert-item ${read.includes(x.invoice.id) ? 'is-read' : ''}`} key={x.invoice.id} onClick={() => { setRead([...read, x.invoice.id]); openInvoice(x.invoice); }}><span className={`alert-icon ${x.tone}`}><Icon name="bell"/></span><span><strong>{x.title}</strong><p>{x.text}</p><small>{x.invoice.id} · Vencimiento {x.time}</small></span><Icon name="arrow"/></button>) : <p className="empty-report">No hay pagos vencidos o próximos en los próximos 7 días.</p>}
  </section><section className="card preferences"><h2>Preferencias rápidas</h2><p>Elige qué notificaciones quieres recibir.</p>{['Facturas vencidas', 'Próximas a vencer', 'Cambios de estado', 'Resumen semanal'].map((x, i) => <label className="toggle-row" key={x}><span>{x}<small>{i < 2 ? 'Aviso inmediato' : 'Notificación en la plataforma'}</small></span><input type="checkbox" defaultChecked={i !== 3}/><i /></label>)}</section></div>;
}

function Reports({ invoices }: { invoices: Invoice[] }) {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const years = [...new Set(invoices.map(invoice => (invoice.issueDate || invoice.createdAt || '').slice(0, 4)).filter(value => /^\d{4}$/.test(value)))].sort().reverse();
  const yearOptions = years.includes(year) ? years : [year, ...years];
  const reportable = invoices.filter(invoice => invoice.documentType !== 'receipt');
  const yearInvoices = reportable.filter(invoice => (invoice.issueDate || invoice.createdAt || '').startsWith(year));
  const total = yearInvoices.reduce((sum, invoice) => sum + invoice.amount, 0);
  const paid = yearInvoices.reduce((sum, invoice) => sum + Number(invoice.amountPaid || 0), 0);
  const balance = Math.max(0, total - paid);
  const monthly = Array.from({ length: 12 }, (_, month) => yearInvoices.filter(invoice => {
    const date = invoice.issueDate || invoice.createdAt || '';
    return Number(date.slice(5, 7)) === month + 1;
  }).reduce((sum, invoice) => sum + invoice.amount, 0));
  const maxMonthly = Math.max(1, ...monthly);
  const byCategory = [...new Set(yearInvoices.map(invoice => invoice.category || 'Sin categoría'))].map(category => ({ category, amount: yearInvoices.filter(invoice => (invoice.category || 'Sin categoría') === category).reduce((sum, invoice) => sum + invoice.amount, 0) })).sort((a, b) => b.amount - a.amount);
  return <><div className="report-hero"><div><span className="eyebrow">RESUMEN FINANCIERO · {year}</span><h2>{money(total)}</h2><p>{yearInvoices.length} facturas de compra · {money(paid)} pagado · {money(balance)} saldo</p></div><select aria-label="Año del reporte" value={year} onChange={event => setYear(event.target.value)}>{yearOptions.map(value => <option key={value}>{value}</option>)}</select></div>
    <div className="report-grid"><section className="card trend"><div className="section-head"><div><h2>Compras por mes</h2><p>Según las fechas de emisión registradas</p></div></div><div className="bars report-bars">{monthly.map((amount, index) => <div className="bar-item" key={index}><b style={{height: `${Math.max(3, amount / maxMonthly * 100)}%`}} className="blue" title={money(amount)} /><span>{['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'][index]}</span></div>)}</div>{yearInvoices.length === 0 && <p className="empty-report">Aún no hay facturas para {year}. Se mostrarán aquí cuando las registres.</p>}</section>
    <section className="card categories"><h2>Gasto por categoría</h2><p>Distribución del valor total · {year}</p>{byCategory.length ? byCategory.map(({ category, amount }) => <div className="progress" key={category}><span><b>{category}</b><strong>{total ? Math.round(amount / total * 100) : 0}%</strong></span><i><b style={{width:`${total ? amount / total * 100 : 0}%`}}/></i></div>) : <p className="empty-report">Sin categorías para mostrar.</p>}</section></div>
  </>;
}

function GoogleIntegration({ onImportAttachment }: { onImportAttachment: (draft: Draft) => void }) {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [importing, setImporting] = useState('');
  const [attachmentDialog, setAttachmentDialog] = useState<AttachmentDialogState | null>(null);
  const [attachmentPassword, setAttachmentPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const refreshStatus = async () => {
    const response = await fetch('/api/integrations/google/status');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar la conexión de Google.');
    setStatus(result);
  };
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('google');
    if (result) {
      const messages: Record<string, string> = {
        connected: 'Cuenta de Google conectada.', denied: 'Se canceló la autorización de Google.',
        invalid_state: 'La autorización venció o no se pudo validar. Intenta conectar de nuevo.',
        missing_refresh_token: 'Google no entregó acceso persistente. Desconecta TraceBill desde tu cuenta Google e inténtalo de nuevo.',
        account_mismatch: 'Conecta Gmail y Google Sheets con el mismo correo Google.',
        oauth_failed: 'Google no pudo completar la conexión. Revisa la configuración OAuth del servidor.',
      };
      if (result === 'connected') setNotice(messages[result]);
      else setError(messages[result] || 'No se pudo conectar con Google.');
      params.delete('google');
      const query = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    }
    refreshStatus().catch((cause) => setError(cause instanceof Error ? cause.message : 'No se pudo consultar la conexión.')).finally(() => setLoading(false));
    const timer = window.setInterval(() => refreshStatus().catch(() => {}), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const sync = async () => {
    setError(''); setNotice(''); setSyncing(true);
    try {
      const response = await fetch('/api/integrations/google/sync', { method: 'POST' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo sincronizar el buzón.');
      setStatus(current => current ? { ...current, messages: result.messages } : current);
      setNotice(`Sincronización lista: se revisaron ${result.checked} correos y se detectaron ${result.found} con adjuntos de factura.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo sincronizar el buzón.');
    } finally { setSyncing(false); }
  };
  const disconnect = async () => {
    setError(''); setNotice('');
    try {
      const response = await fetch('/api/integrations/google/connection', { method: 'DELETE' });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || 'No se pudo desconectar Google.');
      }
      await refreshStatus();
      setNotice('Buzón desconectado.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo desconectar Google.');
    }
  };
  const importAttachment = async (message: GmailMessage, attachment: GmailAttachment, entryIndex?: number, password = '') => {
    const key = `${message.id}:${attachment.id}`;
    setError(''); setImporting(key);
    try {
      const response = await fetch(`/api/integrations/google/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(attachment.id)}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(entryIndex == null ? {} : { entryIndex }), ...(password ? { password } : {}) }),
      });
      const result = await response.json();
      if (result.requiresSelection) {
        if (result.entries.length === 1) return await importAttachment(message, attachment, result.entries[0].index, password);
        setAttachmentDialog({ message, attachment, entries: result.entries, needsPassword: false, incorrectPassword: false });
        return;
      }
      if (result.requiresPassword) {
        setAttachmentDialog((current) => ({
          message,
          attachment,
          entries: current?.message.id === message.id && current.attachment.id === attachment.id ? current.entries : [],
          entryIndex,
          needsPassword: true,
          incorrectPassword: result.incorrectPassword,
        }));
        setAttachmentPassword('');
        return;
      }
      if (!response.ok) throw new Error(result.error || 'No se pudo extraer el adjunto.');
      setAttachmentDialog(null);
      setAttachmentPassword('');
      onImportAttachment(draftFromExtraction(result, attachment.name));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo importar el adjunto.');
    } finally { setImporting(''); }
  };
  return <div className="settings-content integration-content">
    <div className="settings-heading"><span className="large-avatar google-avatar"><img className="gmail-logo" src="/gmail-logo.png" alt="Gmail" /></span><div><h2>Gmail</h2><p>Conecta el Gmail que recibe facturas. Usa esa misma cuenta al crear tu libro en Google Sheets.</p></div></div>
    {error && <p className="form-error" role="alert">{error}</p>}{notice && <p className="google-notice" role="status"><Icon name="check" size={15}/>{notice}</p>}
    {loading ? <div className="google-loading">Consultando la conexión de Google…</div> : !status ? <section className="google-connect-card"><div className="google-card-heading"><img className="gmail-logo" src="/gmail-logo.png" alt="Gmail" /><div><strong>Servidor de TraceBill no disponible</strong><small>No se pudo consultar el estado de la conexión.</small></div><span className="integration-disconnected">Sin respuesta</span></div><div className="google-setup-instructions"><p>Comprueba que la API local esté iniciada y vuelve a cargar esta sección. TraceBill no ha intentado conectar ninguna cuenta.</p></div></section> : !status.configured ? <section className="google-connect-card"><div className="google-card-heading"><img className="gmail-logo" src="/gmail-logo.png" alt="Gmail" /><div><strong>Gmail</strong><small>El servidor aún no tiene credenciales OAuth de Google configuradas.</small></div><span className="integration-disconnected">No configurado</span></div><div className="google-setup-instructions"><strong>Para activar la conexión real:</strong><ol><li>Crea un cliente OAuth de tipo aplicación web en Google Cloud.</li><li>Registra la URL de retorno que usará TraceBill.</li><li>Agrega las credenciales y la clave de cifrado al archivo local <code>.env</code>.</li></ol><p>Variables pendientes: {status.missing.join(', ') || 'ninguna'}</p></div></section> : !status.connected ? <section className="google-connect-card"><div className="google-card-heading"><img className="gmail-logo" src="/gmail-logo.png" alt="Gmail" /><div><strong>Gmail</strong><small>La autorización abrirá Google y solicitará permiso de solo lectura para Gmail.</small></div><span className="integration-disconnected">Desconectado</span></div><div className="google-connect-details"><div><Icon name="check" size={15}/><span>Se conectará la cuenta que elijas en Google</span></div><div><Icon name="check" size={15}/><span>TraceBill buscará PDF, XML y ZIP recientes en Recibidos</span></div><div><Icon name="check" size={15}/><span>Tú revisas los datos antes de registrar cada factura</span></div></div><a className="primary google-connect-button" href="/api/integrations/google/start"><img className="gmail-logo" src="/gmail-logo.png" alt="Gmail" />Conectar Gmail</a></section> : <>
      <section className="google-connected-card"><div className="google-card-heading"><img className="gmail-logo" src="/gmail-logo.png" alt="Gmail" /><div><strong>{status.email}</strong><small>Cuenta de Gmail conectada a TraceBill</small></div><span className="integration-connected"><i/>Conectado</span></div><div className="google-connection-meta"><span><small>Proveedor</small><strong>Gmail</strong></span><span><small>Correos detectados</small><strong>{status.messages.length}</strong></span><span><small>Sincronización</small><strong>Automática cada 5 min</strong></span></div><div className="google-connected-actions"><button className="primary" onClick={sync} disabled={syncing}><Icon name="refresh"/>{syncing ? 'Sincronizando…' : 'Sincronizar ahora'}</button><button className="ghost" onClick={disconnect}>Desconectar</button><span>Solo lectura · No se envían ni modifican correos</span></div></section>
      <section className="google-activity"><div className="section-head"><div><h2>Correos detectados</h2><p>Mensajes reales con adjuntos PDF, XML o ZIP encontrados en Recibidos</p></div></div>
        {status.messages.length === 0 ? <p className="google-empty">Todavía no hay correos sincronizados. Pulsa “Sincronizar ahora” para revisar el buzón.</p> : <div className="google-activity-list">{status.messages.map(message => <article className="gmail-message" key={message.id}><div className="gmail-message-heading"><span className="gmail-sender-avatar">{(message.sender.match(/^[^<]*/)?.[0] || 'C').trim().slice(0, 2).toUpperCase()}</span><span><strong>{message.sender}</strong><small>{message.subject} · {message.receivedAt ? new Date(message.receivedAt).toLocaleString('es-CO') : ''}</small></span></div>{message.attachments.map(attachment => { const key = `${message.id}:${attachment.id}`; const extension = attachment.name.toLowerCase().split('.').pop(); const kind = extension === 'xml' ? 'xml' : extension === 'zip' ? 'zip' : 'pdf'; return <div className="gmail-attachment-row" key={key}><span className={`attachment-badge ${kind}`}>{kind.toUpperCase()}</span><span className="gmail-attachment-name">{attachment.name}<small>{Math.max(1, Math.round(attachment.size / 1024))} KB</small></span><button className="ghost" disabled={importing === key} onClick={() => importAttachment(message, attachment)}>{importing === key ? 'Leyendo…' : kind === 'zip' ? 'Abrir ZIP' : 'Preparar factura'}</button></div>; })}</article>)}</div>}
      </section>
    </>}
    <div className="google-setup-note"><Icon name="shield" size={15}/><span>TraceBill solicita únicamente permiso de lectura de Gmail. Google puede exigir verificación del permiso antes de habilitar cuentas externas en producción.</span></div>
    {attachmentDialog && <div className="oauth-overlay" role="presentation"><section className="oauth-dialog gmail-import-dialog" role="dialog" aria-modal="true" aria-labelledby="gmail-import-title"><div className="oauth-dialog-brand"><img className="gmail-logo" src="/gmail-logo.png" alt=""/><strong>Preparar factura desde Gmail</strong><button className="icon-btn" onClick={() => {setAttachmentDialog(null);setAttachmentPassword('')}} aria-label="Cerrar">×</button></div><h2 id="gmail-import-title">{attachmentDialog.needsPassword ? 'Ingresa la contraseña del PDF' : 'Elige el archivo de factura'}</h2><p className="oauth-copy">{attachmentDialog.needsPassword ? `El archivo ${attachmentDialog.entries.find(entry => entry.index === attachmentDialog.entryIndex)?.name || attachmentDialog.attachment.name} está protegido. TraceBill usará esta contraseña solo para abrir el PDF en este equipo.` : `TraceBill encontró ${attachmentDialog.entries.length} archivos PDF/XML dentro de ${attachmentDialog.attachment.name}.`}</p>{attachmentDialog.needsPassword ? <label className="gmail-password-field">Contraseña del PDF<input autoFocus type="password" autoComplete="off" value={attachmentPassword} onChange={event => setAttachmentPassword(event.target.value)} onKeyDown={event => {if (event.key === 'Enter' && attachmentPassword) importAttachment(attachmentDialog.message, attachmentDialog.attachment, attachmentDialog.entryIndex, attachmentPassword)}} placeholder="Escribe la contraseña"/></label> : <label className="gmail-password-field">Factura<select value={attachmentDialog.entryIndex ?? ''} onChange={event => setAttachmentDialog(current => current ? {...current, entryIndex: Number(event.target.value)} : current)}><option value="" disabled>Selecciona un PDF o XML</option>{attachmentDialog.entries.map(entry => <option value={entry.index} key={entry.index}>{entry.name} · {Math.max(1, Math.round(entry.size / 1024))} KB</option>)}</select></label>}{attachmentDialog.incorrectPassword && <p className="form-error" role="alert">La contraseña no coincide. Revisa el dato e inténtalo de nuevo.</p>}<div className="oauth-actions"><button className="ghost" onClick={() => {setAttachmentDialog(null);setAttachmentPassword('')}}>Cancelar</button><button className="primary" disabled={importing !== '' || (attachmentDialog.needsPassword ? !attachmentPassword : attachmentDialog.entryIndex == null)} onClick={() => importAttachment(attachmentDialog.message, attachmentDialog.attachment, attachmentDialog.entryIndex, attachmentPassword)}>{importing ? 'Procesando…' : 'Continuar'}</button></div></section></div>}
  </div>;
}

function Settings({ onImportAttachment }: { onImportAttachment: (draft: Draft) => void }) {
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab') === 'Integraciones' ? 'Integraciones' : 'Perfil');
  const [saved, setSaved] = useState(false);
  return <section className="card settings-card"><div className="settings-tabs">{['Perfil','Empresa','Notificaciones','Integraciones'].map(x => <button className={tab === x ? 'active' : ''} onClick={() => {setTab(x);setSaved(false)}} key={x}>{x}</button>)}</div>
    {tab === 'Integraciones' ? <GoogleIntegration onImportAttachment={onImportAttachment}/> : <div className="settings-content"><div className="settings-heading"><span className="large-avatar">{tab.slice(0,2).toUpperCase()}</span><div><h2>{tab}</h2><p>Administra la información y preferencias de {tab.toLowerCase()}.</p></div></div>
      <div className="form-grid">{tab === 'Perfil' ? <><Field label="Nombre completo"><input defaultValue="Laura Gómez"/></Field><Field label="Correo electrónico"><input defaultValue="laura.gomez@tecno.com"/></Field><Field label="Cargo"><input defaultValue="Administradora financiera"/></Field><Field label="Teléfono"><input defaultValue="+57 300 555 0182"/></Field></> : tab === 'Empresa' ? <><Field label="Razón social"><input defaultValue="Tecno Construcciones S.A.S."/></Field><Field label="NIT"><input defaultValue="901.456.789-2"/></Field><Field label="Ciudad"><input defaultValue="Bogotá, Colombia"/></Field><Field label="Moneda principal"><select><option>COP — Peso colombiano</option></select></Field></> : <><Field label="Canal principal"><select><option>Correo y plataforma</option><option>Solo plataforma</option></select></Field><Field label="Frecuencia"><select><option>Inmediata</option><option>Resumen diario</option></select></Field></>}</div>
      <button className="primary settings-save" onClick={() => setSaved(true)}><Icon name="check"/>{saved ? 'Cambios guardados' : 'Guardar cambios'}</button>
    </div>}
  </section>;
}

function Drawer({ invoice, close, update }: { invoice: Invoice | null; close: () => void; update: (changes: Partial<Invoice>) => void }) {
  if (!invoice) return null;
  const balance = Math.max(0, invoice.amount - Number(invoice.amountPaid || 0));
  return <><button className="drawer-scrim" onClick={close}/><aside className="drawer"><div className="drawer-head"><div><span className="eyebrow">DETALLE DE FACTURA</span><h2>{invoice.id}</h2></div><button className="icon-btn" onClick={close}><Icon name="close"/></button></div>
    <div className="provider-block"><span className="company-mark">{invoice.provider.slice(0,2).toUpperCase()}</span><div><strong>{invoice.provider}</strong><span>{invoice.documentType === 'receipt' ? 'Recibo o comprobante' : invoice.category}</span></div><Status value={invoice.status}/></div>
    {invoice.storedFileName && <section className="drawer-section"><div className="section-head"><div><h3>Documento original</h3><p>{invoice.originalFileName || 'Archivo adjunto'}</p></div><a className="secondary" href={`/api/invoices/${encodeURIComponent(invoice.databaseId || invoice.id)}/file`} target="_blank" rel="noreferrer">Abrir aparte</a></div><iframe className="invoice-file-preview" title="Documento original de factura" src={`/api/invoices/${encodeURIComponent(invoice.databaseId || invoice.id)}/file`} /></section>}
    <dl className="detail-list"><dt>Documento</dt><dd>{invoice.documentType === 'receipt' ? 'Recibo / comprobante' : 'Factura electrónica de compra'}</dd><dt>Valor del documento</dt><dd className="big">{money(invoice.amount)}</dd><dt>Pagado</dt><dd>{money(Number(invoice.amountPaid || 0))}</dd><dt>Saldo pendiente</dt><dd>{money(balance)}</dd><dt>Fecha de emisión</dt><dd>{dateLabel(invoice.issueDate || '')}</dd><dt>Vencimiento</dt><dd>{dateLabel(invoice.dueDate || '')}</dd><dt>Revisión</dt><dd>{invoice.status}</dd><dt>Pago</dt><dd>{invoice.paymentStatus === 'paid' ? 'Pagada' : invoice.paymentStatus === 'partial' ? 'Pago parcial' : 'Pendiente'}</dd><dt>Responsable</dt><dd>{invoice.owner}</dd>{invoice.supplierNit && <><dt>NIT proveedor</dt><dd>{invoice.supplierNit}</dd></>}{invoice.cufe && <><dt>CUFE</dt><dd className="cufe-value">{invoice.cufe}</dd></>}{invoice.sourceEmail && <><dt>Correo de origen</dt><dd>{invoice.sourceEmail}</dd></>}</dl>
    {invoice.description && <section className="drawer-section"><h3>Concepto</h3><p>{invoice.description}</p></section>}
    <section className="drawer-section"><h3>Productos y servicios ({invoice.items?.length || 0})</h3>{invoice.items?.length ? <div className="invoice-items-list">{invoice.items.map((item, index) => <article key={`${item.lineNumber}-${index}`}><strong>{item.description}</strong><span>{item.quantity ?? '—'} {item.unitCode || ''} × {item.unitPrice == null ? '—' : money(item.unitPrice)}</span><b>{item.subtotal == null ? '—' : money(item.subtotal)}</b>{item.taxes?.length ? <small>Impuestos: {item.taxes.map(tax => `${tax.name || 'Impuesto'} ${money(Number(tax.amount || 0))}`).join(' · ')}</small> : null}</article>)}</div> : <p className="document-xml-note">No se encontraron líneas detalladas. Revisa el XML/PDF original o completa los conceptos al registrar.</p>}</section>
    {invoice.taxes?.length ? <section className="drawer-section"><h3>Impuestos</h3>{invoice.taxes.map((tax, index) => <p className="tax-summary" key={`${tax.name}-${index}`}>{tax.name}{tax.rate == null ? '' : ` · ${tax.rate}%`} <strong>{tax.amount == null ? '—' : money(tax.amount)}</strong></p>)}</section> : null}
    <div className="timeline"><h3>Revisión de la factura</h3>{['Recibida','En revisión','Aprobada'].map((x,i) => <div className="timeline-row" key={x}><i className={reviewStates.indexOf(invoice.status) >= i ? 'done' : ''}><Icon name="check" size={12}/></i><span><strong>{x}</strong><small>{i === 0 ? invoice.received : i === 1 ? 'Verifica datos, valores y archivo' : 'Confirmación humana de la factura'}</small></span></div>)}</div>
    <div className="drawer-actions"><label>Revisión<select value={invoice.status} onChange={e => update({ status: e.target.value })}>{reviewStates.map(s => <option key={s}>{s}</option>)}</select></label><label>Pago<select value={invoice.paymentStatus || 'unpaid'} onChange={e => { const paymentStatus = e.target.value; let amountPaid = paymentStatus === 'paid' ? invoice.amount : paymentStatus === 'unpaid' ? 0 : Number(invoice.amountPaid || 0); if (paymentStatus === 'partial' && amountPaid <= 0) { const entered = window.prompt('¿Cuánto has pagado de esta factura?', ''); if (entered === null) return; amountPaid = Number(entered); } update({ paymentStatus, amountPaid }); }}><option value="unpaid">Pendiente</option><option value="partial">Parcial</option><option value="paid">Pagada</option></select></label>{invoice.paymentStatus === 'partial' && <label>Valor pagado<input type="number" min="0" max={invoice.amount} defaultValue={invoice.amountPaid || 0} onBlur={e => update({ amountPaid: Number(e.target.value) })}/></label>}</div>
  </aside></>;
}

export default function App() {
  const [page, setPage] = useState<Page>(() => {
    const requested = new URLSearchParams(window.location.search).get('page');
    return requested === 'settings' || requested === 'workbook' ? requested : 'dashboard';
  });
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [menu, setMenu] = useState(false);
  const [notices, setNotices] = useState(false);
  const [selected, setSelected] = useState<Invoice | null>(null);
  const [initialStatus, setInitialStatus] = useState('');
  const [emailDraft, setEmailDraft] = useState<Draft | null>(null);
  const [highlightedInvoiceId, setHighlightedInvoiceId] = useState('');
  useEffect(() => {
    fetch('/api/invoices').then(response => response.ok ? response.json() : []).then((records: any[]) => {
      const persisted = records.map(invoiceFromApi);
      setInvoices(persisted);
    }).catch(() => { /* La pantalla puede abrirse aun si el backend local no está activo. */ });
  }, []);
  const meta: Record<Page, [string,string]> = {
    dashboard: ['Dashboard','Panorama general y trazabilidad de tus facturas'],
    invoices: ['Facturas','Gestiona todas las facturas recibidas de tus proveedores'],
    create: ['Registrar factura','Carga y registra una nueva factura en el sistema'],
    alerts: ['Alertas','Mantente al día con vencimientos y cambios importantes'],
    reports: ['Reportes','Analiza el comportamiento financiero de tus facturas'],
    settings: ['Configuración','Personaliza tu cuenta y las preferencias de TraceBill'],
    workbook: ['Libro de facturas','Consulta tus facturas en una hoja dentro de TraceBill'],
  };
  const goInvoices = (status = '') => { setInitialStatus(status); setPage('invoices'); };
  const save = (invoice: Invoice) => { setInvoices(current => [invoice, ...current.filter(item => item.id !== invoice.id)]); setPage('workbook'); setInitialStatus(''); setSelected(null); setHighlightedInvoiceId(invoice.id); setEmailDraft(null); };
  const prepareEmailInvoice = (draft: Draft) => { setEmailDraft(draft); setPage('create'); };
  const updateStatus = async (changes: Partial<Invoice>) => {
    if (!selected) return;
    const response = await fetch(`/api/invoices/${encodeURIComponent(selected.databaseId || selected.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) });
    const result = await response.json();
    if (!response.ok) { window.alert(result.error || 'No se pudo actualizar la factura.'); return; }
    const next = invoiceFromApi(result);
    setInvoices(current => current.map(i => i.id === selected.id ? next : i)); setSelected(next);
    void fetch('/api/integrations/spreadsheets/status').then(response => response.json()).then(status => {
      if (!status.providers?.google?.connected) return;
      return fetch('/api/integrations/spreadsheets/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoiceNumbers: [next.invoiceNumber || next.id] }) });
    }).catch(() => {});
  };
  return <div className="app-shell">
    <Sidebar page={page} setPage={setPage} open={menu} close={() => setMenu(false)}/>
    <main><Header title={meta[page][0]} subtitle={meta[page][1]} onMenu={() => setMenu(true)} onNotices={() => setNotices(!notices)}/>
      {notices && <div className="notices-pop"><div className="section-head"><h2>Notificaciones</h2><button onClick={() => setNotices(false)}><Icon name="close"/></button></div><button onClick={() => {setNotices(false);setPage('alerts')}}><span className="alert-icon red"><Icon name="bell"/></span><span><strong>1 factura vencida</strong><small>Requiere atención inmediata</small></span></button><button onClick={() => {setNotices(false);setPage('alerts')}}><span className="alert-icon green"><Icon name="check"/></span><span><strong>Factura aprobada</strong><small>Sistemas Tecno S.A.</small></span></button></div>}
      <div className="content">
        {page === 'dashboard' && <Dashboard invoices={invoices} goInvoices={goInvoices} openInvoice={setSelected}/>}
        {page === 'invoices' && <Invoices key={initialStatus} invoices={invoices} initialStatus={initialStatus} create={() => setPage('create')} openInvoice={setSelected} openWorkbook={() => setPage('workbook')}/>}
        {page === 'create' && <CreateInvoice key={emailDraft?.sourceRef || 'manual'} initialDraft={emailDraft} save={save} cancel={() => {setPage('invoices');setEmailDraft(null)}}/>}
        {page === 'alerts' && <Alerts invoices={invoices} openInvoice={setSelected}/>}
        {page === 'reports' && <Reports invoices={invoices}/>}
        {page === 'settings' && <Settings onImportAttachment={prepareEmailInvoice}/>}
        {page === 'workbook' && <InvoiceWorkbook invoices={invoices} initialInvoiceId={highlightedInvoiceId} onBack={() => setPage('invoices')}/>}
      </div>
    </main>
    <Drawer invoice={selected} close={() => setSelected(null)} update={updateStatus}/>
  </div>;
}
