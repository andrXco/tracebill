import { useEffect, useMemo, useRef, useState } from 'react';
import { InvoiceWorkbook } from '../features/spreadsheets/InvoiceWorkbook';

type Page = 'dashboard' | 'invoices' | 'create' | 'alerts' | 'reports' | 'settings' | 'workbook';
type PaymentRecord = {
  id: string; databaseId?: string; paymentDate: string; paymentReference?: string | null;
  supplierName: string; supplierNit?: string | null; currency: string; amount: number;
  description?: string | null; owner: string; category: string; status: string;
  paymentMethod?: string | null; sourceType?: string | null; sourceEmail?: string | null;
  sourceSubject?: string | null; sourceMessageId?: string | null; sourceAttachmentId?: string | null;
  originalFileName?: string | null; storedFileName?: string | null; createdAt?: string | null;
  fieldStates?: Record<string, { status: 'extracted' | 'missing' | 'review'; source?: string | null }>;
};
type HistoricalInvoice = {
  id: string; invoiceNumber: string; supplierName: string; issueDate?: string | null;
  total: number; currency: string; category?: string | null;
  originalFileName?: string | null; storedFileName?: string | null;
};
type Draft = {
  paymentDate: string; paymentReference: string; paymentAmount: string;
  supplierName: string; supplierNit: string; currency: string; paymentMethod: string;
  description: string; owner: string; category: string;
  fieldStates: Record<string, { status: 'extracted' | 'missing' | 'review'; source?: string | null }>;
  sourceType: string; sourceRef: string; originalFileName: string; extractionNotes: string[];
  sourceEmail: string; sourceSubject: string; sourceMessageId: string; sourceAttachmentId: string;
};
type GmailAttachment = { id: string; name: string; mimeType: string; size: number };
type ArchiveEntry = { index: number; name: string; size: number; extension: string };
type AttachmentDialogState = { message: GmailMessage; attachment: GmailAttachment; entries: ArchiveEntry[]; entryIndex?: number; needsPassword: boolean; incorrectPassword: boolean };
type GmailMessage = { id: string; threadId: string; sender: string; subject: string; receivedAt: string; snippet: string; attachments: GmailAttachment[] };
type GoogleStatus = { configured: boolean; missing: string[]; connected: boolean; email: string | null; connectedAt: string | null; messages: GmailMessage[] };

const reviewStates = ['Recibida', 'En revisión', 'Aprobada'];

const nav = [
  ['dashboard', 'grid', 'Dashboard'], ['invoices', 'file', 'Pagos'], ['alerts', 'bell', 'Revisión'],
  ['reports', 'chart', 'Reportes'], ['settings', 'gear', 'Configuración'],
] as const;

const statusClass: Record<string, string> = {
  Recibida: 'blue', 'En revisión': 'cyan', Aprobada: 'green',
};
const money = (value: number, currency = 'COP') => {
  try {
    return new Intl.NumberFormat('es-CO', { style: 'currency', currency, maximumFractionDigits: currency === 'COP' ? 0 : 2 }).format(value);
  } catch {
    return `${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 }).format(value)} ${currency || 'COP'}`;
  }
};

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

function Sidebar({ page, setPage, open, close, reviewCount }: { page: Page; setPage: (p: Page) => void; open: boolean; close: () => void; reviewCount: number }) {
  return <>
    {open && <button className="scrim" onClick={close} aria-label="Cerrar menú" />}
    <aside className={open ? 'sidebar open' : 'sidebar'}>
      <div className="brand"><span className="brand-mark"><img src="/assets/brand/favicon.svg" alt="" /></span><strong><span>Trace</span><span>Bill</span></strong></div>
      <nav>
        {nav.map(([id, icon, label]) => <button key={id} className={page === id || (page === 'create' && id === 'invoices') || (page === 'workbook' && id === 'invoices') ? 'active' : ''} onClick={() => { setPage(id); close(); }}>
          <Icon name={icon}/><span>{label}</span>{id === 'alerts' && reviewCount > 0 && <b className="badge">{reviewCount}</b>}
        </button>)}
      </nav>
      <div className="sidebar-user"><span className="avatar">LG</span><div><strong>Laura Gómez</strong><small>Administradora</small></div><Icon name="dots"/></div>
    </aside>
  </>;
}

function Header({ title, subtitle, onMenu, onNotices, reviewCount }: { title: string; subtitle: string; onMenu: () => void; onNotices: () => void; reviewCount: number }) {
  return <header className="topbar">
    <button className="mobile-menu icon-btn" onClick={onMenu}><Icon name="menu"/></button>
    <div className="page-title"><h1>{title}</h1><p>{subtitle}</p></div>
    <div className="top-actions">
      <button className="notice-btn" onClick={onNotices} aria-label={`${reviewCount} comprobantes por revisar`}><Icon name="bell"/>{reviewCount > 0 && <i />}</button>
      <div className="user-label"><div><strong>Laura Gómez</strong><small>TraceBill</small></div><span className="avatar">LG</span></div>
    </div>
  </header>;
}

function Stats({ payments, onPick }: { payments: PaymentRecord[]; onPick?: (status: string) => void }) {
  const items: [string, string, number, string][] = [
    ['','Por revisar', payments.filter(payment => payment.status !== 'Aprobada').length, 'blue'],
    ['', 'Total pagado COP', payments.filter(payment => payment.currency === 'COP').reduce((sum, payment) => sum + payment.amount, 0), 'emerald'],
    ['', 'Proveedores', new Set(payments.map(payment => payment.supplierName)).size, 'cyan'],
    ['', 'Pagos registrados', payments.length, 'green'],
  ];
  return <div className="stats">{items.map(([key, label, count, tone]) => {
    return <button className="stat-card" key={label} onClick={() => key && onPick?.(key)}>
      <span className={`stat-icon ${tone}`}><Icon name={label.startsWith('Total pagado') ? 'check' : 'file'} size={17}/></span>
      <strong>{label === 'Total pagado COP' ? money(Number(count)) : count}</strong><span>{label}</span><small>{key ? 'Ver pagos' : 'En este libro'}</small>
    </button>;
  })}</div>;
}

