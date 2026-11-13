import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_FILE = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const MAX_ARCHIVE_ENTRIES = 100;
const MAX_ENTRY_SIZE = 10 * 1024 * 1024;
const MAX_EXPANDED_SIZE = 50 * 1024 * 1024;

function findCentralDirectoryEnd(buffer) {
  const minimumOffset = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= minimumOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) {
      const commentLength = buffer.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === buffer.length) return offset;
    }
  }
  throw new Error('El archivo ZIP está incompleto o no tiene un índice válido.');
}

function decodeFilename(bytes, flags) {
  return bytes.toString(flags & 0x0800 ? 'utf8' : 'latin1');
}

function readEntries(buffer) {
  if (buffer.length < 22) throw new Error('El archivo ZIP está incompleto.');
  const endOffset = findCentralDirectoryEnd(buffer);
  const diskNumber = buffer.readUInt16LE(endOffset + 4);
  const centralDirectoryDisk = buffer.readUInt16LE(endOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(endOffset + 8);
  const entryCount = buffer.readUInt16LE(endOffset + 10);
  const centralDirectorySize = buffer.readUInt32LE(endOffset + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(endOffset + 16);

  if (diskNumber || centralDirectoryDisk || entriesOnDisk !== entryCount) {
    throw new Error('Este ZIP está dividido en varias partes y no se puede procesar.');
  }
  if (entryCount === 0xffff || centralDirectorySize === 0xffffffff || centralDirectoryOffset === 0xffffffff) {
    throw new Error('Este ZIP usa un formato de tamaño no compatible.');
  }
  if (entryCount > MAX_ARCHIVE_ENTRIES) {
    throw new Error(`El ZIP contiene más de ${MAX_ARCHIVE_ENTRIES} archivos.`);
  }
  if (centralDirectoryOffset + centralDirectorySize > endOffset) {
    throw new Error('El índice del ZIP apunta fuera del archivo.');
  }

  const entries = [];
  let offset = centralDirectoryOffset;
  let expandedSize = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_DIRECTORY_FILE) {
      throw new Error('El índice del ZIP está dañado.');
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const filenameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const endOfEntry = offset + 46 + filenameLength + extraLength + commentLength;
    if (endOfEntry > buffer.length) throw new Error('El índice del ZIP está incompleto.');

    const archiveName = decodeFilename(buffer.subarray(offset + 46, offset + 46 + filenameLength), flags);
    const name = archiveName.replace(/\\/g, '/').split('/').filter((segment) => segment && segment !== '.' && segment !== '..').join('/');
    const extension = path.extname(name).toLowerCase();
    if (extension === '.pdf' || extension === '.xml') {
      if (flags & 1) throw new Error(`El archivo ${name} está protegido dentro del ZIP. Descomprímelo primero y vuelve a enviar el PDF/XML.`);
      if (size > MAX_ENTRY_SIZE) throw new Error(`El archivo ${name} supera el límite de 10 MB.`);
      expandedSize += size;
      if (expandedSize > MAX_EXPANDED_SIZE) throw new Error('El contenido del ZIP supera el límite total de 50 MB.');
      entries.push({ index, name, size, method, compressedSize, localHeaderOffset, extension });
    }
    offset = endOfEntry;
  }
  return entries;
}

export function listInvoiceFilesInZip(buffer) {
  return readEntries(buffer).map(({ index, name, size, extension }) => ({ index, name, size, extension }));
}

export function readInvoiceFileFromZip(buffer, selectedIndex) {
  const entry = readEntries(buffer).find(({ index }) => index === selectedIndex);
  if (!entry) throw new Error('No se encontró ese PDF/XML dentro del ZIP.');
  const { localHeaderOffset, compressedSize, method, size } = entry;
  if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== LOCAL_FILE_HEADER) {
    throw new Error('El archivo seleccionado dentro del ZIP está dañado.');
  }
  const filenameLength = buffer.readUInt16LE(localHeaderOffset + 26);
  const extraLength = buffer.readUInt16LE(localHeaderOffset + 28);
  const dataOffset = localHeaderOffset + 30 + filenameLength + extraLength;
  const dataEnd = dataOffset + compressedSize;
  if (dataEnd > buffer.length) throw new Error('El contenido del archivo dentro del ZIP está incompleto.');
  const compressed = buffer.subarray(dataOffset, dataEnd);
  let contents;
  try {
    if (method === 0) contents = Buffer.from(compressed);
    else if (method === 8) contents = inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_SIZE });
    else throw new Error('El ZIP usa un método de compresión no compatible.');
  } catch (error) {
    if (error.message === 'El ZIP usa un método de compresión no compatible.') throw error;
    throw new Error('No se pudo descomprimir el archivo seleccionado del ZIP.');
  }
  if (contents.length !== size) throw new Error('El tamaño descomprimido del archivo no coincide con el índice del ZIP.');
  return { ...entry, buffer: contents };
}
