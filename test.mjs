import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { parseWebp, pngWithGrab, readPngGrab, zipStored, crc32, safeName, GrabError } from "./core.js";
let n = 0;
const t = (name, fn) => {
  try {
    fn();
    n++;
  } catch (e) {
    console.log("FAIL:", name);
    console.log(e);
    process.exit(1);
  }
};
const S = process.env.SAMPLES;
const rd = (f) => new Uint8Array(fs.readFileSync(`${S}/${f}`));
t("reads grAb from a real WebP (same value libwebp's WebPMuxGetChunk returns for UZDoom)", () => {
  const w = parseWebp(rd("sprite_grab.webp"));
  assert.deepEqual(w, { width: 24, height: 40, grab: { x: 12, y: 37 } });
  const lib = execFileSync(`${S}/grab`, [`${S}/sprite_grab.webp`]).toString();
  assert.match(lib, /24x40 offsets 12 37/);
  assert.equal(parseWebp(rd("sprite.webp")).grab, null);
});
t(
  "writes a PNG grAb chunk after IHDR (big-endian int32, valid CRC); independent Python reader agrees",
  () => {
    const out = pngWithGrab(rd("sprite.png"), 12, 37);
    assert.deepEqual(readPngGrab(out), { x: 12, y: 37 });
    assert.equal(String.fromCharCode(...out.subarray(37, 41)), "grAb");
    const dv = new DataView(out.buffer);
    assert.equal(dv.getUint32(49), crc32(out.subarray(37, 49)));
    fs.writeFileSync(`${S}/out.png`, out);
    const py = execFileSync(process.env.PY, [
      "-I",
      "-c",
      `import struct,zlib\nb=open('${S}/out.png','rb').read()\np=8\nwhile p<len(b):\n  l,=struct.unpack('>I',b[p:p+4]);t=b[p+4:p+8];d=b[p+8:p+8+l];c,=struct.unpack('>I',b[p+8+l:p+12+l])\n  assert zlib.crc32(t+d)==c\n  if t==b'grAb': print(struct.unpack('>ii',d))\n  p+=12+l\nfrom PIL import Image;Image.open('${S}/out.png').load();print('pil ok')`,
    ]).toString();
    assert.match(py, /\(12, 37\)/);
    assert.match(py, /pil ok/);
  },
);
t("existing grAb replaced, not duplicated; large unsigned WebP values kept as positive", () => {
  const once = pngWithGrab(rd("sprite.png"), 1, 2),
    twice = pngWithGrab(once, 65535, 40000);
  assert.deepEqual(readPngGrab(twice), { x: 65535, y: 40000 });
  assert.equal(twice.length, once.length);
});
t("rejects non-WebP, truncated, animated, duplicate grAb", () => {
  assert.throws(() => parseWebp(new Uint8Array(30)), GrabError);
  const b = rd("sprite_grab.webp");
  assert.throws(() => parseWebp(b.subarray(0, b.length - 6)), /truncated|damaged/);
  const dup = new Uint8Array([...b, ...b.subarray(b.length - 12)]);
  new DataView(dup.buffer).setUint32(4, dup.length - 8, true);
  assert.throws(() => parseWebp(dup), /more than one grAb/);
  const anim = b.slice();
  const vp8x = new Uint8Array([86, 80, 56, 88, 10, 0, 0, 0, 2, 0, 0, 0, 23, 0, 0, 39, 0, 0]);
  const a2 = new Uint8Array([...anim.subarray(0, 12), ...vp8x, ...anim.subarray(12)]);
  new DataView(a2.buffer).setUint32(4, a2.length - 8, true);
  assert.throws(() => parseWebp(a2), /Animated/);
});
t("ZIP of results opens with the system unzip", () => {
  const z = zipStored([
    { name: "a.png", data: rd("sprite.png") },
    { name: "spr/b.png", data: new Uint8Array([1, 2, 3]) },
  ]);
  fs.writeFileSync(`${S}/t.zip`, z);
  const out = execFileSync("unzip", ["-t", `${S}/t.zip`]).toString();
  assert.match(out, /No errors detected/);
});

