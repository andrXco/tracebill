# Informe de extracción — prueba de TraceBill

## Alcance y procedencia

La carpeta no contenía una factura electrónica autorizada. Por eso la prueba usa dos fuentes sintéticas:

- `fixtures/invoice-dian-demo.xml`: estructura UBL con los campos y rutas DIAN que soporta el parser.
- `fixtures/attached-document-dian-demo.xml`: `AttachedDocument` que incluye el `Invoice` en CDATA.
- Los PDFs de prueba se generan al ejecutar la suite: uno contiene texto embebido y el otro es una imagen escaneada.

Los números, NIT, CUFE, fechas, productos y valores son inventados para poder comparar la salida con una entrada conocida. El XML no está firmado ni validado por DIAN. El resultado demuestra la lectura de campos, no la autorización fiscal de una factura real. La comparación real queda pendiente de un XML o PDF autorizado.

## Comparación campo por campo

Los PDFs generados usan `FV-2026-021`, proveedor `Servicios Andinos SAS` y el mismo CUFE sintético de 96 caracteres. El XML usa `DEMO-2026-001` y `Servicios Andinos S.A.S.`. En las columnas PDF, “coincide” significa que el resultado fue contrastado con el texto o la imagen controlada que generó el fixture.

| Campo | Esperado en XML sintético | XML `Invoice` | `AttachedDocument` | PDF texto / OCR | Resultado y observación |
|---|---|---|---|---|---|
| Número | `DEMO-2026-001` | Coincide | Coincide | `FV-2026-021`, coincide con cada PDF fixture | El PDF se marca **Revisar** porque usa heurísticas de etiquetas. |
| Proveedor | `Servicios Andinos S.A.S.` | Coincide | Coincide | `Servicios Andinos SAS`, coincide | Los formatos de razón social varían; el PDF extrae la línea rotulada. |
| NIT | `900123456-7` | Coincide | Coincide | Coincide | El PDF reconoce NIT con o sin puntos y dígito de verificación. |
| CUFE | 96 caracteres hexadecimales sintéticos | Coincide | Coincide | Coincide en los PDFs generados | No se valida firma, CUFE contra DIAN ni autenticidad. En PDF se requiere revisión visual. |
| Fecha de emisión | `2026-10-15` | Coincide | Coincide | Coincide | Se normaliza a `AAAA-MM-DD`. |
| Fecha de vencimiento | `2026-11-14` | Coincide | Coincide | Coincide | Si el documento no muestra vencimiento, el campo queda vacío y figura **Falta**. |
| Moneda | `COP` | Coincide | Coincide | Coincide | En PDF, `$` se interpreta como COP salvo que el documento indique USD. Verificar moneda cuando el símbolo sea ambiguo. |
| Subtotal | `1.000.000 COP` | Coincide | Coincide | Coincide | Importes UBL se leen como decimales estándar; PDF interpreta separadores colombianos. |
| Impuesto total | `190.000 COP` | Coincide | Coincide | Coincide | PDF encuentra el importe IVA rotulado. |
| IVA | código `01`, 19 %, base `1.000.000`, valor `190.000` | Coincide | Coincide | Coincide en importe y tarifa | En PDF la tasa se reconoce cuando aparece como `IVA 19%`; las etiquetas distintas pueden requerir corrección. |
| Total | `1.190.000 COP` | Coincide | Coincide | Coincide | Es obligatorio para registrar. |
| Producto/servicio | `Consultoria tecnica` | Coincide | Coincide | Coincide | El XML conserva el código `CONS-01`; el PDF usa una fila textual sencilla. |
| Cantidad | `1` | Coincide | Coincide | Coincide | La cantidad PDF se obtiene solo de filas reconocibles. |
| Unidad | `EA` | Coincide | Coincide | `94` (unidad genérica inferida por el patrón de fila) | El código PDF no es fiable en diseños arbitrarios; se debe corregir si la unidad importa. |
| Precio unitario | `1.000.000 COP` | Coincide | Coincide | Coincide | — |
| Subtotal de línea | `1.000.000 COP` | Coincide | Coincide | Coincide | En PDF se calcula como cantidad × unitario. |

En XML los valores presentes tienen estado **Extraído** y los campos sin etiqueta UBL quedan **Falta**. PDF texto y OCR se muestran como **Revisar**, aun cuando el fixture coincide, para que la persona confirme los resultados antes de guardar. Los impuestos y productos sin coincidencia de patrón permanecen editables y pueden agregarse manualmente.

## Pruebas ejecutadas

`node --test` pasó 6 pruebas:

1. `Invoice` UBL: número, proveedor, NIT, CUFE, fechas, moneda, subtotal, IVA, total y producto.
2. `AttachedDocument`: extracción de la factura XML interna.
3. PDF parcial: los campos que no aparecen se marcan como **Falta**.
4. PDF con texto embebido: extracción sin OCR.
5. PDF escaneado: renderizado por PDF.js y OCR español local de Tesseract.js.
6. API completa: carga, edición de número y total, registro con impuestos/productos, consulta y persistencia después de reiniciar el servidor.

`node node_modules/vite/bin/vite.js build` también compiló la interfaz.

## Campos que pueden faltar o diferir

- **PDF:** no existe un esquema único de representación gráfica. El parser busca etiquetas y formatos tabulares sencillos; diseños con columnas, encabezados distintos, tablas partidas o imágenes borrosas pueden dejar proveedor, fechas, CUFE, impuestos o productos vacíos o diferentes. OCR puede confundir caracteres, en particular dentro del CUFE/NIT. Los estados fuerzan la revisión.
- **XML:** nombres y rutas fuera de los elementos UBL implementados pueden quedar sin mapear. `AttachedDocument` se busca en el `Description` CDATA del `ExternalReference`; HTML/XML escapado en lugar de CDATA aún no se normaliza.
- **Validación:** el demo extrae datos, no verifica firma digital, certificado, CUFE ni estado de validación de DIAN.
- **Factura real:** no se puede afirmar que ningún campo haya sido comparado con una factura autorizada hasta disponer de un archivo real y su representación original confiable.

## Referencias técnicas

- [Documentación técnica DIAN y Anexo 1.9](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/documentacion-tecnica/)
- [Anexo Técnico de Factura Electrónica de Venta 1.9 (DIAN)](https://www.dian.gov.co/impuestos/factura-electronica/Documents/Anexo-Tecnico-Factura-Electronica-de-Venta-vr-1-9.pdf)
- [PDF.js: documentación de inicio](https://mozilla.github.io/pdf.js/getting_started/?lang=en)
- [Tesseract.js: FAQ sobre PDF e imágenes](https://github.com/naptha/tesseract.js/blob/master/docs/faq.md)
- [DIAN: preguntas frecuentes de factura electrónica](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/facturacion-preguntas-frecuentes/)
