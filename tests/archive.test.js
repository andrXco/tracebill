import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import test from 'node:test';
import { listInvoiceFilesInZip, readInvoiceFileFromZip } from '../server/infrastructure/archives/zip-attachments.js';

function makeZip(files) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const contents = Buffer.from(file.contents);
    const method = file.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(contents) : contents;
    const flags = file.encrypted ? 1 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(contents.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(contents.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

test('lista solo PDF y XML del ZIP y permite leer el seleccionado', () => {
  const zip = makeZip([
    { name: 'instrucciones.txt', contents: 'Ignorar este archivo' },
    { name: 'facturas/Factura-demo.pdf', contents: '%PDF-1.7 demo' },
    { name: 'Factura-demo.xml', contents: '<Invoice />', method: 0 },
  ]);
  const entries = listInvoiceFilesInZip(zip);
  assert.deepEqual(entries.map(({ index, name, extension }) => ({ index, name, extension })), [
    { index: 1, name: 'facturas/Factura-demo.pdf', extension: '.pdf' },
    { index: 2, name: 'Factura-demo.xml', extension: '.xml' },
  ]);
  const selected = readInvoiceFileFromZip(zip, 1);
  assert.equal(selected.name, 'facturas/Factura-demo.pdf');
  assert.equal(selected.buffer.toString(), '%PDF-1.7 demo');
});

test('rechaza documentos protegidos dentro del ZIP con una explicación clara', () => {
  const zip = makeZip([{ name: 'protegida.pdf', contents: 'contenido', encrypted: true }]);
  assert.throws(() => listInvoiceFilesInZip(zip), /protegido dentro del ZIP/);
});