// ---- R2 regression (GPT R1) ----
const riff = (chunks) => {
  const body = [];
  for (const [id, data] of chunks) {
    const h = new Uint8Array(8);
    h.set([...id].map((c) => c.charCodeAt(0)));
    new DataView(h.buffer).setUint32(4, data.length, true);
    body.push(h, data);
    if (data.length & 1) body.push(new Uint8Array(1));
  }
  const len = body.reduce((s, x) => s + x.length, 0);
  const out = new Uint8Array(12 + len);
  out.set([82, 73, 70, 70]);
  new DataView(out.buffer).setUint32(4, 4 + len, true);
  out.set([87, 69, 66, 80], 8);
  let o = 12;
  for (const x of body) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};
const vp8l = (w, h) => {
  const d = new Uint8Array(5);
  d[0] = 0x2f;
  new DataView(d.buffer).setUint32(1, (w - 1) | ((h - 1) << 14), true);
  return d;
};
const vp8x = (w, h, flags = 0) => {
  const d = new Uint8Array(10);
  d[0] = flags;
  d[4] = (w - 1) & 255;
  d[5] = ((w - 1) >> 8) & 255;
  d[7] = (h - 1) & 255;
  d[8] = ((h - 1) >> 8) & 255;
  return d;
};
t("WG-01: RIFF bounds, trailing data, padding, duplicate/mismatched headers rejected", () => {
  assert.deepEqual(
    parseWebp(
      riff([
        ["VP8L", vp8l(10, 20)],
        ["grAb", Uint8Array.from([1, 0, 2, 0])],
      ]),
    ),
    { width: 10, height: 20, grab: { x: 1, y: 2 } },
  );
  assert.throws(() => parseWebp(new Uint8Array([...riff([["VP8L", vp8l(10, 20)]]), 0, 0])), /extra data/);
  assert.throws(
    () =>
      parseWebp(
        riff([
          ["VP8L", vp8l(10, 20)],
          ["VP8L", vp8l(10, 20)],
        ]),
      ),
    /more than one image/,
  );
  assert.throws(
    () =>
      parseWebp(
        riff([
          ["VP8X", vp8x(1000, 1000)],
          ["VP8L", vp8l(10, 20)],
        ]),
      ),
    /inconsistent/,
  );
  assert.throws(
    () =>
      parseWebp(
        riff([
          ["VP8L", vp8l(10, 20)],
          ["VP8X", vp8x(10, 20)],
        ]),
      ),
    /first and only/,
  );
  const odd = riff([
    ["EXIF", new Uint8Array(3)],
    ["VP8L", vp8l(10, 20)],
  ]);
  assert.equal(parseWebp(odd).width, 10);
  const nopad = odd.slice();
  nopad.copyWithin(12 + 8 + 3, 12 + 8 + 4);
  const cut = nopad.subarray(0, nopad.length - 1);
  new DataView(cut.buffer).setUint32(4, cut.length - 8, true);
  assert.throws(() => parseWebp(cut), /damaged/);
  assert.throws(
    () =>
      parseWebp(
        riff([
          ["VP8X", vp8x(10, 20, 2)],
          ["VP8L", vp8l(10, 20)],
        ]),
      ),
    /Animated/,
  );
  assert.throws(() => parseWebp(riff([["grAb", Uint8Array.from([1, 0, 2, 0])]])), /no image data/);
});
t("WG-03: ZIP size/entry limits enforced", () => {
  assert.throws(
    () => zipStored(Array.from({ length: 65536 }, () => ({ name: "a", data: new Uint8Array(0) }))),
    /Too many files/,
  );
  assert.throws(() => zipStored([{ name: "a", data: { length: 0xffffffff } }]), /larger than 4 GB/);
});
t("WG-05: ZIP entry names are reduced to a safe base name", () => {
  assert.equal(safeName("..\\..\\evil.webp"), "evil.webp");
  assert.equal(safeName("C:\\x\\y.webp"), "y.webp");
  assert.equal(safeName("C:y.webp"), "y.webp");
  assert.equal(safeName("a/b/../c.webp"), "c.webp");
  assert.equal(safeName("con.webp"), "_con.webp");
  assert.equal(safeName("..."), "image");
  assert.equal(safeName("sp\u0001r?.webp"), "sp_r_.webp");
});
console.log(`ALL OK (${n} tests)`);
