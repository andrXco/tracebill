import { useEffect, useState } from 'react';
import './InvoiceWorkbook.css';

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

type SpreadsheetProvider = {
  id: 'google' | 'microsoft';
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

type IntegrationStatus = { available: boolean; providers: Record<'google' | 'microsoft', SpreadsheetProvider> };
type ProviderId = 'google' | 'microsoft';

const providerOrder: ProviderId[] = ['google', 'microsoft'];

function SpreadsheetIcon({ provider }: { provider: ProviderId }) {
  return <span className={`cloud-sheet-icon ${provider}`} aria-hidden="true">
    {provider === 'google' ? <span className="google-g">G</span> : <svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M13.5 2.5H6a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" fill="#21a366"/><path d="M13.5 2.5V9H20" fill="#107c41"/><path d="M8 12h8M8 15h8M8 18h8M11 12v6m4-6v6" stroke="white" strokeWidth="1.2"/></svg>}
  </span>;
}

function providerStartUrl(provider: ProviderId) {
  return `/api/integrations/spreadsheets/${provider}/start`;
}

function resultMessage(result: string | null, provider: string | null) {
  if (result === 'connected') return `Libro de ${provider === 'microsoft' ? 'Microsoft Excel' : 'Google Sheets'} conectado.`;
  if (result === 'denied') return 'Se canceló la autorización del proveedor.';
  if (result === 'invalid_state') return 'La autorización venció o no se pudo validar. Intenta conectar de nuevo.';
  if (result === 'oauth_failed') return 'El proveedor no pudo completar la autorización.';
  if (result === 'google_failed') return 'Google no pudo crear el libro. Revisa la configuración y los permisos de Sheets/Drive.';
  if (result === 'microsoft_failed') return 'Microsoft no pudo crear el libro. Revisa la aplicación de Entra y los permisos de OneDrive.';
  return '';
}

function formatTimestamp(value: string | null) {
  if (!value) return 'Sin sincronizaciones todavía';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-CO');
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
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [activeProvider, setActiveProvider] = useState<ProviderId>('google');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refreshStatus = async () => {
    const response = await fetch('/api/integrations/spreadsheets/status');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar la conexión de hojas.');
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
      if (!response.ok) throw new Error(result.error || 'No se pudo actualizar la hoja.');
      const failed = (result.results || []).filter((providerResult: { ok: boolean }) => !providerResult.ok);
      if (failed.length) throw new Error(failed.map((item: { error: string }) => item.error).join(' · '));
      const connectedCount = (result.results || []).filter((item: { ok: boolean }) => item.ok).length;
      if (connectedCount) setNotice(invoiceNumber ? 'La factura se agregó al libro conectado.' : 'Los libros conectados están actualizados.');
      await refreshStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo actualizar la hoja.');
      try { await refreshStatus(); } catch { /* Keep the sync error visible. */ }
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const result = params.get('spreadsheet');
    const provider = params.get('provider');
    const message = resultMessage(result, provider);
    if (message) {
      if (result === 'connected') setNotice(message);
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
        const requested = provider === 'microsoft' ? 'microsoft' : provider === 'google' ? 'google' : null;
        const connected = providerOrder.filter(id => current.providers[id]?.connected);
        setActiveProvider(requested && connected.includes(requested) ? requested : connected[0] || 'google');
        if (initialInvoiceId && connected.length) await sync(initialInvoiceId);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'No se pudo consultar la conexión de hojas.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [initialInvoiceId]);

  const connectedProviders = status ? providerOrder.filter(id => status.providers[id]?.connected) : [];
  const active = status?.providers[activeProvider];
  const hasConfiguredProvider = status && providerOrder.some(id => status.providers[id]?.configured);

  const disconnect = async (provider: ProviderId) => {
    setError('');
    try {
      const response = await fetch(`/api/integrations/spreadsheets/${provider}`, { method: 'DELETE' });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || 'No se pudo desconectar el proveedor.');
      }
      await refreshStatus();
      const remaining = providerOrder.find(id => id !== provider && status?.providers[id]?.connected);
      setActiveProvider(remaining || 'google');
      setNotice('Cuenta desconectada. El archivo permanece en la cuenta del proveedor.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo desconectar el proveedor.');
    }
  };

  return <section className="connected-workbook" aria-label="Libro real de facturas">
    <div className="cloud-workbook-heading">
      <div><span className="eyebrow">HOJA CONECTADA</span><h2>Libro de facturas</h2><p>Abre el libro real de Google Sheets o Microsoft Excel con sus funciones nativas.</p></div>
      <button className="secondary" onClick={onBack}>Volver a facturas</button>
    </div>

    {error && <p className="cloud-workbook-error" role="alert">{error}</p>}
    {notice && <p className="cloud-workbook-notice" role="status">{notice}</p>}
    {loading ? <div className="cloud-workbook-loading">Consultando proveedores de hojas…</div> : !status ? <section className="cloud-workbook-empty"><strong>Servidor de TraceBill no disponible</strong><p>Comprueba que la API local esté iniciada y vuelve a cargar esta sección.</p></section> : !status.available ? <section className="cloud-workbook-empty"><strong>Integraciones deshabilitadas</strong><p>Las conexiones se habilitan después de incorporar inicio de sesión y contexto de empresa.</p></section> : connectedProviders.length === 0 ? <>
      <div className="cloud-workbook-explainer"><strong>Conecta tu cuenta y TraceBill creará el libro por ti.</strong><p>El libro se guardará en la cuenta seleccionada, tendrá hojas de facturas y productos/servicios, y recibirá las facturas que registres.</p><small>Permisos solicitados: acceso al archivo creado por TraceBill en Google Drive, o escritura de archivos en OneDrive.</small></div>
      {status && !hasConfiguredProvider && <p className="cloud-workbook-setup">Configura los datos OAuth del proveedor en el servidor. Consulta <code>docs/spreadsheet-integrations.md</code>.</p>}
      <div className="cloud-provider-cards">{providerOrder.map(provider => {
        const item = status.providers[provider];
        return <article className="cloud-provider-card" key={provider}>
          <SpreadsheetIcon provider={provider}/><div className="cloud-provider-copy"><strong>{item.name}</strong><p>{provider === 'google' ? 'Libro nativo en tu Google Drive.' : 'Libro .xlsx en OneDrive para Microsoft 365.'}</p>{!item.configured && <small>Falta: {item.missing.join(', ')}</small>}</div>
          {item.configured ? <a className="primary" href={providerStartUrl(provider)}>Conectar y crear libro</a> : <button className="primary" disabled>Conexión sin configurar</button>}
        </article>;
      })}</div>
    </> : <>
      <div className="cloud-workbook-toolbar">
        <div className="cloud-provider-tabs" role="tablist" aria-label="Libros conectados">{connectedProviders.map(provider => <button role="tab" aria-selected={activeProvider === provider} className={activeProvider === provider ? 'active' : ''} key={provider} onClick={() => setActiveProvider(provider)}><SpreadsheetIcon provider={provider}/>{status.providers[provider].name}</button>)}</div>
        <div className="cloud-workbook-actions"><button className="secondary" disabled={syncing} onClick={() => sync()}>{syncing ? 'Sincronizando…' : 'Sincronizar facturas'}</button></div>
      </div>
      {active?.workbookUrl && <div className="cloud-provider-view">
        <div className="cloud-provider-meta"><span><strong>{active.name}</strong><small>{active.email || 'Cuenta conectada'} · última sincronización: {formatTimestamp(active.lastSyncAt)}</small></span><button className="link" onClick={() => disconnect(activeProvider)}>Desconectar</button></div>
        <div className={`cloud-native-card ${activeProvider}`}>
          <SpreadsheetIcon provider={activeProvider}/>
          <div><strong>Tu libro real está listo</strong><p>Las facturas se guardan en la cuenta conectada y se sincronizan con sus hojas nativas.</p><small>El editor completo abre en una pestaña nueva; el libro permanece en la nube y no se descarga.</small></div>
          <a className="primary" href={active.workbookUrl} target="_blank" rel="noreferrer">Abrir en {active.name}</a>
        </div>
        {active.lastError && <p className="cloud-workbook-error" role="alert">Último error de sincronización: {active.lastError}</p>}
      </div>}
      {providerOrder.filter(provider => !status.providers[provider].connected).map(provider => <div className="cloud-add-provider" key={provider}>{status.providers[provider].configured ? <a className="link" href={providerStartUrl(provider)}>+ Conectar también {status.providers[provider].name}</a> : <small>Para conectar {status.providers[provider].name}, falta: {status.providers[provider].missing.join(', ')}</small>}</div>)}
    </>}
    <div className="cloud-workbook-footnote">El libro es un documento real de tu cuenta de Google Drive o OneDrive. TraceBill envía las facturas al proveedor; las modificaciones hechas allí no cambian los datos guardados en TraceBill.</div>
  </section>;
}
