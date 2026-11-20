# TraceBill — demo local

Demo de recepción de comprobantes de pago en Gmail, extracción local de PDF/XML, revisión en TraceBill y registro en un libro real de Google Sheets. La persona autoriza su propia cuenta; no se usa una cuenta empresarial compartida. Consulta la guía completa de configuración y prueba en [docs/spreadsheet-integrations.md](docs/spreadsheet-integrations.md).

## Iniciar

Requisitos: Node.js 22.9 o superior y pnpm 11.25.0 (fijado en `.mise.toml`).

```powershell
pnpm install
pnpm dev
```

Abre `http://localhost:5173`. `pnpm dev` inicia Vite en el puerto 5173 y la API en el 3001. La base y los archivos de origen quedan en `data/` dentro del proyecto. El OCR usa Tesseract.js local.

## Estructura del código

- `src/app/` compone la aplicación React; `src/features/` agrupa pantallas por capacidad y `src/index.css` mantiene los estilos globales.
- `public/assets/` contiene recursos estáticos agrupados por marca, integración y libro.
- `server/presentation/http/` define rutas, recepción de archivos y respuestas HTTP.
- `server/application/` contiene los casos de uso y validaciones de facturas y pagos.
- `server/infrastructure/` implementa persistencia SQLite, archivos, extracción PDF/XML y lectura de ZIP.
- `server/integrations/google/` contiene las integraciones de Gmail y Google Sheets.
- `server/container.js` ensambla repositorio, extracción, almacenamiento y servicios; `server/app.js` construye Express con esas dependencias. `server/index.js` solo inicia el proceso.

Los servicios reciben sus dependencias como argumentos, así se pueden sustituir por dobles en pruebas sin añadir un framework de inyección.

## Flujo de prueba

1. Configura un cliente OAuth web y habilita Gmail API y Google Sheets API en Google Cloud.
2. Copia `.env.example` a `.env`, agrega tus credenciales y configura las dos URI de retorno que indica la guía.
3. En **Configuración → Integraciones**, conecta Gmail y sincroniza un correo de prueba con un PDF/XML.
4. Selecciona **Preparar comprobante**, revisa proveedor, fecha y valor pagado, y registra el pago comprobado.
5. Conecta Google Sheets con el mismo correo Google si aún no está conectado. TraceBill crea el libro S1 en el Drive de esa cuenta con el registro de pagos, el informe anual y los gráficos.

Google ofrece uso estándar sin costo adicional para estas APIs. Para la prueba de una cuenta, evita solicitar aumentos de cuota y consulta el uso en Google Cloud. La guía detalla cuotas, vencimiento de los permisos de prueba y las advertencias de OAuth.

## Alcance

La demo local guarda las autorizaciones cifradas en SQLite y usa la organización fija `local-demo`. Las rutas de Google se bloquean en producción hasta incorporar inicio de sesión y aislamiento por usuario/organización. El permiso de Gmail es de solo lectura. No compartas `.env` ni commits con credenciales.

Las facturas guardadas por versiones anteriores permanecen disponibles en el histórico local y en el libro anterior de Google Sheets. El libro S1 nuevo contiene solo pagos comprobados; las facturas históricas no se suman a sus reportes.

`fixtures/` contiene datos sintéticos. No los uses como comprobantes contables ni como prueba de autorización DIAN.

## API local

- `POST /api/invoices/extract` — multipart, campo `file`; acepta XML/PDF y devuelve datos, fuente y estado por campo.
- `POST /api/invoices` — guarda el borrador ya revisado, con sus impuestos, productos y archivo de origen.
- `GET /api/invoices` — consulta los registros históricos de facturas.
- `POST /api/payments/extract` — multipart, campo `file`; prepara un comprobante PDF/XML y devuelve proveedor, referencia, fecha y valor propuestos.
- `POST /api/payments` — registra un pago comprobado ya revisado, con fecha, valor, proveedor y archivo de origen.
- `GET /api/payments` — lista los pagos comprobados.
- `PATCH /api/payments/:id` — actualiza revisión y datos corregidos de un pago.
- `GET /api/payments/:id/file` — abre el comprobante original asociado.
- `GET /api/health` — estado del servidor.
- `GET /api/integrations/google/status` — estado de Gmail y mensajes sincronizados.
- `GET /api/integrations/google/start` y `/callback` — autorización OAuth real de Gmail.
- `POST /api/integrations/google/sync` — revisa Recibidos por correos recientes con PDF/XML.
- `POST /api/integrations/google/messages/:messageId/attachments/:attachmentId/extract` — extrae un adjunto para revisión.
- `DELETE /api/integrations/google/connection` — revoca y elimina la conexión local de Gmail.
- `GET /api/integrations/spreadsheets/status` — estado del libro nativo de Google Sheets.
- `GET /api/integrations/spreadsheets/google/start` y `/callback` — autorización OAuth y creación del libro en Drive.
- `POST /api/integrations/spreadsheets/google/workbook` — crea un libro S1 independiente en la cuenta conectada y conserva el anterior en Drive.
- `POST /api/integrations/spreadsheets/sync` — sincroniza pagos comprobados con el libro S1 conectado.
- `DELETE /api/integrations/spreadsheets/google` — elimina la conexión local de Sheets.

Para personalizar el directorio de datos, define `TRACEBILL_DATA_DIR` antes de iniciar el servidor. `API_PORT` cambia el puerto de la API.

## Pruebas

```powershell
pnpm test
pnpm build
```

La suite incluye extracción de comprobantes PDF/XML, PDF escaneado con OCR, corrección, persistencia SQLite, deduplicación de adjuntos y lectura tras reiniciar la API. Las facturas históricas mantienen sus pruebas de compatibilidad. Resultados y limitaciones por campo: [docs/reporte-extraccion.md](docs/reporte-extraccion.md).
