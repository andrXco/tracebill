# Libros en Google Sheets y Microsoft Excel

TraceBill puede crear un libro privado nuevo en Google Drive o OneDrive y sincronizar las facturas guardadas en la base local. El archivo se abre con el editor nativo del proveedor en otra pestaña; no se genera una descarga de Excel.

## Google Sheets

1. En Google Cloud, habilita Google Sheets API y configura la pantalla de consentimiento OAuth.
2. Usa el cliente OAuth web que ya utiliza Gmail (o crea uno separado) y agrega como URI de redirección autorizada:
   `http://localhost:5173/api/integrations/spreadsheets/google/callback`
   Si la app se abre en otro origen o puerto, reemplaza `localhost:5173` por ese origen y define el mismo origen en `TRACEBILL_APP_URL`.
3. Define `GOOGLE_OAUTH_CLIENT_ID` y `GOOGLE_OAUTH_CLIENT_SECRET`. Registra también el callback de Gmail si se usa el mismo cliente.
4. El consentimiento solicita `openid`, `email` y `drive.file`. La API crea el documento de Sheets y solo necesita acceder a los archivos creados por TraceBill.

## Microsoft Excel

1. Registra una aplicación en Microsoft Entra para cuentas organizativas de Microsoft 365. Excel REST API no admite libros en OneDrive personal.
2. Agrega una plataforma Web y este URI de redirección:
   `http://localhost:5173/api/integrations/spreadsheets/microsoft/callback`
   Si cambia el origen de la app, actualiza la URL y `TRACEBILL_APP_URL`.
3. Define `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET` y, opcionalmente, `MICROSOFT_TENANT_ID` (el tenant `organizations` se usa por defecto).
4. La autorización delegada solicita `offline_access`, `User.Read` y `Files.ReadWrite`. TraceBill crea un `.xlsx` nuevo en OneDrive y administra sus tablas con Microsoft Graph.

## Cifrado y ejecución

Configura `SPREADSHEET_TOKEN_ENCRYPTION_KEY` con una clave aleatoria base64 de 32 bytes. Puede generarse con:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

El servidor guarda el refresh token cifrado con AES-256-GCM en SQLite. Si la clave dedicada no existe, la integración puede reutilizar `GOOGLE_TOKEN_ENCRYPTION_KEY`.

En desarrollo, las conexiones se asocian a `TRACEBILL_ORGANIZATION_ID` (por defecto `local-demo`). TraceBill deshabilita estas rutas en producción mientras el proyecto no tenga autenticación y contexto de empresa para separar las cuentas y los archivos de cada organización.

Después de conectar un proveedor, TraceBill crea un libro con las hojas `Facturas` y `Productos y servicios`, llena las facturas guardadas y las sincroniza al abrir **Libro de facturas** tras registrar una factura. También se puede ejecutar la sincronización manual desde esa pantalla. Cada fila conserva un identificador interno para actualizarla sin duplicarla.

La sincronización es de TraceBill hacia el libro. Editar valores en Sheets o Excel no modifica los datos de TraceBill; tampoco se replican eliminaciones. Desconectar una cuenta borra el token local y deja el archivo en la cuenta del proveedor.

## Editor en el navegador

El libro siempre se abre con su URL privada del proveedor y conserva sus funciones nativas. No se publica ni se comparte con acceso anónimo para forzar una vista incrustada: Google documenta la incrustación mediante publicación web, y Excel para la web indica que el libro incrustado no se puede editar. Por eso TraceBill mantiene el libro privado y ofrece **Abrir en Google Sheets** o **Abrir en Microsoft Excel** para usar el editor completo sin descargar el archivo.

- [Publicar e incrustar archivos de Google](https://support.google.com/docs/answer/183965?hl=es)
- [Incrustar libros de Excel para la web](https://support.microsoft.com/en-us/excel/embed-your-excel-workbook-on-your-web-page-or-blog-from-sharepoint-or-onedrive-for-business)
- [Permisos y almacenamiento compatibles con Excel REST API](https://learn.microsoft.com/en-us/graph/api/resources/excel?view=graph-rest-1.0)
