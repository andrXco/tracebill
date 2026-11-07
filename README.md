# TraceBill — demo local

Esta demo conecta la pantalla existente de **Registrar factura** con un backend local. Carga un XML UBL de DIAN o un PDF, revisa y corrige los campos extraídos, y guarda la factura en SQLite.

## Iniciar

Requisitos: Node.js 22 o superior y pnpm 11.25.0 (fijado en `.mise.toml`).

```powershell
pnpm install
pnpm dev
```

Abre `http://localhost:5173`. `pnpm dev` inicia Vite en el puerto 5173 y la API en el 3001. La base y los archivos de origen quedan en `data/` dentro del proyecto. El OCR usa Tesseract.js con el paquete de idioma español instalado; no envía facturas a servicios externos.

## Recorrido de la demo

1. En **Facturas**, selecciona **Registrar factura**.
2. Carga `fixtures/invoice-dian-demo.xml` o un PDF propio. También se admite el contenedor `AttachedDocument` con el `Invoice` embebido en `cac:Attachment/cac:ExternalReference/cbc:Description`.
3. Revisa los indicadores por campo, modifica los valores necesarios y corrige impuestos o productos.
4. Selecciona **Registrar factura**. La factura aparecerá en la lista y seguirá allí después de recargar.

`fixtures/` contiene datos sintéticos. No los uses como factura contable ni como prueba de autorización DIAN.

## API local

- `POST /api/invoices/extract` — multipart, campo `file`; acepta XML/PDF y devuelve datos, fuente y estado por campo.
- `POST /api/invoices` — guarda el borrador ya revisado, con sus impuestos, productos y archivo de origen.
- `GET /api/invoices` — lista los registros guardados.
- `GET /api/health` — estado del servidor.

Para personalizar el directorio de datos, define `TRACEBILL_DATA_DIR` antes de iniciar el servidor. `API_PORT` cambia el puerto de la API.

## Pruebas

```powershell
pnpm test
pnpm build
```

La suite incluye `Invoice`, `AttachedDocument`, PDF con texto, PDF escaneado con OCR, corrección, persistencia SQLite y lectura tras reiniciar la API. Resultados y limitaciones por campo: [docs/reporte-extraccion.md](docs/reporte-extraccion.md).
