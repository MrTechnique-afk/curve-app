// Reads the zip files that Curve's own packaging makes, so an update needs no other program.
import zlib from 'node:zlib';

const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;

/**
 * @param {Buffer} zip
 * @returns {{name:string, data:Buffer, executable:boolean}[]}
 */
export function readZip(zip) {
  const damaged = () => new Error('The downloaded file is damaged.');
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0 || end + 22 > zip.length) throw damaged();
  const files = [];
  let at = zip.readUInt32LE(end + 16);
  let total = 0;
  for (let i = 0; i < zip.readUInt16LE(end + 10); i += 1) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const method = zip.readUInt16LE(at + 10);
    const [sum, packed, size] = [16, 20, 24].map((offset) => zip.readUInt32LE(at + offset));
    const [nameLength, extraLength, commentLength] = [28, 30, 32].map((offset) => zip.readUInt16LE(at + offset));
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const local = zip.readUInt32LE(at + 42);
    if (!isSafeName(name)) throw new Error('The downloaded file contains a file name that is not allowed.');
    total += size;
    if (total > MAX_UNPACKED_BYTES) throw new Error('The downloaded file is too large.');
    if (local + 30 > zip.length) throw damaged();
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw damaged();
    const data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: size + 1 }) : raw;
    if (data.length !== size || zlib.crc32(data) !== sum) throw damaged();
    if (!name.endsWith('/')) files.push({ name, data, executable: (mode & 0o100) !== 0 });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const isSafeName = (name) => name !== '' && !/^\/|[\\\0:]/.test(name) && !name.split('/').includes('..');
