"use strict";

function jpegCaptureDay(buffer) {
  const data = new DataView(buffer);
  if (data.byteLength < 4 || data.getUint16(0) !== 0xffd8) return null;
  // Read only EXIF's DateTimeOriginal from the JPEG header, never infer it from the file timestamp.
  for (let offset = 2; offset + 4 <= data.byteLength;) {
    const marker = data.getUint16(offset);
    if (marker === 0xffda || marker === 0xffd9 || (marker & 0xff00) !== 0xff00) break;
    if (marker === 0xffff) {
      offset += 1;
      continue;
    }
    const length = data.getUint16(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > data.byteLength) break;
    const name = offset + 4;
    if (marker === 0xffe1 && length >= 16 && data.getUint32(name) === 0x45786966 && data.getUint16(name + 4) === 0) {
      return exifCaptureDay(new DataView(buffer, name + 6, end - name - 6));
    }
    offset = end;
  }
  return null;
}

function exifCaptureDay(data) {
  const byteOrder = data.getUint16(0);
  if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) return null;
  const little = byteOrder === 0x4949;
  const u16 = (offset) => data.getUint16(offset, little);
  const u32 = (offset) => data.getUint32(offset, little);
  if (u16(2) !== 42) return null;

  function findEntry(offset, tag) {
    if (offset < 8 || offset + 2 > data.byteLength) return -1;
    const count = u16(offset);
    if (offset + 2 + count * 12 > data.byteLength) return -1;
    for (let i = 0; i < count; i += 1) {
      const entry = offset + 2 + i * 12;
      if (u16(entry) === tag) return entry;
    }
    return -1;
  }

  const exif = findEntry(u32(4), 0x8769);
  if (exif < 0 || u16(exif + 2) !== 4 || u32(exif + 4) !== 1) return null;
  const entry = findEntry(u32(exif + 8), 0x9003);
  if (entry < 0 || u16(entry + 2) !== 2 || u32(entry + 4) !== 20) return null;
  const offset = u32(entry + 8);
  if (offset < 8 || offset + 20 > data.byteLength) return null;
  const value = Array.from(new Uint8Array(data.buffer, data.byteOffset + offset, 20),
    (byte) => String.fromCharCode(byte)).join("");
  const match = /^([1-9]\d{3}):(\d{2}):(\d{2}) (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\0$/.exec(value);
  if (!match) return null;
  const [, year, month, day] = match;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : null;
}

function captureDates(results) {
  const dates = results.map(({ day }) => day).filter(Boolean).sort();
  const first = dates[0] ?? "";
  const last = dates.at(-1) ?? "";
  return { dates, sameDay: first === last, label: first === last ? first : t("{first}〜{last}", { first, last }) };
}

// Read the queued files one at a time so only one full-size photo is decoded at once.
// Items removed while they are being read are skipped.
function createPhotoReader(items, { onStart, onRead, onFail, onSettled }) {
  let reading = false;

  async function readItem(item) {
    const { file } = item;
    item.file = null;
    onStart?.(item);
    let resource;
    try {
      const header = await file.slice(0, 256 * 1024).arrayBuffer();
      if (!items.includes(item)) return;
      resource = openImage({ file });
      await resource.image.decode();
      if (!items.includes(item)) return;
      onRead(item, resource.image, jpegCaptureDay(header));
    } catch {
      item.failed = true;
      onFail(item);
    } finally {
      releaseImage(resource);
      onSettled();
    }
  }

  return async function readPhotos() {
    if (reading) return;
    reading = true;
    try {
      let item;
      while ((item = items.find(({ file }) => file))) await readItem(item);
    } finally {
      reading = false;
    }
  };
}
