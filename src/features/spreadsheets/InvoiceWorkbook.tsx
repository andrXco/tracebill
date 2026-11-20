import { useEffect, useState } from 'react';
import './InvoiceWorkbook.css';

export type WorkbookPayment = {
  id: string;
  databaseId?: string;
  supplierName: string;
  paymentDate: string;
  amount: number;
  owner: string;
  status: string;
  paymentMethod?: string | null;
  category: string;
  paymentReference?: string | null;
  supplierNit?: string | null;
  currency?: string;
  description?: string | null;
  sourceType?: string | null;
  sourceEmail?: string | null;
  sourceSubject?: string | null;
  storedFileName?: string | null;
  originalFileName?: string | null;
  createdAt?: string | null;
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
  workbookKind: 'legacy' | 'payments_only';
  previousWorkbookUrl: string | null;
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
  initialPaymentId,
  onBack,
}: {
  payments: WorkbookPayment[];
  initialPaymentId?: string;
  onBack: () => void;
}) {
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refreshStatus = async () => {
    const response = await fetch('/api/integrations/spreadsheets/status');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar Google Sheets.');
    setStatus(result);
    return result as IntegrationStatus;
  };

  const sync = async (paymentId?: string) => {
    setError('');
    setNotice('');
    setSyncing(true);
    try {
      const response = await fetch('/api/integrations/spreadsheets/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(paymentId ? { paymentIds: [paymentId] } : {}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo actualizar Google Sheets.');
      const failed = (result.results || []).filter((item: { ok: boolean }) => !item.ok);
      if (failed.length) throw new Error(failed.map((item: { error: string }) => item.error).join(' · '));
      const synced = (result.results || []).some((item: { ok: boolean }) => item.ok);
      if (synced) setNotice(paymentId ? 'Pago agregado al libro S1.' : 'Libro S1 de pagos actualizado.');
      await refreshStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo actualizar Google Sheets.');
      try { await refreshStatus(); } catch { /* Keep the sync error visible. */ }
    } finally {
      setSyncing(false);
    }
  };

  const createNewWorkbook = async () => {
    setError('');
    setNotice('');
    setCreating(true);
    try {
      const response = await fetch('/api/integrations/spreadsheets/google/workbook', { method: 'POST' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo crear el libro S1.');
      await refreshStatus();
      setNotice('Se creó un libro S1 independiente. El libro anterior permanece en Google Drive.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo crear el libro S1.');
    } finally {
      setCreating(false);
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
        if (current.providers.google?.connected && current.providers.google.workbookKind === 'payments_only' && initialPaymentId) await sync(initialPaymentId);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'No se pudo consultar Google Sheets.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [initialPaymentId]);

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
      setNotice('Se desconectó Google Sheets.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo desconectar Google Sheets.');
    }
  };

  return <section className="connected-workbook" aria-label="Libro S1 de pagos">
    <div className="cloud-workbook-heading">
      <div><span className="eyebrow">PAGOS COMPROBADOS</span><h2>Libro S1 de pagos</h2><p>Consulta los pagos confirmados y los gastos por período.</p></div>
      <button className="secondary" onClick={onBack}>Volver a pagos</button>
    </div>

    {error && <p className="cloud-workbook-error" role="alert">{error}</p>}
    {notice && <p className="cloud-workbook-notice" role="status">{notice}</p>}
    {loading ? <div className="cloud-workbook-loading">Consultando Google Sheets…</div> : !status ? <section className="cloud-workbook-empty"><strong>Servidor de TraceBill no disponible</strong><p>Comprueba que la API local esté iniciada y vuelve a cargar esta sección.</p></section> : !status.available ? <section className="cloud-workbook-empty"><strong>Integraciones deshabilitadas</strong><p>Las conexiones se habilitan después de incorporar inicio de sesión y contexto de empresa.</p></section> : !google?.connected ? <>
      <div className="cloud-workbook-explainer"><strong>Consulta tus pagos comprobados en un solo libro.</strong><p>TraceBill organiza los comprobantes en un registro de pagos, un resumen anual y gráficos por mes, categoría y proveedor.</p></div>
      {!google?.configured && <p className="cloud-workbook-setup">La conexión con Google Sheets todavía no está disponible.</p>}
      <article className="cloud-provider-card">
        <span className="cloud-sheet-icon"><img src="/assets/workbooks/excel-workbook.png" alt="Libro de pagos" /></span>
        <div className="cloud-provider-copy"><strong>Google Sheets</strong><p>Registra y consulta tus pagos comprobados.</p></div>
        {google?.configured ? <a className="primary" href="/api/integrations/spreadsheets/google/start">Conectar Google Sheets</a> : <button className="primary" disabled>Conexión no disponible</button>}
      </article>
    </> : <>
      <div className="cloud-workbook-toolbar">
        <div className="cloud-provider-tabs"><span className="active"><span className="cloud-sheet-icon"><img src="/assets/workbooks/excel-workbook.png" alt="" /></span>Pagos</span></div>
        <div className="cloud-workbook-actions">{google.workbookKind === 'legacy' && <button className="secondary" disabled={creating || syncing} onClick={createNewWorkbook}>{creating ? 'Creando libro…' : 'Crear libro S1 nuevo'}</button>}<button className="secondary" disabled={syncing || creating || google.workbookKind === 'legacy'} onClick={() => sync()}>{syncing ? 'Actualizando…' : 'Actualizar libro'}</button></div>
      </div>
      {google.workbookKind === 'legacy' && <div className="cloud-workbook-explainer"><strong>Este libro contiene pestañas anteriores.</strong><p>Crea un libro S1 independiente para registrar únicamente los pagos comprobados. El libro actual permanecerá en Google Drive.</p></div>}
      {google.workbookUrl && <div className="cloud-provider-view">
        <div className="cloud-provider-meta"><span><strong>{google.name}</strong><small>{google.email || 'Cuenta conectada'} · última sincronización: {formatTimestamp(google.lastSyncAt)}</small></span><button className="link" onClick={disconnect}>Desconectar</button></div>
        <div className="cloud-native-card google">
          <span className="cloud-sheet-icon"><img src="/assets/workbooks/excel-workbook.png" alt="Libro de pagos" /></span>
          <div><strong>Revisa tus pagos comprobados</strong><p>Consulta el registro de pagos y el resumen anual por mes, categoría y proveedor.</p><small>Elige el año que quieres revisar desde «Informe anual de pagos».</small></div>
          <a className="primary" href={google.workbookUrl} target="_blank" rel="noreferrer">Abrir libro</a>
        </div>
        {google.previousWorkbookUrl && <a className="link" href={google.previousWorkbookUrl} target="_blank" rel="noreferrer">Abrir libro anterior</a>}
        {google.lastError && <p className="cloud-workbook-error" role="alert">Último error de sincronización: {google.lastError}</p>}
      </div>}
    </>}
  </section>;
}
