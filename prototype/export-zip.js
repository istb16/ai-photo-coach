"use strict";

// JPEG is already compressed. Store each file as-is in an ordered ZIP.
async function createImageZip(files) {
  const table = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
    return value >>> 0;
  });
  const text = new TextEncoder();
  const filesAndHeaders = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;

  for (const file of files) {
    const name = text.encode(file.name);
    const size = file.size;
    let checksum = 0xffffffff;
    for (const byte of new Uint8Array(await file.arrayBuffer())) {
      checksum = table[(checksum ^ byte) & 0xff] ^ (checksum >>> 8);
    }
    checksum = (checksum ^ 0xffffffff) >>> 0;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, checksum, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    filesAndHeaders.push(local.buffer, name, file);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(14, 0x21, true);
    entry.setUint32(16, checksum, true);
    entry.setUint32(20, size, true);
    entry.setUint32(24, size, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    directory.push(entry.buffer, name);
    offset += 30 + name.length + size;
    directorySize += 46 + name.length;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...filesAndHeaders, ...directory, end.buffer], { type: "application/zip" });
}
