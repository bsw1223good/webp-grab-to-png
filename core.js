// webpgrab core — read the sprite offset (grAb chunk) from WebP files as GZDoom/UZDoom do, and write it into PNG files the
// PNG way, so images converted from WebP keep their offsets in tools that read PNG grAb (e.g. Ultimate Doom Builder, SLADE).
// WebP grAb: two little-endian unsigned 16-bit values. PNG grAb: two big-endian signed 32-bit values (placed after IHDR).
export const VERSION = "0.1.0";
export const MAX_BYTES = 50 * 1048576,
  MAX_FILES = 500,
  MAX_TOTAL = 300 * 1048576,
  MAX_PIXELS = 40e6,
  MAX_OUT_TOTAL = 500 * 1048576;
export class GrabError extends Error {}
const fail = (m) => {
  throw new GrabError(m);
};
const str = (b, a, n) => String.fromCharCode(...b.subarray(a, a + n));

export function parseWebp(b) {
  if (b.length < 20 || str(b, 0, 4) !== "RIFF" || str(b, 8, 4) !== "WEBP") fail("Not a WebP file.");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const riffEnd = 8 + dv.getUint32(4, true);
  if (riffEnd > b.length) fail("The WebP file is truncated.");
  if (riffEnd !== b.length) fail("The WebP file has extra data after the RIFF container.");
  let p = 12,
    idx = 0,
    vp8x = null,
    bits = [],
    grab = null,
    grabCount = 0;
  while (p < riffEnd) {
    if (p + 8 > riffEnd) fail("The WebP file is damaged (incomplete chunk header).");
    const id = str(b, p, 4),
      size = dv.getUint32(p + 4, true),
      d = p + 8,
      next = d + size + (size & 1);
    if (next > riffEnd) fail("The WebP file is damaged (chunk or padding outside the file).");
    if (id === "VP8X") {
      if (idx !== 0 || vp8x) fail("The WebP file is damaged (VP8X must be the first and only header).");
      if (size < 10) fail("The WebP file is damaged (short VP8X).");
      vp8x = {
        w: 1 + (b[d + 4] | (b[d + 5] << 8) | (b[d + 6] << 16)),
        h: 1 + (b[d + 7] | (b[d + 8] << 8) | (b[d + 9] << 16)),
        animated: !!(b[d] & 2),
      };
    } else if (id === "VP8 ") {
      if (size < 10 || b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a)
        fail("The WebP file is damaged (bad VP8 header).");
      bits.push({ w: dv.getUint16(d + 6, true) & 0x3fff, h: dv.getUint16(d + 8, true) & 0x3fff });
    } else if (id === "VP8L") {
      if (size < 5 || b[d] !== 0x2f) fail("The WebP file is damaged (bad VP8L header).");
      const v = dv.getUint32(d + 1, true);
      bits.push({ w: 1 + (v & 0x3fff), h: 1 + ((v >> 14) & 0x3fff) });
    } else if (id === "ANIM" || id === "ANMF") fail("Animated WebP files are not supported.");
    else if (id === "grAb") {
      grabCount++;
      if (size >= 4) grab = { x: b[d] | (b[d + 1] << 8), y: b[d + 2] | (b[d + 3] << 8) };
    }
    p = next;
    idx++;
  }
  if (vp8x && vp8x.animated) fail("Animated WebP files are not supported.");
  if (bits.length !== 1)
    fail(
      bits.length
        ? "The WebP file contains more than one image bitstream."
        : "The WebP file has no image data.",
    );
  const { w: width, h: height } = bits[0];
  if (!width || !height) fail("The WebP file has a zero-sized image.");
  if (vp8x && (vp8x.w !== width || vp8x.h !== height))
    fail("The WebP file is inconsistent (canvas size differs from the image size).");
  if (grabCount > 1) fail("The WebP file has more than one grAb chunk.");
  return { width, height, grab };
}

// a safe file name for ZIP entries: no folders, no drive prefixes, no control or reserved characters
export function safeName(name) {
  let n = String(name)
    .split(/[\\/]/)
    .pop()
    .replace(/^[A-Za-z]:/, "")
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = "_" + n;
  return n.slice(0, 120) || "image";
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// insert (or replace) a grAb chunk right after IHDR
export function pngWithGrab(png, x, y) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.length < 33 || sig.some((v, i) => png[i] !== v) || str(png, 12, 4) !== "IHDR")
    fail("The converted image is not a valid PNG.");
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < -2147483648 ||
    x > 2147483647 ||
    y < -2147483648 ||
    y > 2147483647
  )
    fail("Offsets out of range.");
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts = [png.subarray(0, 33)];
  const g = new Uint8Array(20),
    gv = new DataView(g.buffer);
  gv.setUint32(0, 8);
  g.set([0x67, 0x72, 0x41, 0x62], 4);
  gv.setInt32(8, x);
  gv.setInt32(12, y);
  gv.setUint32(16, crc32(g.subarray(4, 16)));
  parts.push(g);
  let p = 33;
  while (p + 12 <= png.length) {
    const len = dv.getUint32(p),
      id = str(png, p + 4, 4);
    if (p + 12 + len > png.length) fail("The converted PNG is damaged.");
    if (id !== "grAb") parts.push(png.subarray(p, p + 12 + len));
    p += 12 + len;
    if (id === "IEND") break;
  }
  const out = new Uint8Array(parts.reduce((s, a) => s + a.length, 0));
  let o = 0;
  for (const a of parts) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}
export function readPngGrab(png) {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let p = 8;
  while (p + 12 <= png.length) {
    const len = dv.getUint32(p),
      id = str(png, p + 4, 4);
    if (id === "grAb" && len === 8) return { x: dv.getInt32(p + 8), y: dv.getInt32(p + 12) };
    p += 12 + len;
  }
  return null;
}

// minimal ZIP (stored) for batch downloads; names are UTF-8
export function zipStored(files) {
  if (files.length > 65535) fail("Too many files for one ZIP.");
  const projected = files.reduce(
    (s, f) => s + 76 + 2 * new TextEncoder().encode(f.name).length + f.data.length,
    22,
  );
  if (projected > 0xfffffffe) fail("The ZIP would be larger than 4 GB.");
  const enc = new TextEncoder(),
    parts = [],
    cd = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name),
      crc = crc32(f.data);
    const lh = new Uint8Array(30 + name.length),
      l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x800, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, f.data.length, true);
    l.setUint32(22, f.data.length, true);
    l.setUint16(26, name.length, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length),
      c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x800, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, f.data.length, true);
    c.setUint32(24, f.data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, off, true);
    ch.set(name, 46);
    parts.push(lh, f.data);
    cd.push(ch);
    off += lh.length + f.data.length;
  }
  const cdSize = cd.reduce((s, a) => s + a.length, 0),
    end = new Uint8Array(22),
    e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true);
  e.setUint32(16, off, true);
  const all = [...parts, ...cd, end],
    out = new Uint8Array(all.reduce((s, a) => s + a.length, 0));
  let o = 0;
  for (const a of all) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}
