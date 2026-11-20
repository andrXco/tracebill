import { createCanvas } from '@napi-rs/canvas';

const invoiceLines = [
  'FACTURA ELECTRONICA DE VENTA FV-2026-021',
  'RAZON SOCIAL: Servicios Andinos SAS',
  'NIT: 900123456-7',
  'CUFE: abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  'FECHA DE EMISION: 2026-10-15',
  'FECHA DE VENCIMIENTO: 2026-11-14',
  'SUBTOTAL: $ 1.000.000',
  'IVA 19%: $ 190.000',
  'TOTAL A PAGAR: $ 1.190.000',
  'ITEM: Consultoria tecnica | CANTIDAD: 1 | UNITARIO: 1000000 | IVA: 190000 | TOTAL: 1190000',
];
const paymentLines = [
  'COMPROBANTE DE PAGO',
  'N COMPROBANTE: RP-2026-009',
  'PROVEEDOR: Servicios Andinos SAS',
  'NIT: 900123456-7',
  'FECHA DE PAGO: 2026-10-17',
  'VALOR PAGADO: COP 1.190.000',
  'MEDIO DE PAGO: Transferencia',
];

function assemblePdf(objects) {
  const chunks = [Buffer.from('%PDF-1.4\n%TraceBill demo\n', 'ascii')];
  const offsets = [0];
  let length = chunks[0].length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const objectBuffer = Buffer.isBuffer(object) ? object : Buffer.from(object, 'ascii');
    const part = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`, 'ascii'), objectBuffer, Buffer.from('\nendobj\n', 'ascii')]);
    chunks.push(part); length += part.length;
  });
  const xrefOffset = length;
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`)].join('');
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  chunks.push(Buffer.from(xref + trailer, 'ascii'));
  return Buffer.concat(chunks);
}

export function makeTextPdf() {
  const commands = invoiceLines.map((line, index) => `BT /F1 ${index === 3 || index === 9 ? 7 : 12} Tf 42 ${760 - index * 48} Td (${line.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n');
  const content = Buffer.from(commands, 'ascii');
  return assemblePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'ascii'), content, Buffer.from('\nendstream', 'ascii')]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]);
}

export function makePaymentTextPdf() {
  const commands = paymentLines.map((line, index) => `BT /F1 12 Tf 42 ${760 - index * 64} Td (${line.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n');
  const content = Buffer.from(commands, 'ascii');
  return assemblePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'ascii'), content, Buffer.from('\nendstream', 'ascii')]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]);
}

export async function makeScannedPdf() {
  const width = 1500, height = 2000;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height);
  context.fillStyle = '#101010'; context.font = 'bold 48px Arial';
  context.fillText('FACTURA ELECTRONICA DE VENTA FV-2026-021', 80, 120);
  invoiceLines.slice(1).forEach((line, index) => {
    context.font = index === 2 || index === 8 ? '24px Arial' : '40px Arial';
    context.fillText(line, 80, 220 + index * 140);
  });
  const image = await canvas.encode('jpeg', 90);
  const imageStream = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`, 'ascii'),
    image,
    Buffer.from('\nendstream', 'ascii'),
  ]);
  const pageContent = Buffer.from('q\n540 0 0 720 36 36 cm\n/Im0 Do\nQ', 'ascii');
  return assemblePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>',
    Buffer.concat([Buffer.from(`<< /Length ${pageContent.length} >>\nstream\n`, 'ascii'), pageContent, Buffer.from('\nendstream', 'ascii')]),
    imageStream,
  ]);
}

export async function makePaymentScannedPdf() {
  const width = 1500, height = 1300;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height);
  context.fillStyle = '#101010';
  paymentLines.forEach((line, index) => {
    context.font = index === 1 || index === 3 ? '34px Arial' : '42px Arial';
    context.fillText(line, 80, 120 + index * 150);
  });
  const image = await canvas.encode('jpeg', 90);
  const imageStream = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`, 'ascii'),
    image,
    Buffer.from('\nendstream', 'ascii'),
  ]);
  const pageContent = Buffer.from('q\n540 0 0 720 36 36 cm\n/Im0 Do\nQ', 'ascii');
  return assemblePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>',
    Buffer.concat([Buffer.from(`<< /Length ${pageContent.length} >>\nstream\n`, 'ascii'), pageContent, Buffer.from('\nendstream', 'ascii')]),
    imageStream,
  ]);
}