function Dashboard({ payments, historicalInvoices, goInvoices, openPayment }: { payments: PaymentRecord[]; historicalInvoices: HistoricalInvoice[]; goInvoices: (status?: string) => void; openPayment: (i: PaymentRecord) => void }) {
  const chart = reviewStates.map((status, index) => [status, payments.filter(payment => payment.status === status).length, ['blue', 'cyan', 'green'][index]]);
  const peak = Math.max(1, ...chart.map(([, count]) => Number(count)));
  const latest = [...payments].sort((a, b) => b.paymentDate.localeCompare(a.paymentDate)).slice(0, 3);
  return <>
    <Stats payments={payments} onPick={goInvoices}/>
    <div className="dashboard-grid">
      <section className="card chart-card"><div className="section-head"><div><h2>Pagos por estado de revisión</h2><p>Comprobantes recibidos de proveedores</p></div></div>
        <div className="bars">{chart.map(([name, count, color]) => <div className="bar-item" key={String(name)}><b style={{height: `${Number(count) ? Math.max(8, Number(count) / peak * 100) : 3}%`}} className={String(color)} title={`${count} pagos`} /><span>{name} ({count})</span></div>)}</div>
      </section>
      <section className="card due-card"><div className="section-head"><div><h2>Últimos pagos</h2><p>Valores confirmados en comprobantes</p></div><button className="link" onClick={() => goInvoices()}>Ver todos</button></div>
        {latest.map((payment, idx) =>
          <button className="due-row" key={payment.id} onClick={() => openPayment(payment)}><span className={`date-box ${idx === 0 ? 'urgent' : ''}`}><b>{payment.paymentDate.slice(8,10)}</b><small>{payment.paymentDate.slice(5,7)}</small></span><span><strong>{payment.supplierName}</strong><small>{dateLabel(payment.paymentDate)}</small></span><span><b>{money(payment.amount, payment.currency)}</b><Status value={payment.status}/></span></button>
        )}
        {latest.length === 0 && <p className="empty-report">Todavía no hay pagos registrados.</p>}
      </section>
    </div>
    <section className="card recent"><div className="section-head"><div><h2>Pagos recientes</h2><p>Últimos comprobantes revisados</p></div><button className="link" onClick={() => goInvoices()}>Ver todos <Icon name="arrow" size={14}/></button></div>
      <PaymentTable payments={payments.slice(0,5)} openPayment={openPayment}/>
    </section>
    <HistoricalInvoices invoices={historicalInvoices}/>
  </>;
}

function PaymentTable({ payments, openPayment }: { payments: PaymentRecord[]; openPayment: (i: PaymentRecord) => void }) {
  return <div className="table-wrap"><table><thead><tr><th>Fecha de pago</th><th>Proveedor</th><th>Referencia</th><th>Valor pagado</th><th>Categoría</th><th>Responsable</th><th>Revisión</th><th /></tr></thead>
    <tbody>{payments.map(payment => <tr key={payment.id} onClick={() => openPayment(payment)}><td>{dateLabel(payment.paymentDate)}</td><td><strong>{payment.supplierName}</strong><small>{payment.supplierNit || 'Proveedor'}</small></td><td><button className="invoice-id">{payment.paymentReference || payment.id.slice(0, 8)}</button></td><td><strong>{money(payment.amount, payment.currency)}</strong></td><td>{payment.category}</td><td>{payment.owner}</td><td><Status value={payment.status}/></td><td><button className="row-arrow" aria-label="Ver detalle"><Icon name="arrow" size={16}/></button></td></tr>)}</tbody>
  </table>{payments.length === 0 && <div className="empty"><Icon name="search" size={28}/><strong>No hay pagos registrados</strong><span>Los comprobantes registrados aparecerán aquí.</span></div>}</div>;
}

function HistoricalInvoices({ invoices }: { invoices: HistoricalInvoice[] }) {
  if (!invoices.length) return null;
  return <section className="card recent"><div className="section-head"><div><h2>Histórico de facturas</h2><p>{invoices.length} documentos anteriores conservados fuera de los totales de pagos</p></div></div>
    <div className="table-wrap history-table"><table><thead><tr><th>N° documento</th><th>Proveedor</th><th>Emisión</th><th>Valor del documento</th><th>Categoría</th><th>Archivo</th></tr></thead>
      <tbody>{invoices.map(invoice => <tr key={invoice.id}><td><strong>{invoice.invoiceNumber}</strong></td><td>{invoice.supplierName}</td><td>{dateLabel(invoice.issueDate || '')}</td><td>{money(Number(invoice.total || 0), invoice.currency || 'COP')}</td><td>{invoice.category || '—'}</td><td>{invoice.storedFileName ? <a href={`/api/invoices/${encodeURIComponent(invoice.id)}/file`} target="_blank" rel="noreferrer">{invoice.originalFileName || 'Abrir archivo'}</a> : '—'}</td></tr>)}</tbody>
    </table></div>
  </section>;
}

