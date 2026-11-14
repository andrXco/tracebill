# Gmail y Google Sheets para la demo local

TraceBill conecta el Gmail de la persona que autoriza y crea un libro nativo nuevo dentro de su propia cuenta de Google. No se usa una cuenta empresarial compartida ni una cuenta de servicio. Gmail se consulta en modo de solo lectura; el libro se abre y edita en Google Sheets, sin generar descargas.

La conexión de Gmail y la conexión de Sheets son dos consentimientos OAuth porque usan permisos distintos. Autoriza ambas con el mismo correo Google. TraceBill pasa ese correo como sugerencia en la segunda autorización y rechaza la conexión si las cuentas no coinciden. Al crear el libro otra vez con la misma cuenta, reutiliza el mismo libro.

## Configurar Google Cloud

1. Selecciona o crea un proyecto en Google Cloud. No hace falta una cuenta Workspace empresarial para este recorrido.
2. En **APIs y servicios → Biblioteca**, habilita **Gmail API** y **Google Sheets API**.
3. En **Google Auth Platform**, configura la marca y la audiencia. Para usar una cuenta Gmail personal durante la prueba, selecciona **External**, deja el estado de publicación en **Testing** y añade tu correo en **Test users**.
4. Crea un cliente OAuth de tipo **Web application**. Registra estas dos URI de redirección autorizadas exactamente:

   ```text
   http://localhost:5173/api/integrations/google/callback
   http://localhost:5173/api/integrations/spreadsheets/google/callback
   ```

5. Copia el ID y el secreto del cliente web. No crees ni configures una API key: el flujo usa OAuth en nombre de la persona que conecta su cuenta.

Durante la prueba Google puede mostrar una advertencia de app no verificada. Es esperada mientras la audiencia está en Testing; continúa solo con la cuenta que agregaste como usuario de prueba. La autorización de Gmail pide el permiso restringido `gmail.readonly`; su uso externo en producción requiere completar las verificaciones que Google solicite.

## Configurar TraceBill

Desde la raíz del proyecto, copia `.env.example` a `.env`. Completa allí el ID y el secreto OAuth y genera una clave local de cifrado:

```powershell
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Pega la clave generada en `GOOGLE_TOKEN_ENCRYPTION_KEY`. Si quieres una clave distinta para Sheets, pega otra en `SPREADSHEET_TOKEN_ENCRYPTION_KEY`; si la dejas vacía, Sheets usa la primera. No compartas ni incluyas `.env` en un commit.

Con `pnpm dev`, los valores locales son:

```dotenv
GOOGLE_OAUTH_REDIRECT_URI=http://localhost:5173/api/integrations/google/callback
GOOGLE_SHEETS_REDIRECT_URI=http://localhost:5173/api/integrations/spreadsheets/google/callback
TRACEBILL_APP_URL=http://localhost:5173
TRACEBILL_ORGANIZATION_ID=local-demo
```

Las dos URI deben coincidir con las registradas en Google Cloud. Si abres TraceBill desde otro origen o puerto, configura el mismo origen en ambas URI y en `TRACEBILL_APP_URL`. Reinicia `pnpm dev` después de guardar `.env`.

## Grabar el recorrido completo

1. Abre **Configuración → Integraciones → Conectar Gmail** y autoriza tu cuenta de prueba.
2. Envía a ese buzón un correo con un comprobante de pago adjunto como PDF o XML. La demo busca mensajes recientes de Recibidos; también puedes pulsar **Sincronizar ahora**.
3. En el adjunto, selecciona **Preparar comprobante**. Revisa proveedor, fecha y valor pagado; si el documento no trae fecha, TraceBill propone la recepción del correo.
4. Pulsa **Registrar pago comprobado**. TraceBill guarda el pago revisado y abre la sección del libro.
5. Si aún no está conectado, selecciona **Conectar Google Sheets** y autoriza el mismo Gmail. TraceBill crea **TraceBill S1 - Pagos comprobados** en el Drive de esa cuenta, con registro, informe anual y gráficos.
6. Si la conexión apunta a un libro anterior con pestañas de facturas, pulsa **Crear libro S1 nuevo**. TraceBill crea otro archivo solo para pagos y mantiene el anterior en Drive. Abre el nuevo libro desde **Abrir libro**.
7. Registra otro comprobante y observa cómo TraceBill sincroniza el pago al libro nuevo. Las facturas anteriores permanecen en el histórico local y fuera del informe de pagos.

El libro permite usar las funciones propias de Google Sheets. La sincronización va de TraceBill hacia Sheets: editar celdas en Google no modifica el registro local de TraceBill.

El editor completo se abre en una pestaña de Google Sheets. Insertar una hoja en una página web requiere publicarla; la versión publicada es solo de lectura, por eso TraceBill mantiene privado el libro y no simula el editor dentro de la aplicación. [Google explica la publicación y la inserción de hojas](https://support.google.com/docs/answer/183965?hl=es).

## Costos y límites de la prueba

Habilitar Gmail API y Sheets API, configurar OAuth y hacer unas pocas pruebas de lectura/escritura no requiere comprar Google Workspace ni una cuenta empresarial compartida. El uso estándar de ambas APIs no tiene costo adicional; las cuotas se aplican por proyecto y por persona. Google indica que el uso que exceda los umbrales estándar podrá generar cobros más adelante en 2026, con aviso previo. Para un video con una cuenta y unas pocas facturas, mantén el uso dentro de las cuotas estándar y no solicites aumentos de cuota.

En estado **Testing**, Google admite hasta 100 usuarios de prueba y las autorizaciones que usan scopes distintos a los básicos vencen a los siete días; para Gmail habrá que volver a autorizar cuando venza el permiso. Revisa la pestaña de cuotas/uso del proyecto si haces muchas sincronizaciones.

## Alcance de esta demo

TraceBill guarda las autorizaciones cifradas en SQLite local y usa `local-demo` como organización fija. El servidor bloquea estas rutas en producción hasta que exista inicio de sesión y separación por usuario/organización. Por eso esta rama permite demostrar la conexión con una cuenta de prueba; todavía no es la implementación de aislamiento de usuarios de un despliegue público.

## Referencias oficiales

- [Cuotas y costos de Gmail API](https://developers.google.com/workspace/gmail/api/reference/quota)
- [Cuotas y costos de Google Sheets API](https://developers.google.com/workspace/sheets/api/limits)
- [Audiencia de prueba y vencimiento de autorizaciones](https://support.google.com/cloud/answer/15549945?hl=es)
- [Scopes de Gmail y verificación](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Crear hojas de cálculo con la API de Sheets](https://developers.google.com/workspace/sheets/api/guides/create)
