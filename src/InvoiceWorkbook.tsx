import { useEffect, useState } from 'react';
import './InvoiceWorkbook.css';

export type WorkbookInvoice = {
  id: string;
  databaseId?: string;
  provider: string;
  received: string;
  due: string;
  amount: number;
  owner: string;
  status: string;
  documentType?: string;
  paymentStatus?: string;
  amountPaid?: number;
  paymentMethod?: string | null;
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
  sourceSubject?: string | null;
  storedFileName?: string | null;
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

type GoogleSheetStatus = {
  id: 'google';
  name: string;
  configured: boolean;
  missing: string[];
  connected: boolean;
  email: string | null;
  connectedAt: string | null;
  workbookId: string | null;
  workbookUrl: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
};

type IntegrationStatus = { available: boolean; providers: { google: GoogleSheetStatus } };

function resultMessage(result: string | null) {
  if (result === 'connected') return 'Tu libro de Google Sheets quedó conectado.';
  if (result === 'denied') return 'Se canceló la autorización de Google.';
  if (result === 'invalid_state') return 'La autorización venció o no se pudo validar. Intenta conectar de nuevo.';
  if (result === 'oauth_failed') return 'Google no pudo completar la autorización.';
  if (result === 'google_failed') return 'Google no pudo crear el libro. Revisa las API y los permisos de Google Drive/Sheets.';
  if (result === 'account_mismatch') return 'Autoriza Google Sheets con el mismo correo que conectaste en Gmail.';
  return '';
}

function formatTimestamp(value: string | null) {
  if (!value) return 'Sin sincronizaciones todavía';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-CO');
}

export function InvoiceWorkbook({
  initialInvoiceId,
  onBack,
}: {
  invoices: WorkbookInvoice[];
  initialInvoiceId?: string;
  onBack: () => void;
}) {
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refreshStatus = async () => {
    const response = await fetch('/api/integrations/spreadsheets/status');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar Google Sheets.');
    setStatus(result);
    return result as IntegrationStatus;
  };

  const sync = async (invoiceNumber?: string) => {
    setError('');
    setNotice('');
    setSyncing(true);
    try {
      const response = await fetch('/api/integrations/spreadsheets/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(invoiceNumber ? { invoiceNumbers: [invoiceNumber] } : {}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo actualizar Google Sheets.');
      const failed = (result.results || []).filter((item: { ok: boolean }) => !item.ok);
      if (failed.length) throw new Error(failed.map((item: { error: string }) => item.error).join(' · '));
      const synced = (result.results || []).some((item: { ok: boolean }) => item.ok);
      if (synced) setNotice(invoiceNumber ? 'La factura se agregó a tu libro de Google Sheets.' : 'Tu libro de Google Sheets está actualizado.');
      await refreshStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo actualizar Google Sheets.');
      try { await refreshStatus(); } catch { /* Keep the sync error visible. */ }
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const message = resultMessage(params.get('spreadsheet'));
    if (message) {
      if (params.get('spreadsheet') === 'connected') setNotice(message);
      else setError(message);
      params.delete('spreadsheet');
      params.delete('provider');
      const query = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    }
    const load = async () => {
      try {
        const current = await refreshStatus();
        if (cancelled) return;
        // Synchronize on entry so legacy workbooks gain the report and chart tabs before the user opens them.
        if (current.providers.google?.connected) await sync(initialInvoiceId);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'No se pudo consultar Google Sheets.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [initialInvoiceId]);

  const google = status?.providers.google;

  const disconnect = async () => {
    setError('');
    try {
      const response = await fetch('/api/integrations/spreadsheets/google', { method: 'DELETE' });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || 'No se pudo desconectar Google Sheets.');
      }
      await refreshStatus();
      setNotice('Google Sheets se desconectó. El libro permanece en tu Google Drive.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo desconectar Google Sheets.');
    }
  };

  return <section className="connected-workbook" aria-label="Informe de compras en Google Sheets">
    <div className="cloud-workbook-heading">
      <div><span className="eyebrow">GOOGLE SHEETS</span><h2>Informe de compras</h2><p>Un libro organizado para consultar tus compras, pagos y tendencias.</p></div>
      <button className="secondary" onClick={onBack}>Volver a facturas</button>
    </div>

    {error && <p className="cloud-workbook-error" role="alert">{error}</p>}
    {notice && <p className="cloud-workbook-notice" role="status">{notice}</p>}
    {loading ? <div className="cloud-workbook-loading">Consultando Google Sheets…</div> : !status ? <section className="cloud-workbook-empty"><strong>Servidor de TraceBill no disponible</strong><p>Comprueba que la API local esté iniciada y vuelve a cargar esta sección.</p></section> : !status.available ? <section className="cloud-workbook-empty"><strong>Integraciones deshabilitadas</strong><p>Las conexiones se habilitan después de incorporar inicio de sesión y contexto de empresa.</p></section> : !google?.connected ? <>
      <div className="cloud-workbook-explainer"><strong>Conecta Google Sheets para crear tu informe de compras.</strong><p>El libro incluye un informe anual, un registro detallado y una pestaña independiente con gráficos. Las facturas recibidas actualizan el registro y sus resúmenes.</p><small>Conecta primero Gmail y usa el mismo correo Google para crear el libro.</small></div>
      {!google?.configured && <p className="cloud-workbook-setup">Configura las credenciales OAuth en tu archivo local <code>.env</code>. Consulta <code>docs/spreadsheet-integrations.md</code>.</p>}
      <article className="cloud-provider-card">
        <span className="cloud-sheet-icon"><img src="/google-sheets-logo.svg" alt="Google Sheets" /></span>
        <div className="cloud-provider-copy"><strong>Google Sheets</strong><p>Libro privado y editable en tu Google Drive.</p>{!google?.configured && <small>Falta: {google?.missing.join(', ') || 'configuración OAuth'}</small>}</div>
        {google?.configured ? <a className="primary" href="/api/integrations/spreadsheets/google/start">Conectar Google Sheets</a> : <button className="primary" disabled>Conexión sin configurar</button>}
      </article>
    </> : <>
      <div className="cloud-workbook-toolbar">
        <div className="cloud-provider-tabs"><span className="active"><span className="cloud-sheet-icon"><img src="/google-sheets-logo.svg" alt="" /></span>Google Sheets</span></div>
        <div className="cloud-workbook-actions"><button className="secondary" disabled={syncing} onClick={() => sync()}>{syncing ? 'Sincronizando…' : 'Sincronizar facturas'}</button></div>
      </div>
      {google.workbookUrl && <div className="cloud-provider-view">
        <div className="cloud-provider-meta"><span><strong>{google.name}</strong><small>{google.email || 'Cuenta conectada'} · última sincronización: {formatTimestamp(google.lastSyncAt)}</small></span><button className="link" onClick={disconnect}>Desconectar</button></div>
        <div className="cloud-native-card google">
          <span className="cloud-sheet-icon"><img src="/google-sheets-logo.svg" alt="Google Sheets" /></span>
          <div><strong>Tu informe está listo</strong><p>Consulta el resumen anual, el registro de cada documento y los gráficos por mes, categoría y estado de pago.</p><small>El informe se calcula en COP y puedes cambiar el año en la pestaña «Informe anual». El libro permanece en Drive y no se descarga.</small></div>
          <a className="primary" href={google.workbookUrl} target="_blank" rel="noreferrer">Abrir en Google Sheets</a>
        </div>
        {google.lastError && <p className="cloud-workbook-error" role="alert">Último error de sincronización: {google.lastError}</p>}
      </div>}
    </>}
    <div className="cloud-workbook-footnote">Gmail y Google Sheets se conectan con la misma cuenta Google. TraceBill guarda sus permisos cifrados localmente durante esta demo; la edición en Sheets no cambia los datos registrados en TraceBill.</div>
  </section>;
}