function Payments({ payments, historicalInvoices, initialStatus, create, openPayment, openWorkbook }: { payments: PaymentRecord[]; historicalInvoices: HistoricalInvoice[]; initialStatus: string; create: () => void; openPayment: (i: PaymentRecord) => void; openWorkbook: () => void }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState(initialStatus);
  const [provider, setProvider] = useState('');
  const shown = useMemo(() => payments.filter(payment =>
    (!search || `${payment.paymentReference || payment.id} ${payment.supplierName}`.toLowerCase().includes(search.toLowerCase())) &&
    (!status || payment.status === status) && (!provider || payment.supplierName === provider)
  ), [payments, search, status, provider]);
  return <>
    <div className="toolbar">
      <label className="search"><Icon name="search"/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar pago o proveedor..." /></label>
      <select value={status} onChange={e => setStatus(e.target.value)}><option value="">Todos los estados de revisión</option>{reviewStates.map(s => <option key={s}>{s}</option>)}</select>
      <select value={provider} onChange={e => setProvider(e.target.value)}><option value="">Todos los proveedores</option>{[...new Set(payments.map(i => i.supplierName))].map(p => <option key={p}>{p}</option>)}</select>
      <button className="secondary workbook-open-button" onClick={openWorkbook}><img className="workbook-button-icon" src="/assets/workbooks/excel-workbook.png" alt="" /> Libro S1 de pagos</button>
      <button className="primary" onClick={create}><Icon name="plus"/> Cargar comprobante</button>
    </div>
    <div className="filter-chips">{reviewStates.map(s => <button className={status === s ? 'selected' : ''} onClick={() => setStatus(status === s ? '' : s)} key={s}><i className={statusClass[s]}/>{s} <b>{payments.filter(i => i.status === s).length}</b></button>)}</div>
    <section className="card invoice-list"><div className="list-title"><div><h2>Pagos comprobados</h2><p>{shown.length} resultados</p></div><button className="secondary" onClick={() => { setSearch(''); setStatus(''); setProvider(''); }}>Limpiar filtros</button></div><PaymentTable payments={shown} openPayment={openPayment}/></section>
    <HistoricalInvoices invoices={historicalInvoices}/>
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

function paymentFromApi(payment: any): PaymentRecord {
  return {
    id: payment.id,
    databaseId: payment.id,
    paymentDate: payment.paymentDate,
    paymentReference: payment.paymentReference || null,
    supplierName: payment.supplierName,
    supplierNit: payment.supplierNit || null,
    currency: payment.currency || 'COP',
    amount: Number(payment.amount || 0),
    description: payment.description || null,
    owner: payment.owner || 'Laura Gómez',
    category: payment.category || 'Servicios',
    status: payment.status || 'Recibida',
    paymentMethod: payment.paymentMethod || null,
    sourceType: payment.sourceType || null,
    sourceEmail: payment.sourceEmail || null,
    sourceSubject: payment.sourceSubject || null,
    sourceMessageId: payment.sourceMessageId || null,
    sourceAttachmentId: payment.sourceAttachmentId || null,
    originalFileName: payment.originalFileName || null,
    storedFileName: payment.storedFileName || null,
    createdAt: payment.createdAt || null,
    fieldStates: payment.fieldStates || {},
  };
}

const emptyDraft = (): Draft => ({
  paymentDate: '', paymentReference: '', paymentAmount: '', supplierName: '', supplierNit: '',
  currency: 'COP', paymentMethod: '', description: '', owner: 'Laura Gómez', category: 'Servicios',
  fieldStates: {}, sourceType: '', sourceRef: '',
  originalFileName: '', extractionNotes: [], sourceEmail: '', sourceSubject: '', sourceMessageId: '', sourceAttachmentId: '',
});

function draftFromExtraction(result: any, fallbackName = ''): Draft {
  return {
    ...emptyDraft(), paymentDate: result.paymentDate || '', paymentReference: result.paymentReference || '',
    paymentAmount: result.paymentAmount == null ? '' : String(result.paymentAmount),
    supplierName: result.supplierName || '', supplierNit: result.supplierNit || '',
    currency: String(result.currency || 'COP').toUpperCase(), paymentMethod: result.paymentMethod || '', description: result.description || '',
    fieldStates: result.fieldStates || {},
    sourceType: result.sourceType || 'xml', sourceRef: result.sourceRef || '',
    originalFileName: result.originalFileName || fallbackName, extractionNotes: result.extractionNotes || [],
    sourceEmail: result.sourceEmail || '', sourceSubject: result.sourceSubject || '',
    sourceMessageId: result.sourceMessageId || '', sourceAttachmentId: result.sourceAttachmentId || '',
  };
}

function CreatePayment({ save, cancel, initialDraft }: { save: (payment: PaymentRecord) => void; cancel: () => void; initialDraft?: Draft | null }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<Draft>(() => initialDraft || emptyDraft());
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const update = (key: keyof Draft, value: string) => setForm(current => ({ ...current, [key]: value }));
  const updateValue = (key: keyof Draft, value: any, fieldName?: string) => setForm(current => ({
    ...current, [key]: value,
    ...(fieldName && current.fieldStates[fieldName] ? { fieldStates: { ...current.fieldStates, [fieldName]: { ...current.fieldStates[fieldName], status: 'review' } } } : {}),
  }));
  const upload = async (file?: File) => {
    if (!file) return;
    setError(''); setProcessing(true);
    try {
      const body = new FormData(); body.append('file', file);
      const response = await fetch('/api/payments/extract', { method: 'POST', body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo leer el comprobante.');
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
      const response = await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        ...form, amount: Number(form.paymentAmount), status: 'Recibida',
      }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo guardar el pago.');
      save(paymentFromApi(result));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar el pago.');
    } finally { setSaving(false); }
  };
  const fieldStatus = (key: string) => statusLabel(form.fieldStates[key]?.status);
  return <>
    <div className="ai-banner"><span><Icon name={form.sourceType ? 'check' : 'upload'}/><span><strong>{form.sourceType ? 'Comprobante listo para revisar' : 'Carga y extracción de comprobante'}</strong><small>{form.sourceType ? 'Confirma proveedor, fecha y valor pagado antes de registrar.' : 'Sube un XML o PDF. Los PDF se leen con texto local u OCR en español.'}</small></span></span><b>{form.sourceType === 'xml' ? 'XML' : form.sourceType === 'pdf_ocr' ? 'PDF · OCR' : form.sourceType === 'pdf_text' ? 'PDF · texto' : 'Local'}</b></div>
    <div className="create-grid">
      <div>
        <section className="card upload-card"><div className="section-head"><div><h2>Comprobante de pago</h2><p>{form.originalFileName || 'XML o PDF · Máximo 10 MB'}</p></div>{form.sourceType && <span className="processed"><Icon name="check" size={14}/> Procesado</span>}</div>
          <input ref={inputRef} type="file" accept=".xml,.pdf,application/xml,text/xml,application/pdf" hidden onChange={e => upload(e.target.files?.[0])}/>
          <button className="document-preview" onClick={() => inputRef.current?.click()} disabled={processing}>
            <span className="pdf">{form.originalFileName.toLowerCase().endsWith('.xml') ? 'XML' : 'PDF'}</span><span><strong>{processing ? 'Extrayendo datos…' : form.originalFileName || 'Selecciona un documento'}</strong><small>{processing ? 'El procesamiento se realiza en este equipo' : form.sourceType ? 'Archivo procesado y listo para revisar' : 'XML o PDF · Extracción local · Máx. 10 MB'}</small></span><span className="secondary"><Icon name="upload" size={15}/>{form.originalFileName ? 'Cambiar archivo' : 'Subir archivo'}</span>
          </button>
          {form.sourceEmail && <p className="email-origin-note"><Icon name="mail" size={14}/><span>Comprobante recibido desde <strong>{form.sourceEmail}</strong><small>{form.sourceSubject}</small></span></p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {form.extractionNotes.map(note => <p className="review-note" key={note}>{note}</p>)}
        </section>
        <section className="card form-card"><div className="section-head"><div><h2>Datos del pago {form.sourceType && <span className="ai-tag">{form.sourceType === 'xml' ? 'XML' : 'Extraído'}</span>}</h2><p>Los campos se pueden corregir antes de guardar</p></div></div>
          <div className="form-grid">
            <Field label="Referencia del comprobante" status={fieldStatus('paymentReference')}><input value={form.paymentReference} onChange={e => updateValue('paymentReference', e.target.value, 'paymentReference')} placeholder="Opcional"/></Field>
            <Field label="Proveedor" status={fieldStatus('supplierName')}><input value={form.supplierName} onChange={e => updateValue('supplierName', e.target.value, 'supplierName')}/></Field>
            <Field label="NIT / RUT del proveedor" status={fieldStatus('supplierNit')}><input value={form.supplierNit} onChange={e => updateValue('supplierNit', e.target.value, 'supplierNit')}/></Field>
            <Field label="Fecha del comprobante" status={fieldStatus('paymentDate')}><input type="date" value={form.paymentDate} onChange={e => updateValue('paymentDate', e.target.value, 'paymentDate')}/></Field>
            {form.fieldStates.paymentDate?.source === 'gmail_received_at' && <p className="review-note wide">El comprobante no incluye fecha; se propone la fecha de recepción del correo. Confirma o corrige el dato.</p>}
            <Field label="Valor pagado" status={fieldStatus('paymentAmount')}><input type="number" min="0" step="0.01" value={form.paymentAmount} onChange={e => updateValue('paymentAmount', e.target.value, 'paymentAmount')}/></Field>
            {form.fieldStates.paymentAmount?.source === 'document_total' && <p className="review-note wide">El valor se propuso desde el total del documento. Confirma que corresponde al valor efectivamente pagado.</p>}
            <Field label="Moneda" status={fieldStatus('currency')}><select value={form.currency} onChange={e => updateValue('currency', e.target.value, 'currency')}>{!['COP', 'USD', 'EUR'].includes(form.currency) && <option value={form.currency}>{form.currency}</option>}<option>COP</option><option>USD</option><option>EUR</option></select></Field>
            <Field label="Medio de pago"><input value={form.paymentMethod} onChange={e => update('paymentMethod', e.target.value)} placeholder="Transferencia, tarjeta, efectivo…"/></Field>
            <Field label="Categoría"><select value={form.category} onChange={e => update('category', e.target.value)}><option>Tecnología</option><option>Servicios</option><option>Suministros</option><option>Logística</option><option>Administración</option></select></Field>
            <Field label="Concepto / Descripción" wide><textarea value={form.description} onChange={e => update('description', e.target.value)}/></Field>
          </div>
        </section>
      </div>
      <aside className="create-aside">
        <section className="card summary"><div className="section-head"><h2>Resumen de revisión</h2><b>{form.sourceType ? `${Object.values(form.fieldStates).filter(x => x.status !== 'missing').length} campos leídos` : 'Sin procesar'}</b></div><dl><dt>Proveedor</dt><dd>{form.supplierName || '—'}</dd><dt>Fecha de pago</dt><dd>{dateLabel(form.paymentDate)}</dd><dt>Valor pagado</dt><dd className="accent">{form.paymentAmount ? money(Number(form.paymentAmount), form.currency) : '—'}</dd><dt>Estado de revisión</dt><dd><Status value="Recibida"/></dd><dt>Referencia</dt><dd>{form.paymentReference || 'No indicada'}</dd></dl></section>
        <section className="card assignment"><h2>Asignación y seguimiento</h2><Field label="Responsable"><select value={form.owner} onChange={e => update('owner', e.target.value)}><option>Laura Gómez</option><option>Carlos Ruiz</option><option>María López</option></select></Field><Field label="Centro de costo"><select><option>Tecnología</option><option>Administración</option></select></Field>
          <h3>Requisitos de registro</h3>{[[!!form.sourceRef, 'Comprobante adjunto'],[!!form.supplierName, 'Proveedor identificado'],[!!form.paymentDate, 'Fecha de pago confirmada'],[Number(form.paymentAmount) > 0, 'Valor pagado confirmado']].map(([ok, label]) => <p className={ok ? 'check-line' : 'check-line incomplete'} key={String(label)}><Icon name={ok ? 'check' : 'close'} size={13}/>{label}</p>)}
        </section>
      </aside>
    </div>
    <div className="action-bar"><div><button className="ghost" onClick={cancel}>Cancelar</button></div><button className="primary" onClick={submit} disabled={saving || processing || !form.sourceRef || !form.supplierName.trim() || !form.paymentDate || !(Number(form.paymentAmount) > 0)}><Icon name="plus"/>{saving ? 'Guardando…' : 'Registrar pago comprobado'}</button></div>
  </>;
}

function Field({ label, wide, status, children }: { label: string; wide?: boolean; status?: string; children: React.ReactNode }) {
  const tone = status === 'Extraído' ? 'extracted' : status === 'Falta' ? 'missing' : 'review';
  return <label className={wide ? 'field wide' : 'field'}><span className="field-label">{label}{status && <small className={`field-status ${tone}`}>{status}</small>}</span>{children}</label>;
}

function Alerts({ payments, openPayment }: { payments: PaymentRecord[]; openPayment: (i: PaymentRecord) => void }) {
  const items = payments.filter(payment => payment.status !== 'Aprobada');
  const [read, setRead] = useState<string[]>([]);
  return <div className="two-col"><section className="card alert-list"><div className="section-head"><div><h2>Comprobantes por revisar</h2><p>Documentos recibidos que necesitan confirmación</p></div><button className="secondary" onClick={() => setRead(items.map(payment => payment.id))}>Marcar todos como leídos</button></div>
    {items.length ? items.map(payment => <button className={`alert-item ${read.includes(payment.id) ? 'is-read' : ''}`} key={payment.id} onClick={() => { setRead([...read, payment.id]); openPayment(payment); }}><span className="alert-icon amber"><Icon name="bell"/></span><span><strong>{payment.status === 'Recibida' ? 'Nuevo comprobante' : 'Revisión en curso'}</strong><p>{payment.supplierName} · {money(payment.amount, payment.currency)}</p><small>{payment.paymentReference || payment.originalFileName || 'Sin referencia'} · {dateLabel(payment.paymentDate)}</small></span><Icon name="arrow"/></button>) : <p className="empty-report">No hay comprobantes pendientes de revisión.</p>}
  </section><section className="card preferences"><h2>Preferencias rápidas</h2><p>Elige qué notificaciones quieres recibir.</p>{['Comprobantes por revisar', 'Errores de extracción', 'Cambios de estado', 'Resumen semanal'].map((x, i) => <label className="toggle-row" key={x}><span>{x}<small>{i < 2 ? 'Aviso inmediato' : 'Notificación en la plataforma'}</small></span><input type="checkbox" defaultChecked={i !== 3}/><i /></label>)}</section></div>;
}

function Reports({ payments }: { payments: PaymentRecord[] }) {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const years = [...new Set(payments.map(payment => payment.paymentDate.slice(0, 4)).filter(value => /^\d{4}$/.test(value)))].sort().reverse();
  const yearOptions = years.includes(year) ? years : [year, ...years];
  const yearPayments = payments.filter(payment => payment.paymentDate.startsWith(year));
  const copPayments = yearPayments.filter(payment => payment.currency === 'COP');
  const total = copPayments.reduce((sum, payment) => sum + payment.amount, 0);
  const monthly = Array.from({ length: 12 }, (_, month) => copPayments.filter(payment => Number(payment.paymentDate.slice(5, 7)) === month + 1).reduce((sum, payment) => sum + payment.amount, 0));
  const maxMonthly = Math.max(1, ...monthly);
  const byCategory = [...new Set(copPayments.map(payment => payment.category || 'Sin categoría'))].map(category => ({ category, amount: copPayments.filter(payment => (payment.category || 'Sin categoría') === category).reduce((sum, payment) => sum + payment.amount, 0) })).sort((a, b) => b.amount - a.amount);
  const byProvider = [...new Set(copPayments.map(payment => payment.supplierName))].map(provider => ({ provider, amount: copPayments.filter(payment => payment.supplierName === provider).reduce((sum, payment) => sum + payment.amount, 0) })).sort((a, b) => b.amount - a.amount).slice(0, 8);
  return <><div className="report-hero"><div><span className="eyebrow">PAGOS COMPROBADOS · {year}</span><h2>{money(total)}</h2><p>{yearPayments.length} pagos registrados · {new Set(yearPayments.map(payment => payment.supplierName)).size} proveedores · resumen de valores en COP</p></div><select aria-label="Año del reporte" value={year} onChange={event => setYear(event.target.value)}>{yearOptions.map(value => <option key={value}>{value}</option>)}</select></div>
    <div className="report-grid"><section className="card trend"><div className="section-head"><div><h2>Pagos por mes</h2><p>Según la fecha del comprobante</p></div></div><div className="bars report-bars">{monthly.map((amount, index) => <div className="bar-item" key={index}><b style={{height: `${Math.max(3, amount / maxMonthly * 100)}%`}} className="green" title={money(amount)} /><span>{['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'][index]}</span></div>)}</div>{yearPayments.length === 0 && <p className="empty-report">Aún no hay pagos registrados para {year}.</p>}</section>
    <section className="card categories"><h2>Pago por categoría</h2><p>Distribución del valor pagado · {year}</p>{byCategory.length ? byCategory.map(({ category, amount }) => <div className="progress" key={category}><span><b>{category}</b><strong>{total ? Math.round(amount / total * 100) : 0}%</strong></span><i><b style={{width:`${total ? amount / total * 100 : 0}%`}}/></i></div>) : <p className="empty-report">Sin categorías para mostrar.</p>}</section>
    <section className="card categories"><h2>Pago por proveedor</h2><p>Mayores valores pagados · {year}</p>{byProvider.length ? byProvider.map(({ provider, amount }) => <div className="progress" key={provider}><span><b>{provider}</b><strong>{money(amount)}</strong></span><i><b style={{width:`${total ? amount / total * 100 : 0}%`}}/></i></div>) : <p className="empty-report">Sin proveedores para mostrar.</p>}</section></div>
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
        account_mismatch: 'Para registrar pagos en este libro, conecta Google Sheets con la misma cuenta que usas para Gmail.',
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
      setNotice(`Sincronización lista: se revisaron ${result.checked} correos y se detectaron ${result.found} con comprobantes adjuntos.`);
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
    <div className="settings-heading"><span className="large-avatar google-avatar"><img className="gmail-logo" src="/assets/integrations/gmail-logo.png" alt="Gmail" /></span><div><h2>Gmail</h2><p>Conecta el correo donde recibes los comprobantes de pago para revisarlos antes de registrarlos.</p></div></div>
    {error && <p className="form-error" role="alert">{error}</p>}{notice && <p className="google-notice" role="status"><Icon name="check" size={15}/>{notice}</p>}
    {loading ? <div className="google-loading">Consultando la conexión de Google…</div> : !status ? <section className="google-connect-card"><div className="google-card-heading"><img className="gmail-logo" src="/assets/integrations/gmail-logo.png" alt="Gmail" /><div><strong>Servidor de TraceBill no disponible</strong><small>No se pudo consultar el estado de la conexión.</small></div><span className="integration-disconnected">Sin respuesta</span></div><div className="google-setup-instructions"><p>Comprueba que la API local esté iniciada y vuelve a cargar esta sección. TraceBill no ha intentado conectar ninguna cuenta.</p></div></section> : !status.configured ? <section className="google-connect-card"><div className="google-card-heading"><img className="gmail-logo" src="/assets/integrations/gmail-logo.png" alt="Gmail" /><div><strong>Gmail</strong><small>El servidor aún no tiene credenciales OAuth de Google configuradas.</small></div><span className="integration-disconnected">No configurado</span></div><div className="google-setup-instructions"><strong>Para activar la conexión real:</strong><ol><li>Crea un cliente OAuth de tipo aplicación web en Google Cloud.</li><li>Registra la URL de retorno que usará TraceBill.</li><li>Agrega las credenciales y la clave de cifrado al archivo local <code>.env</code>.</li></ol><p>Variables pendientes: {status.missing.join(', ') || 'ninguna'}</p></div></section> : !status.connected ? <section className="google-connect-card"><div className="google-card-heading"><img className="gmail-logo" src="/assets/integrations/gmail-logo.png" alt="Gmail" /><div><strong>Gmail</strong><small>La autorización abrirá Google y solicitará permiso de solo lectura para Gmail.</small></div><span className="integration-disconnected">Desconectado</span></div><div className="google-connect-details"><div><Icon name="check" size={15}/><span>Se conectará la cuenta que elijas en Google</span></div><div><Icon name="check" size={15}/><span>TraceBill buscará comprobantes PDF, XML y ZIP recientes en Recibidos</span></div><div><Icon name="check" size={15}/><span>Tú verificas los datos antes de registrar cada pago</span></div></div><a className="primary google-connect-button" href="/api/integrations/google/start"><img className="gmail-logo" src="/assets/integrations/gmail-logo.png" alt="Gmail" />Conectar Gmail</a></section> : <>
      <section className="google-connected-card"><div className="google-card-heading"><img className="gmail-logo" src="/assets/integrations/gmail-logo.png" alt="Gmail" /><div><strong>{status.email}</strong><small>Cuenta de Gmail conectada a TraceBill</small></div><span className="integration-connected"><i/>Conectado</span></div><div className="google-connection-meta"><span><small>Proveedor</small><strong>Gmail</strong></span><span><small>Correos detectados</small><strong>{status.messages.length}</strong></span><span><small>Sincronización</small><strong>Automática cada 5 min</strong></span></div><div className="google-connected-actions"><button className="primary" onClick={sync} disabled={syncing}><Icon name="refresh"/>{syncing ? 'Sincronizando…' : 'Sincronizar ahora'}</button><button className="ghost" onClick={disconnect}>Desconectar</button><span>Solo lectura · No se envían ni modifican correos</span></div></section>
      <section className="google-activity"><div className="section-head"><div><h2>Correos detectados</h2><p>Mensajes reales con adjuntos PDF, XML o ZIP encontrados en Recibidos</p></div></div>
        {status.messages.length === 0 ? <p className="google-empty">Todavía no hay correos sincronizados. Pulsa “Sincronizar ahora” para revisar el buzón.</p> : <div className="google-activity-list">{status.messages.map(message => <article className="gmail-message" key={message.id}><div className="gmail-message-heading"><span className="gmail-sender-avatar">{(message.sender.match(/^[^<]*/)?.[0] || 'C').trim().slice(0, 2).toUpperCase()}</span><span><strong>{message.sender}</strong><small>{message.subject} · {message.receivedAt ? new Date(message.receivedAt).toLocaleString('es-CO') : ''}</small></span></div>{message.attachments.map(attachment => { const key = `${message.id}:${attachment.id}`; const extension = attachment.name.toLowerCase().split('.').pop(); const kind = extension === 'xml' ? 'xml' : extension === 'zip' ? 'zip' : 'pdf'; return <div className="gmail-attachment-row" key={key}><span className={`attachment-badge ${kind}`}>{kind.toUpperCase()}</span><span className="gmail-attachment-name">{attachment.name}<small>{Math.max(1, Math.round(attachment.size / 1024))} KB</small></span><button className="ghost" disabled={importing === key} onClick={() => importAttachment(message, attachment)}>{importing === key ? 'Leyendo…' : kind === 'zip' ? 'Abrir ZIP' : 'Preparar comprobante'}</button></div>; })}</article>)}</div>}
      </section>
    </>}
    <div className="google-setup-note"><Icon name="shield" size={15}/><span>TraceBill solicita únicamente permiso de lectura de Gmail. Google puede exigir verificación del permiso antes de habilitar cuentas externas en producción.</span></div>
    {attachmentDialog && <div className="oauth-overlay" role="presentation"><section className="oauth-dialog gmail-import-dialog" role="dialog" aria-modal="true" aria-labelledby="gmail-import-title"><div className="oauth-dialog-brand"><img className="gmail-logo" src="/assets/integrations/gmail-logo.png" alt=""/><strong>Preparar comprobante desde Gmail</strong><button className="icon-btn" onClick={() => {setAttachmentDialog(null);setAttachmentPassword('')}} aria-label="Cerrar">×</button></div><h2 id="gmail-import-title">{attachmentDialog.needsPassword ? 'Ingresa la contraseña del PDF' : 'Elige el comprobante'}</h2><p className="oauth-copy">{attachmentDialog.needsPassword ? `El archivo ${attachmentDialog.entries.find(entry => entry.index === attachmentDialog.entryIndex)?.name || attachmentDialog.attachment.name} está protegido. TraceBill usará esta contraseña solo para abrir el PDF en este equipo.` : `TraceBill encontró ${attachmentDialog.entries.length} archivos PDF/XML dentro de ${attachmentDialog.attachment.name}.`}</p>{attachmentDialog.needsPassword ? <label className="gmail-password-field">Contraseña del PDF<input autoFocus type="password" autoComplete="off" value={attachmentPassword} onChange={event => setAttachmentPassword(event.target.value)} onKeyDown={event => {if (event.key === 'Enter' && attachmentPassword) importAttachment(attachmentDialog.message, attachmentDialog.attachment, attachmentDialog.entryIndex, attachmentPassword)}} placeholder="Escribe la contraseña"/></label> : <label className="gmail-password-field">Comprobante<select value={attachmentDialog.entryIndex ?? ''} onChange={event => setAttachmentDialog(current => current ? {...current, entryIndex: Number(event.target.value)} : current)}><option value="" disabled>Selecciona un PDF o XML</option>{attachmentDialog.entries.map(entry => <option value={entry.index} key={entry.index}>{entry.name} · {Math.max(1, Math.round(entry.size / 1024))} KB</option>)}</select></label>}{attachmentDialog.incorrectPassword && <p className="form-error" role="alert">La contraseña no coincide. Revisa el dato e inténtalo de nuevo.</p>}<div className="oauth-actions"><button className="ghost" onClick={() => {setAttachmentDialog(null);setAttachmentPassword('')}}>Cancelar</button><button className="primary" disabled={importing !== '' || (attachmentDialog.needsPassword ? !attachmentPassword : attachmentDialog.entryIndex == null)} onClick={() => importAttachment(attachmentDialog.message, attachmentDialog.attachment, attachmentDialog.entryIndex, attachmentPassword)}>{importing ? 'Procesando…' : 'Continuar'}</button></div></section></div>}
  </div>;
}

function Settings({ onImportAttachment }: { onImportAttachment: (draft: Draft) => void }) {
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab') === 'Integraciones' ? 'Integraciones' : 'Perfil');
  const [saved, setSaved] = useState(false);
  return <section className="card settings-card"><div className="settings-tabs">{['Perfil','Empresa','Notificaciones','Integraciones'].map(x => <button className={tab === x ? 'active' : ''} onClick={() => {setTab(x);setSaved(false)}} key={x}>{x}</button>)}</div>
    {tab === 'Integraciones' ? <GoogleIntegration onImportAttachment={onImportAttachment}/> : <div className="settings-content"><div className="settings-heading"><span className="large-avatar">{tab.slice(0,2).toUpperCase()}</span><div><h2>{tab}</h2><p>Administra la información y preferencias de {tab.toLowerCase()}.</p></div></div>
      <div className="form-grid">{tab === 'Perfil' ? <><Field label="Nombre completo"><input defaultValue="Laura Gómez"/></Field><Field label="Correo electrónico"><input defaultValue="laura.gomez@tecno.com"/></Field><Field label="Cargo"><input defaultValue="Administradora financiera"/></Field><Field label="Teléfono"><input defaultValue="+57 300 555 0182"/></Field></> : tab === 'Empresa' ? <><Field label="Razón social"><input defaultValue="TraceBill"/></Field><Field label="NIT"><input defaultValue="901.456.789-2"/></Field><Field label="Ciudad"><input defaultValue="Bogotá, Colombia"/></Field><Field label="Moneda principal"><select><option>COP — Peso colombiano</option></select></Field></> : <><Field label="Canal principal"><select><option>Correo y plataforma</option><option>Solo plataforma</option></select></Field><Field label="Frecuencia"><select><option>Inmediata</option><option>Resumen diario</option></select></Field></>}</div>
      <button className="primary settings-save" onClick={() => setSaved(true)}><Icon name="check"/>{saved ? 'Cambios guardados' : 'Guardar cambios'}</button>
    </div>}
  </section>;
}

function Drawer({ payment, close, update }: { payment: PaymentRecord | null; close: () => void; update: (changes: Partial<PaymentRecord>) => void }) {
  if (!payment) return null;
  return <><button className="drawer-scrim" onClick={close}/><aside className="drawer"><div className="drawer-head"><div><span className="eyebrow">DETALLE DEL PAGO</span><h2>{payment.paymentReference || payment.id.slice(0, 8)}</h2></div><button className="icon-btn" onClick={close}><Icon name="close"/></button></div>
    <div className="provider-block"><span className="company-mark">{payment.supplierName.slice(0,2).toUpperCase()}</span><div><strong>{payment.supplierName}</strong><span>{payment.category}</span></div><Status value={payment.status}/></div>
    <dl className="detail-list"><dt>Valor pagado</dt><dd className="big">{money(payment.amount, payment.currency)}</dd><dt>Fecha del comprobante</dt><dd>{dateLabel(payment.paymentDate)}</dd><dt>Referencia</dt><dd>{payment.paymentReference || 'No indicada'}</dd><dt>Medio de pago</dt><dd>{payment.paymentMethod || 'No indicado'}</dd><dt>Revisión</dt><dd>{payment.status}</dd><dt>Responsable</dt><dd>{payment.owner}</dd>{payment.supplierNit && <><dt>NIT proveedor</dt><dd>{payment.supplierNit}</dd></>}{payment.sourceEmail && <><dt>Correo de origen</dt><dd>{payment.sourceEmail}</dd></>}</dl>
    {payment.description && <section className="drawer-section"><h3>Concepto</h3><p>{payment.description}</p></section>}
    {payment.originalFileName && <section className="drawer-section"><h3>Comprobante</h3><a className="link" href={`/api/payments/${encodeURIComponent(payment.databaseId || payment.id)}/file`} target="_blank" rel="noreferrer">Abrir {payment.originalFileName}</a></section>}
    <div className="timeline"><h3>Revisión del comprobante</h3>{reviewStates.map((state, index) => <div className="timeline-row" key={state}><i className={reviewStates.indexOf(payment.status) >= index ? 'done' : ''}><Icon name="check" size={12}/></i><span><strong>{state}</strong><small>{index === 0 ? dateLabel(payment.createdAt || payment.paymentDate) : index === 1 ? 'Verifica proveedor, fecha y valor' : 'Confirmación del comprobante'}</small></span></div>)}</div>
    <section className="drawer-actions"><div className="drawer-actions-heading"><h3>Revisión</h3><small>Actualiza el estado tras verificar el comprobante.</small></div><div className="drawer-action-fields"><label>Estado<select value={payment.status} onChange={e => update({ status: e.target.value })}>{reviewStates.map(s => <option key={s}>{s}</option>)}</select></label></div></section>
  </aside></>;
}

export default function App() {
  const [page, setPage] = useState<Page>(() => {
    const requested = new URLSearchParams(window.location.search).get('page');
    return requested === 'settings' || requested === 'workbook' ? requested : 'dashboard';
  });
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [historicalInvoices, setHistoricalInvoices] = useState<HistoricalInvoice[]>([]);
  const [menu, setMenu] = useState(false);
  const [notices, setNotices] = useState(false);
  const [selected, setSelected] = useState<PaymentRecord | null>(null);
  const [initialStatus, setInitialStatus] = useState('');
  const [emailDraft, setEmailDraft] = useState<Draft | null>(null);
  const [highlightedPaymentId, setHighlightedPaymentId] = useState('');
  useEffect(() => {
    fetch('/api/payments').then(response => response.ok ? response.json() : []).then((records: any[]) => {
      setPayments(records.map(paymentFromApi));
    }).catch(() => { /* La pantalla puede abrirse aun si el backend local no está activo. */ });
    fetch('/api/invoices').then(response => response.ok ? response.json() : []).then((records: HistoricalInvoice[]) => {
      setHistoricalInvoices(records);
    }).catch(() => { /* El histórico puede cargarse cuando la API vuelva a estar disponible. */ });
  }, []);
  const reviewCount = payments.filter(payment => payment.status !== 'Aprobada').length;
  const meta: Record<Page, [string,string]> = {
    dashboard: ['Dashboard','Panorama general de los pagos comprobados'],
    invoices: ['Pagos','Consulta los comprobantes recibidos de tus proveedores'],
    create: ['Registrar pago','Carga y verifica el comprobante de pago'],
    alerts: ['Revisión','Revisa comprobantes recibidos por correo'],
    reports: ['Reportes','Analiza pagos por fecha, categoría y proveedor'],
    settings: ['Configuración','Personaliza tu cuenta y las preferencias de TraceBill'],
    workbook: ['Libro S1 de pagos','Consulta pagos comprobados y su resumen anual'],
  };
  const goInvoices = (status = '') => { setInitialStatus(status); setPage('invoices'); };
  const save = (payment: PaymentRecord) => { setPayments(current => [payment, ...current.filter(item => item.id !== payment.id)]); setPage('workbook'); setInitialStatus(''); setSelected(null); setHighlightedPaymentId(payment.id); setEmailDraft(null); };
  const prepareEmailPayment = (draft: Draft) => { setEmailDraft(draft); setPage('create'); };
  const updateStatus = async (changes: Partial<PaymentRecord>) => {
    if (!selected) return;
    const response = await fetch(`/api/payments/${encodeURIComponent(selected.databaseId || selected.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) });
    const result = await response.json();
    if (!response.ok) { window.alert(result.error || 'No se pudo actualizar el pago.'); return; }
    const next = paymentFromApi(result);
    setPayments(current => current.map(i => i.id === selected.id ? next : i)); setSelected(next);
    void fetch('/api/integrations/spreadsheets/status').then(response => response.json()).then(status => {
      if (!status.providers?.google?.connected) return;
      return fetch('/api/integrations/spreadsheets/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paymentIds: [next.id] }) });
    }).catch(() => {});
  };
  return <div className="app-shell">
    <Sidebar page={page} setPage={setPage} open={menu} close={() => setMenu(false)} reviewCount={reviewCount}/>
    <main><Header title={meta[page][0]} subtitle={meta[page][1]} onMenu={() => setMenu(true)} onNotices={() => setNotices(!notices)} reviewCount={reviewCount}/>
      {notices && <div className="notices-pop"><div className="section-head"><h2>Notificaciones</h2><button onClick={() => setNotices(false)}><Icon name="close"/></button></div><button onClick={() => {setNotices(false);setPage('alerts')}}><span className="alert-icon amber"><Icon name="bell"/></span><span><strong>{reviewCount} comprobantes por revisar</strong><small>Confirma proveedor, fecha y valor</small></span></button><button onClick={() => {setNotices(false);setPage('reports')}}><span className="alert-icon green"><Icon name="check"/></span><span><strong>Reporte anual de pagos</strong><small>Consulta los pagos comprobados</small></span></button></div>}
      <div className="content">
        {page === 'dashboard' && <Dashboard payments={payments} historicalInvoices={historicalInvoices} goInvoices={goInvoices} openPayment={setSelected}/>}
        {page === 'invoices' && <Payments key={initialStatus} payments={payments} historicalInvoices={historicalInvoices} initialStatus={initialStatus} create={() => setPage('create')} openPayment={setSelected} openWorkbook={() => setPage('workbook')}/>}
        {page === 'create' && <CreatePayment key={emailDraft?.sourceRef || 'upload'} initialDraft={emailDraft} save={save} cancel={() => {setPage('invoices');setEmailDraft(null)}}/>}
        {page === 'alerts' && <Alerts payments={payments} openPayment={setSelected}/>}
        {page === 'reports' && <Reports payments={payments}/>}
        {page === 'settings' && <Settings onImportAttachment={prepareEmailPayment}/>}
        {page === 'workbook' && <InvoiceWorkbook payments={payments} initialPaymentId={highlightedPaymentId} onBack={() => setPage('invoices')}/>}
      </div>
    </main>
    <Drawer payment={selected} close={() => setSelected(null)} update={updateStatus}/>
  </div>;
}
